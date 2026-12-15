import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentPlan,
  ApiCloudAgentRun,
  ApiUserNotification,
  ApiWorkspace,
  ApiWorkspaceFiles,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { installOrReuseFromMarket, signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
// The fixed RSS item served by the formal scheduled fixture. A non-empty
// recipient would commit the mail step; this proof deliberately leaves it blank.
const fixtureTopic = '巡星验收通讯';
const original = 'https://news.example.test/formal/scheduled-brief';
const successNotice = {
  kind: 'task.succeeded',
  title: '政策简报已生成',
  body: '定时政策简报已完成，可在应用内查看。',
} as const;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Docker = (...args: string[]) => string;
type ContainerFacts = { id: string; name: string; instance: string; running: boolean };
type VolumeFacts = { name: string; createdAt: string; instance: string };
type FixtureCounts = {
  scheduledInvocations: number;
  retryProviderCalls: number;
  retryFailures: number;
};
type PlanInput = {
  enabled: boolean;
  time: string;
  timezone: string;
  weekdays: number[];
  spec: { topic: string; recipient: string };
};
type PlanRow = {
  enabled: boolean;
  nextRunAtMs: number | null;
  topic: string;
  recipient: string;
  time: string;
  timezone: string;
};
type RunRow = {
  id: string;
  status: string;
  attempts: number;
  trigger: string;
  scheduledAtMs: number | null;
  topic: string;
  recipient: string;
};
type WorkspaceRow = {
  id: string;
  orgId: string;
  ownerUserId: string;
  kind: string;
  volumeId: string;
};

function localDocker(): Docker {
  const command = (args: string[]) =>
    execFileSync('docker.exe', args, { encoding: 'utf8', timeout: 45_000 }).trim();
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

function containerFacts(
  docker: Docker,
  name: string,
  role: string,
  instance: string,
): ContainerFacts {
  expect(name, 'the container name encodes its fixture role').toBe(
    `deos-formal-${role}-${instance}`,
  );
  const [id, observedName, label, running] = docker(
    'inspect',
    '--format',
    '{{.Id}}|{{.Name}}|{{index .Config.Labels "deos.formal.instance"}}|{{.State.Running}}',
    name,
  ).split('|');
  expect(id, 'a full container ID').toMatch(/^[0-9a-f]{64}$/);
  expect(observedName, 'the inspected container is the named fixture role').toBe(`/${name}`);
  expect(label, 'the container belongs to this isolated fixture').toBe(instance);
  expect(running, 'the fixture container is running').toBe('true');
  return { id, name: observedName, instance: label, running: running === 'true' };
}

function volumeFacts(docker: Docker, name: string, instance: string): VolumeFacts {
  const [observedName, createdAt, label] = docker(
    'volume',
    'inspect',
    '--format',
    '{{.Name}}|{{.CreatedAt}}|{{index .Labels "deos.formal.instance"}}',
    name,
  ).split('|');
  expect(observedName, 'the volume is the named fixture volume').toBe(name);
  expect(label, 'the volume belongs to this isolated fixture').toBe(instance);
  expect(createdAt, 'the volume retains its original creation time').toBeTruthy();
  return { name: observedName, createdAt, instance: label };
}

function caller(baseURL: string, token?: string) {
  return (path: string, method = 'GET', body?: unknown) =>
    fetch(new URL(path, baseURL), {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
}

async function read<T>(response: Response, label: string) {
  expect(response.status, label).toBe(200);
  return (await response.json()) as T;
}

async function signIn(baseURL: string, email: string, password: string) {
  const { token, user } = await read<LoginResult>(
    await caller(baseURL)('/v1/auth/login', 'POST', { email, password }),
    `sign in as local fixture account ${email}`,
  );
  return { token, user, call: caller(baseURL, token) };
}

test('a due scheduled brief catches up exactly once after both workers are stopped across the due time', async ({
  browser,
  baseURL,
}) => {
  const dedicatedInstance = /^qiyao-scheduled-outage-[a-z0-9-]{1,13}$/;
  if (!instance || !dedicatedInstance.test(instance)) {
    test.skip(true, 'Use an isolated qiyao-scheduled-outage-* formal launcher.');
    throw new Error('Missing the dedicated formal scheduled outage instance.');
  }
  test.setTimeout(260_000);
  expect(instance).toMatch(dedicatedInstance);
  expect(browser.browserType().name(), 'the proof uses the real Playwright Chromium').toBe(
    'chromium',
  );
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');

  const docker = localDocker();
  const roles = ['web', 'node', 'gateway', 'fixture', 'api', 'db'] as const;
  const containers = Object.fromEntries(
    roles.map((role) => [role, `deos-formal-${role}-${instance}`] as const),
  ) as Record<(typeof roles)[number], string>;
  const facts = Object.fromEntries(
    roles.map((role) => [role, containerFacts(docker, containers[role], role, instance)] as const),
  ) as Record<(typeof roles)[number], ContainerFacts>;
  const network = `deos-formal-net-${instance}`;
  expect(
    docker('network', 'inspect', '--format', '{{index .Labels "deos.formal.instance"}}', network),
    'the isolated bridge belongs to this fixture',
  ).toBe(instance);

  // Canonical loopback only: the browser and every published port stay on
  // 127.0.0.1, and every container is attached to the instance bridge.
  for (const [origin, role] of [
    [baseURL, 'web'],
    [nodeURL, 'node'],
  ] as const) {
    const url = new URL(origin);
    expect(url.protocol, 'the formal stack must be plain loopback HTTP').toBe('http:');
    expect(url.hostname, 'the formal stack must use canonical 127.0.0.1').toBe('127.0.0.1');
    expect(docker('port', containers[role])).toContain(`127.0.0.1:${url.port}`);
  }
  for (const role of ['web', 'node', 'gateway', 'api', 'db'] as const) {
    const published = docker('port', containers[role]);
    expect(published, `${role} publishes a loopback port`).not.toBe('');
    for (const line of published.split(/\r?\n/)) {
      expect(line, `${role} publishes a container port on 127.0.0.1 only`).toMatch(
        /^\d+\/(?:tcp|udp) -> 127\.0\.0\.1:\d+$/,
      );
    }
  }
  for (const role of roles) {
    expect(
      docker(
        'inspect',
        '--format',
        `{{ (index .NetworkSettings.Networks "${network}").IPAddress }}`,
        containers[role],
      ),
      `${role} is attached only to the instance bridge`,
    ).toMatch(/^\d{1,3}(?:\.\d{1,3}){3}$/);
  }

  const psql = (sql: string) =>
    docker(
      'exec',
      containers.db,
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
    const response = await caller(nodeURL)('/readyz');
    expect(response.status, 'the node-agent stays reachable').toBe(200);
    return (await response.json()) as {
      status: string;
      nodeId: string;
      backend: string;
    };
  };
  expect(await nodeReady(), 'the isolated node reports its fixture identity').toMatchObject({
    status: 'ready',
    nodeId: `deos-formal-${instance}`,
    backend: 'nerdctl',
  });

  const nodeAgentPid = () =>
    docker('exec', containers.node, 'cat', '/run/deos-formal/node-agent.pid');
  const startedAt = (container: string) =>
    docker('inspect', '--format', '{{.State.StartedAt}}', container);
  const workerPids = () => {
    const pids = docker(
      'exec',
      containers.node,
      'sh',
      '-ec',
      'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); case "$pid" in ""|*[!0-9]*) exit 3;; esac; test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; printf "%s\\n" "$pid"; done',
    )
      .split(/\s+/)
      .filter(Boolean);
    expect(pids, 'both scheduled worker pid files resolve to real workers').toHaveLength(2);
    expect(new Set(pids).size, 'the two scheduled workers have distinct PIDs').toBe(2);
    return pids;
  };
  const noLiveWorkers = () =>
    docker(
      'exec',
      containers.node,
      'sh',
      '-ec',
      'for d in /proc/[0-9]*; do if [ "$(readlink "$d/exe" 2>/dev/null)" = /artifacts/cloud-agent-worker ]; then printf "%s\\n" "${d##*/}"; fi; done',
    ).trim() === '';
  const pidIsWorker = (pid: string) =>
    docker(
      'exec',
      containers.node,
      'sh',
      '-ec',
      `if [ "$(readlink "/proc/${pid}/exe" 2>/dev/null)" = /artifacts/cloud-agent-worker ]; then printf yes; fi`,
    ) === 'yes';
  const fixtureCounts = async () =>
    JSON.parse(
      docker('exec', containers.node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'),
    ) as FixtureCounts;

  expect(workerPids(), 'the isolated fixture starts exactly two real workers').toHaveLength(2);
  expect(await nodeReady()).toMatchObject({ backend: 'nerdctl' });
  const countsBefore = await fixtureCounts();
  const originalNode = facts.node;
  const originalNodeStartedAt = startedAt(containers.node);
  const originalNodeAgentPid = nodeAgentPid();
  const originalDb = facts.db;
  const originalWebStartedAt = startedAt(containers.web);
  const originalDbStartedAt = startedAt(containers.db);
  const stateVolume = volumeFacts(docker, `deos-formal-state-${instance}`, instance);
  const databaseVolume = volumeFacts(docker, `deos-formal-db-data-${instance}`, instance);
  const gatewayVolume = volumeFacts(docker, `deos-formal-gateway-data-${instance}`, instance);
  const baselineAt = new Date().toISOString();

  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  expect(owner.user.email, 'the fixture login is the seeded owner').toBe('demo@deos.local');
  const org = `/v1/orgs/${owner.user.orgId}`;
  expect(owner.user.orgId).toMatch(uuidPattern);
  expect(owner.user.id).toMatch(uuidPattern);
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
  expect(workspace).toMatchObject({ orgId: owner.user.orgId, kind: 'personal' });
  expect(workspace.id).toMatch(uuidPattern);
  const workspacePath = `${org}/workspaces/${workspace.id}`;
  const planPath = `${workspacePath}/agent/plans/daily-brief`;
  const runsPath = `${workspacePath}/agent/runs`;
  const stopped = { desiredState: 'stopped', observedState: 'stopped' };

  const getWorkspace = async () =>
    read<ApiWorkspace>(await owner.call(workspacePath), 'personal workspace');
  const getRuns = async () =>
    (
      await read<{ items: ApiCloudAgentRun[] }>(
        await owner.call(`${runsPath}?skill=daily-brief`),
        'runs',
      )
    ).items;
  const getWallet = async () =>
    read<ApiBillingWallet>(await owner.call(`${org}/billing/wallet`), 'wallet');
  const getCharges = async () =>
    (
      await read<{ items: ApiBillingLedgerEntry[] }>(
        await owner.call(`${org}/billing/ledger`),
        'ledger',
      )
    ).items.filter((entry) => entry.model === 'formal-brief' && entry.entryType === 'charge');
  const notificationsPath = `${org}/notifications`;
  const getNotifications = async () =>
    (
      await read<{ items: ApiUserNotification[] }>(
        await owner.call(`${notificationsPath}?limit=30`),
        'notifications',
      )
    ).items;
  const newBriefNotices = async (previousIds: ReadonlySet<string>) =>
    (await getNotifications()).filter(
      (entry) =>
        !previousIds.has(entry.id) &&
        entry.kind === successNotice.kind &&
        entry.title === successNotice.title &&
        entry.body === successNotice.body,
    );

  expect(await getWorkspace()).toMatchObject(stopped);
  const workspaceRows = JSON.parse(
    psql(
      `SELECT COALESCE(json_agg(json_build_object('id', id, 'orgId', org_id, 'ownerUserId', owner_user_id, 'kind', kind, 'volumeId', COALESCE(volume_id::text, ''))), '[]'::json) FROM workspaces WHERE org_id='${owner.user.orgId}'::uuid AND id='${workspace.id}'::uuid`,
    ),
  ) as WorkspaceRow[];
  expect(workspaceRows, 'the fixture DB has exactly the owned personal workspace').toHaveLength(1);
  expect(workspaceRows[0]).toMatchObject({
    id: workspace.id,
    orgId: owner.user.orgId,
    ownerUserId: owner.user.id,
    kind: 'personal',
  });
  // A personal workspace's effective node volume ID is its stored volume ID or,
  // when no separate volume was ever recorded, the stable workspace ID.
  const originalWorkspaceVolumeId = workspaceRows[0].volumeId || workspace.id;
  const originalRuns = await getRuns();
  expect(
    originalRuns.filter(({ status }) => status === 'queued' || status === 'running'),
    'no unrelated active run precedes this proof',
  ).toHaveLength(0);
  const previousRunIds = new Set(originalRuns.map(({ id }) => id));
  const previousChargeIds = new Set((await getCharges()).map(({ id }) => id));
  const previousNoticeIds = new Set((await getNotifications()).map(({ id }) => id));
  const balanceBefore = (await getWallet()).balanceMicros;

  const planInput: PlanInput = {
    enabled: true,
    time: '00:00',
    timezone: 'UTC',
    weekdays: [],
    spec: { topic: fixtureTopic, recipient: '' },
  };
  let scheduledAt = 0;
  let restoreAfterOutage: (() => Promise<void>) | undefined;

  const planRow = () =>
    (
      JSON.parse(
        psql(
          `SELECT COALESCE(json_agg(json_build_object('enabled', enabled, 'nextRunAtMs', (extract(epoch FROM next_run_at) * 1000)::bigint, 'topic', spec->>'topic', 'recipient', COALESCE(spec->>'recipient', ''), 'time', run_time, 'timezone', timezone)), '[]'::json) FROM cloud_agent_plans WHERE org_id='${owner.user.orgId}'::uuid AND workspace_id='${workspace.id}'::uuid AND skill='daily-brief'`,
        ),
      ) as PlanRow[]
    )[0];
  const runRows = () =>
    JSON.parse(
      psql(
        `SELECT COALESCE(json_agg(json_build_object('id', id, 'status', status, 'attempts', attempts, 'trigger', trigger, 'scheduledAtMs', (extract(epoch FROM scheduled_at) * 1000)::bigint, 'topic', spec->>'topic', 'recipient', COALESCE(spec->>'recipient', ''))), '[]'::json) FROM cloud_agent_runs WHERE org_id='${owner.user.orgId}'::uuid AND workspace_id='${workspace.id}'::uuid AND skill='daily-brief' AND scheduled_at IS NOT NULL AND (extract(epoch FROM scheduled_at) * 1000)::bigint = ${scheduledAt}`,
      ),
    ) as RunRow[];
  const chargeCountSinceBaseline = () =>
    Number(
      psql(
        `SELECT count(*) FROM billing_ledger WHERE org_id='${owner.user.orgId}'::uuid AND model='formal-brief' AND entry_type='charge' AND created_at >= '${baselineAt}'::timestamptz`,
      ),
    );
  const noticeCountSinceBaseline = () =>
    Number(
      psql(
        `SELECT count(*) FROM user_notifications WHERE org_id='${owner.user.orgId}'::uuid AND user_id='${owner.user.id}'::uuid AND kind='${successNotice.kind}' AND title='${successNotice.title}' AND body='${successNotice.body}' AND created_at >= '${baselineAt}'::timestamptz`,
      ),
    );

  // Clear any plan left by an earlier run in this workspace so an already
  // overdue slot or a preserved recipient cannot fire before this proof starts.
  const cleared = await owner.call(planPath, 'PUT', { ...planInput, enabled: false });
  expect(cleared.status, 'clear the preceding plan state').toBe(200);

  try {
    let contextClosed = false;
    const context = await browser.newContext({ baseURL });
    context.on('close', () => {
      contextClosed = true;
    });
    try {
      const page = await context.newPage();
      await signInWebOS(page);
      const app = await installOrReuseFromMarket(page, '政策、情报员工');
      await app.getByLabel('关注主题').fill(fixtureTopic);
      await app.getByLabel('时区').fill(planInput.timezone);
      await app.getByRole('radio', { name: '每天' }).check();
      await app.getByRole('checkbox', { name: '启用每日计划' }).check();
      // Deterministic next UTC minute with 70-129 seconds of headroom for
      // stopping both workers before the real clock reaches the due instant.
      scheduledAt = Math.ceil((Date.now() + 70_000) / 60_000) * 60_000;
      planInput.time = new Date(scheduledAt).toISOString().slice(11, 16);
      await app.getByLabel('每天时间').fill(planInput.time);
      const saving = page.waitForResponse(
        (response) => response.url().endsWith(planPath) && response.request().method() === 'PUT',
      );
      await app.getByRole('button', { name: '保存计划' }).click();
      const response = await saving;
      expect(response.status(), 'save the schedule through the installed app').toBe(200);
      const { plan } = (await response.json()) as { plan: ApiCloudAgentPlan };
      expect(Date.parse(plan.nextRunAt ?? ''), 'the app scheduled the next UTC minute').toBe(
        scheduledAt,
      );
    } finally {
      await context.close();
    }
    expect(contextClosed, 'the real Chromium context is closed').toBe(true);

    // The installed app preserves an earlier plan's spec. Re-assert the exact
    // blank recipient and daily recurrence so this proof can never send mail,
    // while keeping the already durable due slot.
    const committed = await owner.call(planPath, 'PUT', planInput);
    expect(committed.status, 'commit the blank-recipient fixture plan').toBe(200);
    const { plan: committedPlan } = (await committed.json()) as { plan: ApiCloudAgentPlan };
    expect(Date.parse(committedPlan.nextRunAt ?? '')).toBe(scheduledAt);
    expect(committedPlan.spec).toMatchObject({ topic: fixtureTopic });
    expect(committedPlan.spec.recipient ?? '').toBe('');
    expect(Date.now(), 'the browser is closed before the plan is due').toBeLessThan(scheduledAt);

    // Gracefully stop exactly the two distinct numeric worker PIDs and prove the
    // node-agent itself keeps serving while no scheduled worker exists.
    const pids = workerPids();
    expect(Date.now(), 'workers are stopped with time to spare').toBeLessThan(scheduledAt - 5_000);
    docker('exec', containers.node, 'kill', '-TERM', ...pids);
    await expect.poll(() => noLiveWorkers(), { timeout: 20_000 }).toBe(true);
    restoreAfterOutage = async () => {
      const current = containerFacts(docker, containers.node, 'node', instance);
      if (current.id !== originalNode.id || current.name !== `/${containers.node}`) {
        throw new Error('Refusing to restore a node container that is not the owned fixture node.');
      }
      await expect.poll(() => noLiveWorkers(), { timeout: 20_000 }).toBe(true);
      docker('restart', '--time', '15', current.id);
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
    };
    expect(
      pids.map(pidIsWorker),
      'the exact stopped PIDs no longer run a cloud-agent worker',
    ).toEqual([false, false]);
    expect(
      await nodeReady(),
      'the original node-agent remains ready during the outage',
    ).toMatchObject({ status: 'ready', nodeId: `deos-formal-${instance}`, backend: 'nerdctl' });
    expect(nodeAgentPid(), 'the original node-agent process was not restarted').toBe(
      originalNodeAgentPid,
    );
    expect(containerFacts(docker, containers.node, 'node', instance).id).toBe(originalNode.id);
    expect(
      startedAt(containers.node),
      'the node container itself was never restarted during the outage',
    ).toBe(originalNodeStartedAt);
    expect(noLiveWorkers(), 'no scheduled worker survives the intentional outage').toBe(true);

    // Wait past the real due time plus five seconds. This uses wall-clock time,
    // not a fake clock or clock manipulation.
    const wait = scheduledAt + 5_000 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    expect(Date.now(), 'the due instant plus five seconds has passed').toBeGreaterThanOrEqual(
      scheduledAt + 5_000,
    );

    const duringPlan = planRow();
    expect(duringPlan, 'exactly one due plan remains pending').toBeDefined();
    expect(duringPlan).toMatchObject({
      enabled: true,
      nextRunAtMs: scheduledAt,
      topic: fixtureTopic,
      recipient: '',
      timezone: 'UTC',
    });
    expect(duringPlan.nextRunAtMs, 'the plan is due').toBeLessThanOrEqual(Date.now());
    expect(runRows(), 'the down workers materialized no scheduled run').toEqual([]);
    expect(
      (await getRuns()).filter(({ id }) => !previousRunIds.has(id)),
      'the outage materialized no run at all',
    ).toHaveLength(0);
    expect(chargeCountSinceBaseline(), 'the outage produced no ledger charge').toBe(0);
    expect(noticeCountSinceBaseline(), 'the outage produced no notification').toBe(0);
    expect((await getWallet()).balanceMicros, 'the outage spent nothing').toBe(balanceBefore);
    expect(
      await newBriefNotices(previousNoticeIds),
      'the outage produced no brief notice',
    ).toHaveLength(0);
    const countsDuringOutage = await fixtureCounts();
    expect(
      countsDuringOutage.scheduledInvocations - countsBefore.scheduledInvocations,
      'the outage produced no mock model call',
    ).toBe(0);
    expect(
      countsDuringOutage.retryProviderCalls - countsBefore.retryProviderCalls,
      'the outage produced no retry provider call',
    ).toBe(0);
    expect(await getWorkspace(), 'the workspace stayed stopped through the outage').toMatchObject(
      stopped,
    );

    // Restart only the exact owned node container by full ID. Its restart starts
    // fresh workers, and the original DB, web, workspace and volumes stay put.
    const nodeBeforeRestart = containerFacts(docker, containers.node, 'node', instance);
    expect(nodeBeforeRestart.id).toBe(originalNode.id);
    docker('restart', '--time', '15', nodeBeforeRestart.id);
    restoreAfterOutage = undefined;
    expect(startedAt(containers.node), 'the owned node container was restarted').not.toBe(
      originalNodeStartedAt,
    );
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
      workerPids();
    }).toPass({ timeout: 20_000 });

    expect(startedAt(containers.web), 'the web container was not restarted').toBe(
      originalWebStartedAt,
    );
    expect(startedAt(containers.db), 'the database container was not restarted').toBe(
      originalDbStartedAt,
    );
    expect(containerFacts(docker, containers.node, 'node', instance).id).toBe(originalNode.id);
    expect(containerFacts(docker, containers.db, 'db', instance).id).toBe(originalDb.id);
    expect(volumeFacts(docker, `deos-formal-state-${instance}`, instance)).toEqual(stateVolume);
    expect(volumeFacts(docker, `deos-formal-db-data-${instance}`, instance)).toEqual(
      databaseVolume,
    );
    expect(volumeFacts(docker, `deos-formal-gateway-data-${instance}`, instance)).toEqual(
      gatewayVolume,
    );
    expect(await getWorkspace()).toMatchObject({ ...stopped, id: workspace.id });
    const recoveredWorkspaceRow = (
      JSON.parse(
        psql(
          `SELECT COALESCE(json_agg(json_build_object('id', id, 'orgId', org_id, 'ownerUserId', owner_user_id, 'kind', kind, 'volumeId', COALESCE(volume_id::text, ''))), '[]'::json) FROM workspaces WHERE org_id='${owner.user.orgId}'::uuid AND id='${workspace.id}'::uuid`,
        ),
      ) as WorkspaceRow[]
    )[0];
    expect(recoveredWorkspaceRow).toMatchObject({
      id: workspace.id,
      orgId: owner.user.orgId,
      ownerUserId: owner.user.id,
      kind: 'personal',
    });
    expect(
      recoveredWorkspaceRow.volumeId || recoveredWorkspaceRow.id,
      'the workspace keeps its original effective volume ID',
    ).toBe(originalWorkspaceVolumeId);

    let run: ApiCloudAgentRun | undefined;
    const newRuns = async () => (await getRuns()).filter(({ id }) => !previousRunIds.has(id));
    await expect
      .poll(
        async () => {
          const candidates = (await newRuns()).filter(
            ({ scheduledAt: value }) => value !== undefined && Date.parse(value) === scheduledAt,
          );
          if (candidates.length === 1) [run] = candidates;
          return (
            candidates.length === 1 &&
            ['succeeded', 'failed', 'canceled', 'needs_review'].includes(candidates[0].status)
          );
        },
        { timeout: 90_000 },
      )
      .toBe(true);
    if (!run) throw new Error('The catch-up scheduled run was absent.');

    expect(run, 'the due slot is recovered exactly once').toMatchObject({
      trigger: 'schedule',
      status: 'succeeded',
      attempts: 1,
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
      workspaceId: workspace.id,
      skill: 'daily-brief',
    });
    expect(run.deliveryStatus ?? '', 'a blank recipient sends no mail').toBe('');
    expect(Date.parse(run.scheduledAt ?? ''), 'the run keeps the first due instant').toBe(
      scheduledAt,
    );
    expect(run.spec).toMatchObject({ topic: fixtureTopic });
    expect(run.spec.recipient ?? '', 'the accepted run has a blank recipient').toBe('');

    const result = run.result as { path: string } | undefined;
    expect(result?.path).toBe(`agent-runs/${run.id}.md`);
    const artifactPath = `${workspacePath}/content?path=${encodeURIComponent(result?.path ?? '')}`;
    const readArtifact = async () => {
      const response = await owner.call(artifactPath);
      expect(response.status, 'read the recovered article').toBe(200);
      return Buffer.from(await response.arrayBuffer());
    };
    const saved = await readArtifact();
    const markdown = saved.toString('utf8');
    expect(markdown).toContain('# 巡星本地定时简报');
    expect(markdown).toContain('巡星验收通讯已发布。');
    expect(markdown).toContain(`[巡星验收通讯](${original})`);
    expect(await getWorkspace()).toMatchObject(stopped);

    const files = await read<ApiWorkspaceFiles>(
      await owner.call(`${workspacePath}/files?path=agent-runs`),
      'agent runs directory',
    );
    const articles = files.items.filter((item) => !item.isDir && item.name.startsWith(run.id));
    expect(articles, 'the catch-up produced exactly one durable article').toHaveLength(1);
    expect(articles[0].name).toBe(`${run.id}.md`);

    const chargesAfter = await getCharges();
    const newCharges = chargesAfter.filter(({ id }) => !previousChargeIds.has(id));
    expect(newCharges, 'the catch-up produced exactly one settled charge').toHaveLength(1);
    const digest = (fields: string[]) =>
      createHash('sha256').update(fields.join('\0')).digest('hex');
    const key = `dialog-${digest([owner.user.orgId, owner.user.id, run.id, '1'])}`;
    const requestId = digest([owner.user.orgId, owner.user.id, key]).slice(0, 32);
    expect(newCharges[0]).toMatchObject({
      requestId,
      model: 'formal-brief',
      entryType: 'charge',
      capability: 'chat',
      amountMicros: -120,
      usageUnits: { input_tokens_1k: 0.008, output_tokens_1k: 0.004 },
    });
    expect(await getWallet()).toMatchObject({
      balanceMicros: balanceBefore + newCharges[0].amountMicros,
      reservedMicros: 0,
    });

    const notices = await newBriefNotices(previousNoticeIds);
    expect(notices, 'the catch-up commits exactly one brief notice').toHaveLength(1);
    expect(notices[0]).toMatchObject({ ...successNotice, read: false });
    expect(notices[0].taskId ?? '').toBe('');
    expect(notices[0].artifactPath ?? '').toBe('');
    expect(notices[0].cloudAgentRun).toEqual({
      workspaceId: workspace.id,
      runId: run.id,
    });

    const countsAfter = await fixtureCounts();
    expect(
      countsAfter.scheduledInvocations - countsBefore.scheduledInvocations,
      'the catch-up made exactly one mock model call',
    ).toBe(1);
    expect(
      countsAfter.retryProviderCalls - countsBefore.retryProviderCalls,
      'the catch-up made no retry provider call',
    ).toBe(0);
    expect(
      countsAfter.retryFailures - countsBefore.retryFailures,
      'the catch-up saw no synthetic failure',
    ).toBe(0);

    // Both workers are ready again. Repeated stable queries (fixed slot, no
    // ordering or moving predicates) must stay at exactly one row/side effect.
    expect(await nodeReady()).toMatchObject({ backend: 'nerdctl' });
    const recoveredPids = workerPids();
    expect(new Set(recoveredPids).size).toBe(2);
    const stableCounts = () => ({
      runs: runRows().length,
      charges: chargeCountSinceBaseline(),
      notices: noticeCountSinceBaseline(),
    });
    expect(stableCounts()).toEqual({ runs: 1, charges: 1, notices: 1 });
    expect(runRows()).toHaveLength(1);
    expect(runRows()[0]).toMatchObject({
      id: run.id,
      status: 'succeeded',
      attempts: 1,
      trigger: 'schedule',
      scheduledAtMs: scheduledAt,
      topic: fixtureTopic,
      recipient: '',
    });
    expect((await newRuns()).filter(({ id }) => id === run?.id)).toHaveLength(1);

    const nextPlan = planRow();
    expect(nextPlan, 'the recovered plan remains exactly one row').toBeDefined();
    expect(nextPlan.enabled).toBe(true);
    expect(nextPlan.nextRunAtMs, 'the plan advances to the next day at the same UTC time').toBe(
      scheduledAt + 86_400_000,
    );
    expect(nextPlan).toMatchObject({
      topic: fixtureTopic,
      recipient: '',
      time: planInput.time,
      timezone: 'UTC',
    });

    // Give both live workers several one-second dispatch ticks, then repeat the
    // identical stable queries. A duplicate claim, charge or notice would show.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(workerPids(), 'both restarted workers are still valid').toHaveLength(2);
    expect(noLiveWorkers()).toBe(false);
    expect(stableCounts()).toEqual({ runs: 1, charges: 1, notices: 1 });
    expect(await newBriefNotices(previousNoticeIds)).toEqual(notices);
    expect((await getCharges()).filter(({ id }) => !previousChargeIds.has(id))).toEqual(newCharges);
    expect(
      (await newRuns()).filter(({ id }) => id === run?.id),
      'a restarted worker did not replay the run',
    ).toHaveLength(1);
    expect(
      (await fixtureCounts()).scheduledInvocations - countsBefore.scheduledInvocations,
      'two workers do not produce a second model call',
    ).toBe(1);
    expect(planRow().nextRunAtMs).toBe(scheduledAt + 86_400_000);
    expect(await readArtifact()).toEqual(saved);

    test.info().annotations.push({
      type: 'scheduled-worker-outage-evidence',
      description:
        `run=${run.id} scheduledAt=${new Date(scheduledAt).toISOString()} attempts=${run.attempts} ` +
        `modelCalls=1 charges=1 notices=1 nextRunAt=${new Date(
          nextPlan.nextRunAtMs ?? 0,
        ).toISOString()}`,
    });
    console.log(
      `Worker outage recovered ${run.id} exactly once from scheduledAt ${new Date(
        scheduledAt,
      ).toISOString()}; both workers restarted without duplicate run, model call, charge, file or notice.`,
    );
  } finally {
    // Stop a failed run from materializing a surprise catch-up after the node is
    // restored. The formal wrapper owns the fixture lifecycle; this is best effort.
    try {
      await owner.call(planPath, 'PUT', { ...planInput, enabled: false });
    } catch {
      // The wrapper's Stop handles owned resources even if this call fails.
    }
    if (restoreAfterOutage) {
      try {
        await restoreAfterOutage();
      } catch (error) {
        console.warn(`Could not restore the owned fixture node: ${String(error)}`);
      }
    }
  }
});
