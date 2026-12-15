import { spawn } from 'node:child_process';

type LedgerScope = {
  orgId: string;
  workspaceId: string;
  appId: string;
  versionId: string;
  digest: string;
};

// The dialog worker can reach the private node on the Compose network. Keep
// the token mounted there and send only the published program scope on stdin.
// The fixed node origin matches deploy/local/compose-dialog-worker.sh.
const nodeProbe = String.raw`
'use strict';
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const nodeOrigin = 'http://deos-local-dev-node-df03518:8083';

class ProbeError extends Error {}

function check(valid, message) {
  if (!valid) throw new ProbeError(message);
}

async function run() {
  const { phase, scope, previous } = JSON.parse(readFileSync(process.stdin.fd, 'utf8'));
  const { orgId, workspaceId, appId, versionId, digest } = scope;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  check([orgId, workspaceId, appId, versionId].every((id) =>
    typeof id === 'string' && uuid.test(id) && id !== '00000000-0000-0000-0000-000000000000'
  ) && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest), 'Invalid published ledger scope');
  check(phase === 'stop' || phase === 'verify', 'Invalid ledger restart phase');

  // Match programapp.Project.key and Service.Start in the control plane.
  const key = (prefix, version, content) => prefix + createHash('sha256')
    .update([orgId, workspaceId, appId, version, content].join('/')).digest('hex').slice(0, 32);
  const workloadId = key('qy-app-', versionId, digest);
  const volumeId = key('qy-data-', '', '');
  const workloadPath = '/v1/workloads/' + workloadId;
  const token = readFileSync('/run/deos-dialog/internal-token', 'utf8').trim();
  check(token.length > 0, 'Managed node token is missing');

  async function request(path, method = 'GET') {
    const url = new URL(path, nodeOrigin);
    const headers = {};
    if (path !== '/readyz') {
      url.searchParams.set('orgId', orgId);
      headers['X-Deos-Internal-Token'] = token;
    }
    const response = await fetch(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(12_000) });
    check(response.status === 200, method + ' ' + path + ' returned HTTP ' + response.status);
    return response;
  }

  const { status, backend } = await (await request('/readyz')).json();
  check(status === 'ready' && backend === 'nerdctl', 'Ledger acceptance requires a ready nerdctl node');

  async function getWorkload() {
    const workload = await (await request(workloadPath)).json();
    const { spec } = workload;
    check(spec?.id === workloadId && spec.orgId === orgId && spec.appId === 'qiyao-web-program' &&
      spec.labels?.['deos.workspaceId'] === workspaceId && spec.labels?.['deos.programId'] === appId &&
      spec.labels?.['deos.programVersion'] === versionId && spec.labels?.['deos.programDigest'] === digest,
    'Node workload does not match the published ledger scope');
    return workload;
  }

  const workload = await getWorkload();
  const volume = await (await request('/v1/volumes/' + volumeId)).json();
  const data = workload.spec.container?.mounts?.filter((mount) => mount.target === '/data');
  check(volume.id === volumeId && volume.orgId === orgId && typeof volume.path === 'string' &&
    volume.path.startsWith('/') && Number.isInteger(volume.projectId) && data?.length === 1 &&
    data[0].source === volume.path && !data[0].readOnly,
  'Ledger workload does not mount its writable persistent data volume');
  check(workload.status === 'running' && workload.desired === 'running' && workload.ready === true,
    'Ledger workload is not running and ready');
  const startedAt = Date.parse(workload.startedAt);
  check(Number.isFinite(startedAt), 'Ledger workload is missing its start time');

  if (phase === 'stop') {
    const stopped = await request(workloadPath + '/stop', 'POST');
    await stopped.body?.cancel();
    const observed = await getWorkload();
    check(observed.status === 'stopped' && observed.desired === 'stopped' && observed.ready === false,
      'Ledger workload did not reach stopped state');
    return { startedAt, volumePath: volume.path, volumeProjectId: volume.projectId };
  }

  check(previous?.volumePath === volume.path && previous.volumeProjectId === volume.projectId,
    'The reopened ledger must use the same persistent data volume');
  check(startedAt > previous.startedAt, 'The reopened ledger must have a later start time');
  const health = await request(workloadPath + '/web/8000/healthz');
  await health.body?.cancel();
}

run().then((value) => {
  process.stdout.write(JSON.stringify(value ?? null));
}).catch((error) => {
  process.stdout.write(error instanceof ProbeError ? error.message : 'Ledger node probe failed');
  process.exitCode = 1;
});
`;

function docker(args: string[], input = '', env = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 45_000,
    });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text;
    });
    child.on('error', () => reject(new Error('Could not run the local Docker CLI')));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stdout.trim() || 'Local Docker command failed'));
    });
    // The child can exit before consuming the input if the container is unavailable.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

async function localDockerEndpoint(): Promise<string> {
  let endpoint = process.env.DOCKER_HOST?.trim();
  if (!endpoint || process.env.DOCKER_CONTEXT) {
    const context = await docker(['context', 'show']);
    endpoint = await docker([
      'context',
      'inspect',
      '--format',
      '{{ (index .Endpoints "docker").Host }}',
      '--',
      context,
    ]);
  }
  const localEndpoint =
    process.platform === 'win32'
      ? /^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+$/i
      : /^unix:\/\/\/[^\r\n]+\.sock$/;
  if (!localEndpoint.test(endpoint)) {
    throw new Error('Select a local Docker endpoint for ledger acceptance');
  }
  return endpoint;
}

async function localLedgerWorker() {
  const endpoint = await localDockerEndpoint();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^DOCKER_(HOST|CONTEXT)$/i.test(key)) delete env[key];
  }
  const dockerHost = ['--host', endpoint];
  if (
    (await docker([...dockerHost, 'version', '--format', '{{.Server.Os}}'], '', env)) !== 'linux'
  ) {
    throw new Error('Ledger acceptance requires a local Docker Linux engine');
  }
  const exec = [...dockerHost, 'exec', '-i', 'qiyao-local-dev-dialog-worker-1', 'node', '-e'];
  return (script: string, input = '') => docker([...exec, script], input, env);
}

export async function readLedgerWorkerModel(): Promise<string> {
  const worker = await localLedgerWorker();
  return worker("process.stdout.write(process.env.DEOS_DIALOG_MODEL_ID ?? '')");
}

export async function restartLedgerWorkload(
  scope: LedgerScope,
  reopen: () => Promise<void>,
): Promise<void> {
  const worker = await localLedgerWorker();
  const previous = JSON.parse(await worker(nodeProbe, JSON.stringify({ phase: 'stop', scope })));
  await reopen();
  await worker(nodeProbe, JSON.stringify({ phase: 'verify', scope, previous }));
}
