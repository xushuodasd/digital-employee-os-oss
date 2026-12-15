import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentRun,
  ApiWorkspace,
  ApiWorkspaceFiles,
  LoginResult,
} from '../../apps/shell/src/api/client';

// Opt-in Linux replay for persisted expired in-progress leases. Two synthetic
// "running, attempt 1, expired lease" rows, one per seeded owner and isolated
// org, are enqueued through the official scoped APIs and a disposable
// PostgreSQL fixture statement, then the exact owned nerdctl node is restarted
// so its real workers perform one recovery pass. No run is killed mid-dispatch;
// the expired states are seeded. B seeds only the effect row a real crash leaves
// after ClaimEffect commits 'sending', while the run's delivery_status stays at
// its pre-delivery blank default (only CompleteEffect writes that column).
//
// Sign-in deliberately uses a standalone Node fetch per account, not the shared
// Playwright request context: the API sets a browser-session cookie and revokes
// the previous browser session on the next sign-in, so two logins on one cookie
// jar leave the first bearer unusable.
const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
const fixtureTopic = '巡星验收通讯';
const reviewReason = '外部投递结果待核实，未自动重发';
const syntheticCSV = 'name,value\nalpha,1\nbeta,2\n';
const expectedReport =
  '# CSV Summary\n\n- Rows: 2\n- Columns: 2\n\n| Column | Non-empty |\n| --- | ---: |\n| name | 2 |\n| value | 2 |\n';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Docker = (...args: string[]) => string;
type Auth = Record<string, string>;
type Recovery = { requeued: number; attempts_exhausted: number; needs_review: number };
type RunState = {
  status: string;
  attempts: number;
  delivery: string;
  result: unknown;
  error: string;
  expired: boolean | null;
};
type BillingSnapshot = { ledgerIds: Set<string>; wallet: ApiBillingWallet };

function localDocker(): Docker {
  const command = (args: string[]) =>
    execFileSync('docker.exe', args, {
      encoding: 'utf8',
      timeout: 45_000,
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  const endpoint =
    process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT
      ? process.env.DOCKER_HOST
      : command([
          'context',
          'inspect',
          '--format',
          '{{ (index .Endpoints "docker").Host }}',
          '--',
          command(['context', 'show']),
        ]);
  expect(endpoint).toMatch(/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/);
  return (...args: string[]) => command(['--host', endpoint, ...args]);
}

function containerFacts(docker: Docker, name: string, role: string, fixture: string) {
  expect(name, 'the container name encodes its fixture role').toBe(
    `deos-formal-${role}-${fixture}`,
  );
  const [id, observed, label, running] = docker(
    'inspect',
    '--format',
    '{{.Id}}|{{.Name}}|{{index .Config.Labels "deos.formal.instance"}}|{{.State.Running}}',
    name,
  ).split('|');
  expect(id, 'a full container ID').toMatch(/^[0-9a-f]{64}$/);
  expect(observed, 'the named fixture container').toBe(`/${name}`);
  expect(label, 'the container belongs to this isolated fixture').toBe(fixture);
  expect(running, 'the fixture container is running').toBe('true');
  return id;
}

function volumeCreatedAt(docker: Docker, name: string, fixture: string) {
  const [observed, createdAt, label] = docker(
    'volume',
    'inspect',
    '--format',
    '{{.Name}}|{{.CreatedAt}}|{{index .Labels "deos.formal.instance"}}',
    name,
  ).split('|');
  expect(observed, 'the named fixture volume').toBe(name);
  expect(label, 'the volume belongs to this isolated fixture').toBe(fixture);
  expect(createdAt, 'the volume retains its creation time').toBeTruthy();
  return createdAt;
}

async function signIn(baseURL: string, email: string, password: string) {
  // No cookie jar is shared between calls, so each mutation below can carry the
  // exact owner bearer without another account's browser-session cookie.
  const response = await fetch(new URL('/v1/auth/login', baseURL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  expect(response.status, `sign in as ${email}`).toBe(200);
  const { token, user } = (await response.json()) as LoginResult;
  expect(user.email, 'the seeded synthetic account signed in').toBe(email);
  expect(token, `bearer token for ${email}`).toBeTruthy();
  return { user, auth: { Authorization: `Bearer ${token}` } as Auth };
}

async function getJSON<T>(request: APIRequestContext, path: string, auth: Auth) {
  const response = await request.get(path, { headers: auth });
  expect(response.status(), `GET ${path}`).toBe(200);
  return (await response.json()) as T;
}

test('expired running leases are reaped by real workers: retry once or park for review', async ({
  request,
  baseURL,
}) => {
  const dedicatedInstance = /^qiyao-scheduled-lease-[a-z0-9-]{1,14}$/;
  if (!instance || !dedicatedInstance.test(instance)) {
    test.skip(true, 'Use an isolated qiyao-scheduled-lease-* formal launcher.');
    throw new Error('Missing the dedicated formal expired-lease instance.');
  }
  test.setTimeout(260_000);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');
  const docker = localDocker();
  const roles = ['web', 'node', 'gateway', 'fixture', 'api', 'db'] as const;
  const names = Object.fromEntries(
    roles.map((role) => [role, `deos-formal-${role}-${instance}`] as const),
  ) as Record<(typeof roles)[number], string>;
  const ids = Object.fromEntries(
    roles.map((role) => [role, containerFacts(docker, names[role], role, instance)] as const),
  ) as Record<(typeof roles)[number], string>;
  expect(
    docker(
      'network',
      'inspect',
      '--format',
      '{{index .Labels "deos.formal.instance"}}',
      `deos-formal-net-${instance}`,
    ),
    'the isolated bridge belongs to this fixture',
  ).toBe(instance);
  // Canonical loopback only: the API and node are reached on 127.0.0.1.
  for (const [origin, role] of [
    [baseURL, 'web'],
    [nodeURL, 'node'],
  ] as const) {
    const url = new URL(origin);
    expect(url.protocol, 'plain loopback HTTP').toBe('http:');
    expect(url.hostname, 'canonical 127.0.0.1').toBe('127.0.0.1');
    expect(docker('port', names[role])).toContain(`127.0.0.1:${url.port}`);
  }
  const psql = (sql: string) =>
    docker(
      'exec',
      names.db,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'deos',
      '-d',
      'deos',
      '-c',
      sql,
    );
  expect(psql('SELECT current_database()'), 'the inspected database is the fixture DB').toBe(
    'deos',
  );
  const nodeReady = async () => {
    const response = await request.get(`${nodeURL}/readyz`);
    expect(response.status(), 'the node-agent stays reachable').toBe(200);
    return (await response.json()) as { status: string; nodeId: string; backend: string };
  };
  expect(await nodeReady(), 'the isolated node reports its fixture identity').toMatchObject({
    status: 'ready',
    nodeId: `deos-formal-${instance}`,
    backend: 'nerdctl',
  });
  const startedAt = (container: string) =>
    docker('inspect', '--format', '{{.State.StartedAt}}', container);
  const workerPids = () =>
    docker(
      'exec',
      names.node,
      'sh',
      '-ec',
      'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); case "$pid" in ""|*[!0-9]*) exit 3;; esac; test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; printf "%s\\n" "$pid"; done',
    )
      .split(/\s+/)
      .filter(Boolean);
  const noLiveWorkers = () =>
    docker(
      'exec',
      names.node,
      'sh',
      '-ec',
      'for d in /proc/[0-9]*; do if [ "$(readlink "$d/exe" 2>/dev/null)" = /artifacts/cloud-agent-worker ]; then printf "%s\\n" "${d##*/}"; fi; done',
    ).trim() === '';
  const counts = async () =>
    JSON.parse(
      docker('exec', names.node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'),
    ) as Record<string, number>;
  // The aggregate recovery line carries counts and no run, tenant, owner,
  // workspace, or provider identity.
  const recoveryEvents = () =>
    docker('logs', names.node)
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = line.match(/\{.*"msg":"cloud_agent_lease_recovery".*\}/);
        if (!match) return [];
        try {
          return [{ line: match[0], event: JSON.parse(match[0]) as Recovery }];
        } catch {
          return [];
        }
      });

  const ownerA = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const ownerB = await signIn(baseURL, 'other@deos.local', 'other1234');
  expect(ownerA.user.roles, 'demo is a seeded owner').toContain('owner');
  expect(ownerB.user.roles, 'other is a seeded owner').toContain('owner');
  expect(ownerB.user.orgId, 'the two synthetic owners use distinct orgs').not.toBe(
    ownerA.user.orgId,
  );
  const orgAId = ownerA.user.orgId;
  const orgBId = ownerB.user.orgId;
  const orgA = `/v1/orgs/${orgAId}`;
  const orgB = `/v1/orgs/${orgBId}`;
  const ensureUUID = (value: string, label: string) => {
    expect(value, `${label} is a UUID before it reaches SQL`).toMatch(uuidPattern);
    return value;
  };
  ensureUUID(orgAId, 'demo org');
  ensureUUID(orgBId, 'other org');
  ensureUUID(ownerA.user.id, 'demo owner');
  ensureUUID(ownerB.user.id, 'other owner');
  const wsPath = (org: string, workspace: ApiWorkspace) => `${org}/workspaces/${workspace.id}`;
  const runsFor = (auth: Auth, org: string, workspace: ApiWorkspace) => {
    const path = `${wsPath(org, workspace)}/agent/runs`;
    return async (skill: string) =>
      (
        await getJSON<{ items: ApiCloudAgentRun[] }>(
          request,
          `${path}?skill=${skill}&limit=100`,
          auth,
        )
      ).items;
  };
  // An empty skill lists the whole workspace run set, so assertions can prove
  // there are no duplicate or unexpected runs instead of filtering to a known ID.
  const allRunsFor = async (auth: Auth, org: string, workspace: ApiWorkspace) =>
    (
      await getJSON<{ items: ApiCloudAgentRun[] }>(
        request,
        `${wsPath(org, workspace)}/agent/runs?limit=100`,
        auth,
      )
    ).items;
  const workspaceFor = async (auth: Auth, org: string, orgId: string) => {
    const response = await request.post(`${org}/workspaces`, {
      headers: auth,
      data: { kind: 'personal' },
    });
    expect([200, 201]).toContain(response.status());
    const workspace = (await response.json()) as ApiWorkspace;
    expect(workspace).toMatchObject({ orgId, kind: 'personal' });
    ensureUUID(workspace.id, `${orgId} personal workspace`);
    expect((await request.post(`${wsPath(org, workspace)}/stop`, { headers: auth })).status()).toBe(
      200,
    );
    return workspace;
  };
  // The schema allows one running row per workspace, so two concurrently expired
  // rows must use two synthetic personal workspaces in distinct fixture orgs.
  const workspaceA = await workspaceFor(ownerA.auth, orgA, orgAId);
  const workspaceB = await workspaceFor(ownerB.auth, orgB, orgBId);
  expect(workspaceB.id, 'the two synthetic workspaces are distinct').not.toBe(workspaceA.id);
  const runsA = runsFor(ownerA.auth, orgA, workspaceA);
  const runsB = runsFor(ownerB.auth, orgB, workspaceB);
  // The dedicated instance is fresh: each synthetic workspace starts with no
  // runs at all, so later exact-set assertions cannot inherit hidden duplicates.
  expect(await allRunsFor(ownerA.auth, orgA, workspaceA), 'A starts with no runs').toEqual([]);
  expect(await allRunsFor(ownerB.auth, orgB, workspaceB), 'B starts with no runs').toEqual([]);
  expect(await runsA('csv-summary'), 'A starts with no csv-summary run').toEqual([]);
  expect(await runsB('daily-brief'), 'B starts with no daily-brief run').toEqual([]);
  const runCount = (orgId: string, ownerId: string, workspace: string) =>
    Number(
      psql(
        `SELECT count(*) FROM cloud_agent_runs WHERE org_id='${orgId}'::uuid AND owner_user_id='${ownerId}'::uuid AND workspace_id='${workspace}'::uuid`,
      ),
    );
  expect(runCount(orgAId, ownerA.user.id, workspaceA.id), 'A DB run baseline is empty').toBe(0);
  expect(runCount(orgBId, ownerB.user.id, workspaceB.id), 'B DB run baseline is empty').toBe(0);
  const nodeStartedAt = startedAt(names.node);
  const webStartedAt = startedAt(names.web);
  const dbStartedAt = startedAt(names.db);
  const volumeNames = [
    `deos-formal-state-${instance}`,
    `deos-formal-db-data-${instance}`,
    `deos-formal-gateway-data-${instance}`,
  ];
  const volumeTimes = volumeNames.map((name) => volumeCreatedAt(docker, name, instance));
  const countsBefore = await counts();
  const billingSnapshot = async (org: string, auth: Auth): Promise<BillingSnapshot> => ({
    ledgerIds: new Set(
      (
        await getJSON<{ items: ApiBillingLedgerEntry[] }>(
          request,
          `${org}/billing/ledger?limit=100`,
          auth,
        )
      ).items.map(({ id }) => id),
    ),
    wallet: await getJSON<ApiBillingWallet>(request, `${org}/billing/wallet`, auth),
  });
  const billingA = await billingSnapshot(orgA, ownerA.auth);
  const billingB = await billingSnapshot(orgB, ownerB.auth);
  const baselineAt = new Date().toISOString();
  let restore: string | undefined;
  try {
    // Stop exactly the two known worker processes. The node-agent stays up, so
    // the official API and workspace volumes remain usable. Mark the exact owned
    // node for restoration before the first real TERM attempt: if the signal
    // half-succeeds and a later assertion fails, finally still restarts it.
    const pids = workerPids();
    expect(pids, 'the fixture starts two real workers').toHaveLength(2);
    expect(new Set(pids).size).toBe(2);
    restore = ids.node;
    docker('exec', names.node, 'kill', '-TERM', ...pids);
    await expect.poll(() => noLiveWorkers(), { timeout: 20_000 }).toBe(true);
    expect(await nodeReady(), 'the node-agent remains ready during the outage').toMatchObject({
      status: 'ready',
      nodeId: `deos-formal-${instance}`,
      backend: 'nerdctl',
    });
    expect(startedAt(names.node), 'the node container was not restarted yet').toBe(nodeStartedAt);

    // A: disabled CSV plan with a tiny private synthetic input in demo's org.
    // B: disabled daily brief in the second owner's isolated org. Workers are
    // down, so both official run-now calls stay queued.
    const sourcePath = `fixtures/lease-replay-${randomUUID()}.csv`;
    expect(
      (
        await request.put(`${wsPath(orgA, workspaceA)}/agent/plans/csv-summary`, {
          headers: ownerA.auth,
          data: { enabled: false, time: '09:30', timezone: 'UTC', spec: { sourcePath } },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await request.put(
          `${wsPath(orgA, workspaceA)}/content?path=${encodeURIComponent(sourcePath)}`,
          {
            headers: { ...ownerA.auth, 'Content-Type': 'application/octet-stream' },
            data: Buffer.from(syntheticCSV, 'utf8'),
          },
        )
      ).status(),
      'upload the private synthetic CSV',
    ).toBe(204);
    expect(
      (
        await request.put(`${wsPath(orgB, workspaceB)}/agent/plans/daily-brief`, {
          headers: ownerB.auth,
          data: {
            enabled: false,
            time: '08:00',
            timezone: 'UTC',
            weekdays: [],
            spec: { topic: fixtureTopic, recipient: '' },
          },
        })
      ).status(),
    ).toBe(200);
    const enqueue = async (auth: Auth, org: string, workspace: ApiWorkspace, skill: string) => {
      const response = await request.post(`${wsPath(org, workspace)}/agent/runs`, {
        headers: { ...auth, 'Idempotency-Key': `lease-replay-${randomUUID()}` },
        data: { skill },
      });
      expect(response.status(), `enqueue ${skill}`).toBe(202);
      return (await response.json()) as ApiCloudAgentRun;
    };
    const runA = await enqueue(ownerA.auth, orgA, workspaceA, 'csv-summary');
    const runB = await enqueue(ownerB.auth, orgB, workspaceB, 'daily-brief');
    for (const [run, skill, orgId, ownerId, workspace] of [
      [runA, 'csv-summary', orgAId, ownerA.user.id, workspaceA],
      [runB, 'daily-brief', orgBId, ownerB.user.id, workspaceB],
    ] as const) {
      ensureUUID(run.id, `${skill} run`);
      expect(run).toMatchObject({
        skill,
        trigger: 'manual',
        status: 'queued',
        attempts: 0,
        orgId,
        ownerId,
        workspaceId: workspace.id,
      });
    }
    const runState = (
      id: string,
      orgId: string,
      workspace: string,
      ownerId: string,
      skill: string,
    ) =>
      JSON.parse(
        psql(
          `SELECT json_build_object('status',status,'attempts',attempts,'delivery',delivery_status,'result',result,'error',error_message,'expired',(lease_until<=now())) FROM cloud_agent_runs WHERE id='${id}'::uuid AND org_id='${orgId}'::uuid AND owner_user_id='${ownerId}'::uuid AND workspace_id='${workspace}'::uuid AND skill='${skill}'`,
        ),
      ) as RunState;
    const effectState = (orgId: string, runId: string, workspace: string) =>
      JSON.parse(
        psql(
          `SELECT COALESCE(json_agg(json_build_object('id',effect_id,'status',status)),'[]'::json) FROM cloud_agent_effects WHERE run_id='${runId}'::uuid AND org_id='${orgId}'::uuid AND workspace_id='${workspace}'::uuid`,
        ),
      ) as { id: string; status: string }[];
    // Whole-workspace DB run set, scoped by the exact org/owner/workspace, so a
    // duplicate or unexpected skill cannot hide behind a known-ID filter.
    const runSet = (orgId: string, ownerId: string, workspace: string) =>
      JSON.parse(
        psql(
          `SELECT COALESCE(json_agg(json_build_object('id',id,'skill',skill,'status',status,'attempts',attempts) ORDER BY id),'[]'::json) FROM cloud_agent_runs WHERE org_id='${orgId}'::uuid AND owner_user_id='${ownerId}'::uuid AND workspace_id='${workspace}'::uuid`,
        ),
      ) as { id: string; skill: string; status: string; attempts: number }[];
    expect(runState(runA.id, orgAId, workspaceA.id, ownerA.user.id, 'csv-summary')).toMatchObject({
      status: 'queued',
      attempts: 0,
    });
    expect(runState(runB.id, orgBId, workspaceB.id, ownerB.user.id, 'daily-brief')).toMatchObject({
      status: 'queued',
      attempts: 0,
    });
    expect(runSet(orgAId, ownerA.user.id, workspaceA.id), 'A accepted run is the only run').toEqual(
      [{ id: runA.id, skill: 'csv-summary', status: 'queued', attempts: 0 }],
    );
    expect(runSet(orgBId, ownerB.user.id, workspaceB.id), 'B accepted run is the only run').toEqual(
      [{ id: runB.id, skill: 'daily-brief', status: 'queued', attempts: 0 }],
    );

    // Disposable fixture statement scoped by exact org/owner/workspace/run UUIDs
    // and guarded by queued/attempt-0 preconditions. It converts A into an
    // expired attempt-1 running row with no effect. B gets the exact critical
    // crash-window state from guard.go ClaimEffect: the effect row is committed
    // 'sending', but cloud_agent_runs.delivery_status is untouched and stays its
    // pre-delivery blank default because only CompleteEffect writes it. No
    // message is sent. The DO block aborts this transaction inside PostgreSQL,
    // rolling everything back, unless each exact run/effect statement reached
    // exactly one row: no broad STOP, prefix, or non-ID predicate is involved.
    const recoveryBefore = recoveryEvents().length;
    psql(`
BEGIN;
DO $lease_replay_seed$
DECLARE
  requeued integer;
  reviewed integer;
  effect_rows integer;
BEGIN
  UPDATE cloud_agent_runs SET status='running', attempts=1, lease_id=gen_random_uuid(),
    lease_until=now()-interval '30 seconds', started_at=now()-interval '2 minutes', updated_at=now()
  WHERE id='${runA.id}'::uuid AND org_id='${orgAId}'::uuid
    AND owner_user_id='${ownerA.user.id}'::uuid AND workspace_id='${workspaceA.id}'::uuid
    AND skill='csv-summary' AND status='queued' AND attempts=0;
  GET DIAGNOSTICS requeued = ROW_COUNT;

  UPDATE cloud_agent_runs SET status='running', attempts=1, lease_id=gen_random_uuid(),
    lease_until=now()-interval '30 seconds', started_at=now()-interval '2 minutes', updated_at=now()
  WHERE id='${runB.id}'::uuid AND org_id='${orgBId}'::uuid
    AND owner_user_id='${ownerB.user.id}'::uuid AND workspace_id='${workspaceB.id}'::uuid
    AND skill='daily-brief' AND status='queued' AND attempts=0
    AND delivery_status='';
  GET DIAGNOSTICS reviewed = ROW_COUNT;

  INSERT INTO cloud_agent_effects (org_id, run_id, workspace_id, effect_id, idempotency_key, status, lease_id)
  SELECT org_id, id, workspace_id, 'lease-replay-simulated-mail', 'lease-replay-simulated-mail',
    'sending', lease_id
  FROM cloud_agent_runs
  WHERE id='${runB.id}'::uuid AND org_id='${orgBId}'::uuid
    AND owner_user_id='${ownerB.user.id}'::uuid AND workspace_id='${workspaceB.id}'::uuid
    AND skill='daily-brief' AND status='running' AND attempts=1
    AND delivery_status='' AND lease_id IS NOT NULL;
  GET DIAGNOSTICS effect_rows = ROW_COUNT;

  IF requeued <> 1 OR reviewed <> 1 OR effect_rows <> 1 THEN
    RAISE EXCEPTION 'expired lease seed expected exactly one exact run/job/effect row, got %/%/%',
      requeued, reviewed, effect_rows;
  END IF;
END
$lease_replay_seed$;
COMMIT;`);
    expect(runState(runA.id, orgAId, workspaceA.id, ownerA.user.id, 'csv-summary')).toMatchObject({
      status: 'running',
      attempts: 1,
      delivery: '',
      expired: true,
    });
    expect(
      runState(runB.id, orgBId, workspaceB.id, ownerB.user.id, 'daily-brief'),
      'the crash window leaves B delivery_status at its pre-delivery blank value',
    ).toMatchObject({
      status: 'running',
      attempts: 1,
      delivery: '',
      expired: true,
    });
    expect(effectState(orgAId, runA.id, workspaceA.id), 'A has no sending effect').toEqual([]);
    expect(effectState(orgBId, runB.id, workspaceB.id), 'only the effect is sending').toEqual([
      { id: 'lease-replay-simulated-mail', status: 'sending' },
    ]);

    // Restart only the exact owned node. Database, web, and volumes keep their
    // identity; the entrypoint starts real workers against the same durable state.
    expect(containerFacts(docker, names.node, 'node', instance)).toBe(ids.node);
    docker('restart', '--time', '15', ids.node);
    restore = undefined;
    expect(startedAt(names.node), 'the owned node was restarted').not.toBe(nodeStartedAt);
    await expect
      .poll(
        async () => {
          try {
            return (await nodeReady()).backend;
          } catch {
            return null;
          }
        },
        { timeout: 40_000 },
      )
      .toBe('nerdctl');
    await expect(async () => {
      expect(workerPids()).toHaveLength(2);
    }).toPass({ timeout: 20_000 });
    expect(startedAt(names.web), 'the web container was not restarted').toBe(webStartedAt);
    expect(startedAt(names.db), 'the database container was not restarted').toBe(dbStartedAt);
    expect(volumeNames.map((name) => volumeCreatedAt(docker, name, instance))).toEqual(volumeTimes);

    const runIdentity = ({
      id,
      skill,
      status,
      attempts,
      trigger,
      orgId,
      ownerId,
      workspaceId,
    }: ApiCloudAgentRun) => ({
      id,
      skill,
      status,
      attempts,
      trigger,
      orgId,
      ownerId,
      workspaceId,
    });
    let recoveredA: ApiCloudAgentRun | undefined;
    await expect
      .poll(
        async () => {
          const found = await runsA('csv-summary');
          if (found.length === 1 && found[0].id === runA.id && found[0].status === 'succeeded') {
            recoveredA = found[0];
          }
          return found.map(({ id, status }) => `${id}:${status}`);
        },
        { timeout: 90_000 },
      )
      .toEqual([`${runA.id}:succeeded`]);
    if (!recoveredA) throw new Error('The CSV lease was not recovered.');
    expect(recoveredA, 'A keeps its accepted ID and is retried as attempt 2').toMatchObject({
      id: runA.id,
      status: 'succeeded',
      attempts: 2,
      trigger: 'manual',
      skill: 'csv-summary',
      orgId: orgAId,
      ownerId: ownerA.user.id,
      workspaceId: workspaceA.id,
    });
    expect(recoveredA.result).toEqual({
      path: `agent-runs/${runA.id}.md`,
      deliveryStatus: 'skipped',
    });
    expect(
      (await allRunsFor(ownerA.auth, orgA, workspaceA)).map(runIdentity),
      'A full workspace run set is exactly the accepted recovered run',
    ).toEqual([
      {
        id: runA.id,
        skill: 'csv-summary',
        status: 'succeeded',
        attempts: 2,
        trigger: 'manual',
        orgId: orgAId,
        ownerId: ownerA.user.id,
        workspaceId: workspaceA.id,
      },
    ]);
    expect(
      runSet(orgAId, ownerA.user.id, workspaceA.id),
      'A DB run set is exactly the accepted recovered run',
    ).toEqual([{ id: runA.id, skill: 'csv-summary', status: 'succeeded', attempts: 2 }]);

    let parkedB: ApiCloudAgentRun | undefined;
    await expect
      .poll(
        async () => {
          const found = await runsB('daily-brief');
          if (found.length === 1 && found[0].id === runB.id) parkedB = found[0];
          return found.map(({ id, status }) => `${id}:${status}`);
        },
        { timeout: 90_000 },
      )
      .toEqual([`${runB.id}:needs_review`]);
    if (!parkedB) throw new Error('The in-flight brief was not parked.');
    expect(parkedB, 'B is parked with a fixed reason and not retried').toMatchObject({
      id: runB.id,
      status: 'needs_review',
      attempts: 1,
      trigger: 'manual',
      skill: 'daily-brief',
      deliveryStatus: 'unknown',
      error: reviewReason,
      orgId: orgBId,
      ownerId: ownerB.user.id,
      workspaceId: workspaceB.id,
    });
    expect(
      parkedB.error,
      'B displays the exact fixed safe recovery reason, not an internal detail',
    ).toBe(reviewReason);
    expect(parkedB.attempts, 'B is never retried automatically').toBe(1);
    expect(parkedB.result ?? null, 'B produced no result').toBeNull();
    expect(
      runState(runB.id, orgBId, workspaceB.id, ownerB.user.id, 'daily-brief'),
      'B persisted needs_review/unknown with the exact safe reason',
    ).toMatchObject({
      status: 'needs_review',
      attempts: 1,
      delivery: 'unknown',
      error: reviewReason,
    });
    expect(
      (await allRunsFor(ownerB.auth, orgB, workspaceB)).map(runIdentity),
      'B full workspace run set is exactly the accepted parked run',
    ).toEqual([
      {
        id: runB.id,
        skill: 'daily-brief',
        status: 'needs_review',
        attempts: 1,
        trigger: 'manual',
        orgId: orgBId,
        ownerId: ownerB.user.id,
        workspaceId: workspaceB.id,
      },
    ]);
    expect(
      runSet(orgBId, ownerB.user.id, workspaceB.id),
      'B DB run set is exactly the accepted parked run',
    ).toEqual([{ id: runB.id, skill: 'daily-brief', status: 'needs_review', attempts: 1 }]);

    // Give both live workers several dispatch ticks; nothing may change and no
    // duplicate run may appear in either complete workspace run set.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(
      (await allRunsFor(ownerA.auth, orgA, workspaceA)).map(runIdentity),
      'A still has exactly one run after the dispatch ticks',
    ).toEqual([
      {
        id: runA.id,
        skill: 'csv-summary',
        status: 'succeeded',
        attempts: 2,
        trigger: 'manual',
        orgId: orgAId,
        ownerId: ownerA.user.id,
        workspaceId: workspaceA.id,
      },
    ]);
    expect(
      (await allRunsFor(ownerB.auth, orgB, workspaceB)).map(runIdentity),
      'B still has exactly one parked run after the dispatch ticks',
    ).toEqual([
      {
        id: runB.id,
        skill: 'daily-brief',
        status: 'needs_review',
        attempts: 1,
        trigger: 'manual',
        orgId: orgBId,
        ownerId: ownerB.user.id,
        workspaceId: workspaceB.id,
      },
    ]);
    expect(await runsA('csv-summary')).toEqual([
      expect.objectContaining({ id: runA.id, status: 'succeeded', attempts: 2 }),
    ]);
    expect(await runsB('daily-brief')).toEqual([
      expect.objectContaining({
        id: runB.id,
        status: 'needs_review',
        attempts: 1,
        deliveryStatus: 'unknown',
        error: reviewReason,
      }),
    ]);
    expect(runSet(orgAId, ownerA.user.id, workspaceA.id)).toEqual([
      { id: runA.id, skill: 'csv-summary', status: 'succeeded', attempts: 2 },
    ]);
    expect(runSet(orgBId, ownerB.user.id, workspaceB.id)).toEqual([
      { id: runB.id, skill: 'daily-brief', status: 'needs_review', attempts: 1 },
    ]);
    expect(effectState(orgAId, runA.id, workspaceA.id)).toEqual([]);
    expect(effectState(orgBId, runB.id, workspaceB.id)).toEqual([
      { id: 'lease-replay-simulated-mail', status: 'unknown' },
    ]);

    // A wrote exactly one deterministic report; B wrote none.
    const report = await request.get(
      `${wsPath(orgA, workspaceA)}/content?path=${encodeURIComponent(`agent-runs/${runA.id}.md`)}`,
      { headers: ownerA.auth },
    );
    expect(report.status(), 'read A report').toBe(200);
    expect(Buffer.from(await report.body()).toString('utf8')).toBe(expectedReport);
    const files = await getJSON<ApiWorkspaceFiles>(
      request,
      `${wsPath(orgA, workspaceA)}/files?path=agent-runs`,
      ownerA.auth,
    );
    expect(
      files.items.map(({ name, isDir }) => ({ name, isDir })),
      'A agent-runs directory is exactly the one accepted report, with no duplicate',
    ).toEqual([{ name: `${runA.id}.md`, isDir: false }]);
    expect(
      (
        await request.get(
          `${wsPath(orgB, workspaceB)}/content?path=${encodeURIComponent(`agent-runs/${runB.id}.md`)}`,
          { headers: ownerB.auth },
        )
      ).status(),
      'B has no artifact',
    ).toBe(404);

    // Deterministic CSV plus a parked run: no model/mock call, meter entry,
    // charge, wallet movement, notification, or simulated mail delivery in
    // either synthetic org.
    expect(await counts()).toEqual(countsBefore);
    const assertBillingUnchanged = async (org: string, auth: Auth, before: BillingSnapshot) => {
      expect(
        (
          await getJSON<{ items: ApiBillingLedgerEntry[] }>(
            request,
            `${org}/billing/ledger?limit=100`,
            auth,
          )
        ).items.filter(({ id }) => !before.ledgerIds.has(id)),
        'no new ledger entry or charge',
      ).toEqual([]);
      expect(await getJSON<ApiBillingWallet>(request, `${org}/billing/wallet`, auth)).toMatchObject(
        {
          balanceMicros: before.wallet.balanceMicros,
          reservedMicros: 0,
        },
      );
    };
    await assertBillingUnchanged(orgA, ownerA.auth, billingA);
    await assertBillingUnchanged(orgB, ownerB.auth, billingB);
    expect(
      Number(
        psql(
          `SELECT count(*) FROM user_notifications WHERE (org_id, user_id) IN (('${orgAId}'::uuid, '${ownerA.user.id}'::uuid), ('${orgBId}'::uuid, '${ownerB.user.id}'::uuid)) AND created_at >= '${baselineAt}'::timestamptz`,
        ),
      ),
      'no new notification in either synthetic org',
    ).toBe(0);

    // One committed reaper pass emits identity-free aggregate counts.
    let newRecovery: { line: string; event: Recovery }[] = [];
    await expect
      .poll(
        () => {
          newRecovery = recoveryEvents().slice(recoveryBefore);
          return newRecovery.reduce<Recovery>(
            (sum, { event }) => ({
              requeued: sum.requeued + event.requeued,
              attempts_exhausted: sum.attempts_exhausted + event.attempts_exhausted,
              needs_review: sum.needs_review + event.needs_review,
            }),
            { requeued: 0, attempts_exhausted: 0, needs_review: 0 },
          );
        },
        { timeout: 60_000 },
      )
      .toEqual({ requeued: 1, attempts_exhausted: 0, needs_review: 1 });
    const recoveryLog = newRecovery.map(({ line }) => line).join('\n');
    for (const identity of [
      runA.id,
      runB.id,
      workspaceA.id,
      workspaceB.id,
      orgAId,
      orgBId,
      ownerA.user.id,
      ownerB.user.id,
    ]) {
      expect(recoveryLog, 'aggregate recovery logs omit identities').not.toContain(identity);
    }
    test.info().annotations.push({
      type: 'expired-lease-replay-evidence',
      description:
        `csvRun=${runA.id} sameId=true attempts=${recoveredA.attempts} reports=1 ` +
        `modelCalls=0 charges=0; briefRun=${runB.id} seedRunDelivery=blank ` +
        `seedEffect=sending status=${parkedB.status} attempts=${parkedB.attempts} ` +
        `delivery=${parkedB.deliveryStatus} reason=${reviewReason} ` +
        `effect=unknown autoRetries=0`,
    });
  } finally {
    if (restore) {
      try {
        docker('restart', '--time', '15', restore);
      } catch (error) {
        console.warn(`Could not restore the owned fixture node: ${String(error)}`);
      }
    }
  }
});
