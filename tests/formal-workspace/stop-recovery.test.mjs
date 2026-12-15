import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';

function docker(args, input) {
  return execFileSync('docker.exe', args, { encoding: 'utf8', input, timeout: 12_000 });
}

const instance = process.env.DEOS_FORMAL_INSTANCE;
assert.match(instance, /^(?:smoke|qiyao-scheduled)-[a-f0-9]{12}$/);
const endpoint =
  process.env.DOCKER_HOST ||
  docker([
    'context',
    'inspect',
    '--format',
    '{{ (index .Endpoints "docker").Host }}',
    '--',
    docker(['context', 'show']).trim(),
  ]).trim();
assert.match(endpoint, /^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+$/);
const localDocker = (args, input) => docker(['--host', endpoint, ...args], input);
const web = new URL(process.env.DEOS_WORKSPACE_E2E_URL);
const node = new URL(process.env.DEOS_WORKSPACE_E2E_NODE_URL);
const nodeContainer = `deos-formal-node-${instance}`;
for (const [container, url, port] of [
  [`deos-formal-web-${instance}`, web, '8080/tcp'],
  [nodeContainer, node, '8083/tcp'],
]) {
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(Number(url.port) >= 1024);
  const label = '{{index .Config.Labels "deos.formal.instance"}}';
  assert.equal(localDocker(['inspect', '--format', label, container]).trim(), instance);
  assert.equal(localDocker(['port', container, port]).trim(), url.host);
}

const runtime = readFileSync(
  join(process.env.LOCALAPPDATA, 'DeosFormalRuntime', instance, 'runtime.env'),
  'utf8',
);
const internalToken = /^INTERNAL_API_TOKEN=([a-f0-9]{64})$/im.exec(runtime)?.[1];
assert.ok(internalToken, 'node token belongs to this local instance');

const nodeExec = (args, input) =>
  localDocker(['exec', ...(input === undefined ? [] : ['-i']), nodeContainer, ...args], input);
const nerdctl = (args, input) => nodeExec(['/opt/nerdctl/nerdctl', ...args], input);
const agentPidFile = '/run/deos-formal/node-agent.pid';
const nodeState = '/var/lib/deos/node/node-state.json';
const nodePid = () => nodeExec(['cat', agentPidFile]).trim();

function signalNode(pid, signal) {
  assert.match(pid, /^[1-9]\d*$/);
  nodeExec([
    'sh',
    '-ec',
    'test "$(cat "$1")" = "$2"; test "$(cat "/proc/$2/comm")" = node-agent; kill "-$3" "$2"',
    'signal-node',
    agentPidFile,
    pid,
    signal,
  ]);
}

async function waitFor(probe, message) {
  const deadline = performance.now() + 15_000;
  do {
    const result = await probe();
    if (result) return result;
    await pause(50);
  } while (performance.now() < deadline);
  assert.fail(message);
}

async function request(origin, path, method, headers, value) {
  return fetch(new URL(path, origin), {
    method,
    headers: value ? { ...headers, 'content-type': 'application/json' } : headers,
    body: value ? JSON.stringify(value) : undefined,
    signal: AbortSignal.timeout(5_000),
  });
}

test(
  'a node restart completes an interrupted stop before reporting stopped',
  { timeout: 60_000 },
  async () => {
    const login = await request(
      web,
      '/v1/auth/login',
      'POST',
      {},
      {
        email: process.env.DEOS_WORKSPACE_E2E_EMAIL,
        password: process.env.DEOS_WORKSPACE_E2E_PASSWORD,
      },
    );
    assert.equal(login.status, 200);
    const { token, user } = await login.json();
    const headers = { authorization: `Bearer ${token}` };
    const workspaces = `/v1/orgs/${encodeURIComponent(user.orgId)}/workspaces`;
    const ensured = await request(web, workspaces, 'POST', headers);
    assert.ok([200, 201].includes(ensured.status));
    const workspace = await ensured.json();
    const workspacePath = `${workspaces}/${encodeURIComponent(workspace.id)}`;
    const start = async () => {
      const result = await request(web, `${workspacePath}/start`, 'POST', headers);
      assert.equal(result.status, 200);
      return waitFor(async () => {
        const response = await request(web, workspacePath, 'GET', headers);
        assert.equal(response.status, 200);
        const current = await response.json();
        return current.observedState === 'ready' && current;
      }, 'the selected workspace is ready on the node');
    };
    const original = await start();
    assert.match(original.workloadId, /^[a-f0-9-]{36}$/);
    assert.ok(original.volumeId);
    const runtimeName = `deos-${original.workloadId}`;
    const running = () => nerdctl(['ps', '--format', '{{.Names}}']).trim().split(/\r?\n/);
    assert.ok(
      running().includes(runtimeName),
      'the original workload is an active nerdctl container',
    );
    const activeContainer = () => JSON.parse(nerdctl(['inspect', runtimeName]))[0];
    const oldContainer = activeContainer();
    assert.equal(oldContainer.State.Running, true);
    const file = `stop-recovery-${randomUUID()}.txt`;
    const marker = `survives-stop-recovery:${file}\n`;
    nerdctl(['exec', '-i', runtimeName, 'tee', `/workspace/${file}`], marker);
    const oldNode = nodePid();
    const containerdPid = nodeExec(['pidof', 'containerd']).trim();
    assert.ok(containerdPid);

    // Model the crash window after the workload's stop intent was persisted and before nerdctl exited.
    // Only the instance's node process is interrupted. Its containerd and workspace are left live.
    signalNode(oldNode, 'STOP');
    try {
      const snapshot = JSON.parse(nodeExec(['cat', nodeState]));
      assert.equal(snapshot.nodeId, `deos-formal-${instance}`);
      const target = snapshot.workloads.find(
        (workload) => workload.spec.id === original.workloadId,
      );
      assert.equal(target?.spec.orgId, user.orgId);
      assert.equal(target.desired, 'running');
      target.desired = 'stopped';
      nodeExec(
        [
          'sh',
          '-ec',
          'umask 027; cat > "$1.fixture"; mv "$1.fixture" "$1"',
          'persist-stop-fixture',
          nodeState,
        ],
        JSON.stringify(snapshot),
      );
      assert.ok(
        running().includes(runtimeName),
        'the container was still live at the crash boundary',
      );
      signalNode(oldNode, 'KILL');
    } catch (error) {
      try {
        signalNode(oldNode, 'CONT');
      } catch (resumeError) {
        throw new AggregateError([error, resumeError], 'isolated stop fixture failed');
      }
      throw error;
    }

    await waitFor(async () => {
      if (nodePid() === oldNode) return false;
      const response = await request(node, '/readyz', 'GET', {}).catch(() => null);
      if (!response?.ok) return false;
      const ready = await response.json();
      return ready.backend === 'nerdctl' && ready.nodeId === `deos-formal-${instance}`;
    }, 'the formal supervisor restarted the node process');
    assert.equal(nodeExec(['pidof', 'containerd']).trim(), containerdPid);
    const nodeWorkload = `/v1/workloads/${original.workloadId}?orgId=${encodeURIComponent(user.orgId)}`;
    await waitFor(async () => {
      const response = await request(node, nodeWorkload, 'GET', {
        'X-Deos-Internal-Token': internalToken,
      });
      assert.equal(response.status, 200);
      const view = await response.json();
      assert.equal(view.spec.id, original.workloadId);
      assert.equal(view.desired, 'stopped');
      assert.equal(view.recovered, true);
      if (view.status !== 'stopped') return false;
      assert.ok(
        !running().includes(runtimeName),
        'the node reported stopped while its actual nerdctl container was still running',
      );
      return true;
    }, 'the recovered node confirms the container has stopped');

    const stopped = await request(web, `${workspacePath}/stop`, 'POST', headers);
    assert.equal(stopped.status, 200);
    assert.equal((await stopped.json()).observedState, 'stopped');
    const content = await request(web, `${workspacePath}/content?path=${file}`, 'GET', headers);
    assert.equal(content.status, 200);
    assert.equal(await content.text(), marker);
    const restarted = await start();
    for (const key of ['id', 'workloadId', 'volumeId']) {
      assert.equal(restarted[key], original[key], `${key} persists across recovery`);
    }
    const newContainer = activeContainer();
    assert.equal(newContainer.State.Running, true);
    assert.notEqual(newContainer.Id, oldContainer.Id);
    assert.equal(nerdctl(['exec', runtimeName, 'cat', `/workspace/${file}`]), marker);
    assert.equal((await request(web, `${workspacePath}/stop`, 'POST', headers)).status, 200);
  },
);
