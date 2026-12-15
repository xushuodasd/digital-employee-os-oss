import { execFileSync } from 'node:child_process';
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
const original = 'https://news.example.test/formal/scheduled-brief';
// Reserved for this regression. The fixture serves one synthetic 503 for a
// topic starting with this marker, then answers normally.
const retryTopicPrefix = 'deos-scheduled-retry';

function localDocker() {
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

test('a scheduled brief retries a transient provider failure without duplicating fee, artifact, or notice', async ({
  browser,
  baseURL,
}) => {
  test.skip(!instance, 'Use the isolated formal scheduled retry launcher.');
  test.setTimeout(230_000);
  expect(instance).toMatch(/^qiyao-scheduled-[a-z0-9-]{1,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');

  // A fresh topic keeps the fixture's one-shot synthetic failure repeatable
  // across test retries while the second term still matches the fixed RSS
  // article, so the artifact keeps its original source link.
  const topic = `${retryTopicPrefix}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)} 巡星验收通讯`;

  const docker = localDocker();
  const node = `deos-formal-node-${instance}`;
  for (const [container, origin] of [
    [node, nodeURL],
    [`deos-formal-web-${instance}`, baseURL],
  ]) {
    expect(
      docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container),
    ).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${new URL(origin).port}`);
  }

  const checkWorkers = async () => {
    const workers = docker(
      'exec',
      node,
      'sh',
      '-ec',
      'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; echo "$pid"; done',
    ).split(/\s+/);
    expect(new Set(workers).size).toBe(2);
  };
  type FixtureCounts = {
    scheduledInvocations: number;
    retryProviderCalls: number;
    retryFailures: number;
  };
  const fixtureCounts = async () =>
    JSON.parse(
      docker('exec', node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'),
    ) as FixtureCounts;

  await checkWorkers();
  const countsBefore = await fixtureCounts();

  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const org = `/v1/orgs/${owner.user.orgId}`;
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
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
  // Exact generic copies committed by queue/store.go's terminal brief notices.
  const successNotice = {
    kind: 'task.succeeded',
    title: '政策简报已生成',
    body: '定时政策简报已完成，可在应用内查看。',
  } as const;
  const failureNotice = {
    kind: 'task.failed',
    title: '政策简报生成失败',
    body: '定时政策简报未能完成，请稍后重试或手动生成。',
  } as const;
  const briefNotices = (items: ApiUserNotification[], previousIds: ReadonlySet<string>) =>
    items.filter(
      (entry) =>
        !previousIds.has(entry.id) &&
        ((entry.kind === successNotice.kind &&
          entry.title === successNotice.title &&
          entry.body === successNotice.body) ||
          (entry.kind === failureNotice.kind &&
            entry.title === failureNotice.title &&
            entry.body === failureNotice.body)),
    );

  expect(await getWorkspace(), 'the interactive workspace is initially stopped').toMatchObject(
    stopped,
  );
  const previousRuns = await getRuns();
  const chargesBefore = await getCharges();
  const chargeIdsBefore = new Set(chargesBefore.map(({ id }) => id));
  const noticeIdsBefore = new Set((await getNotifications()).map(({ id }) => id));
  const balanceBefore = (await getWallet()).balanceMicros;
  const input = {
    enabled: true,
    time: '00:00',
    timezone: 'UTC',
    spec: { topic },
  };

  try {
    let scheduledAt = 0;
    let contextClosed = false;
    const context = await browser.newContext({ baseURL });
    context.on('close', () => {
      contextClosed = true;
    });
    try {
      const page = await context.newPage();
      await signInWebOS(page);
      const app = await installOrReuseFromMarket(page, '政策、情报员工');
      await app.getByLabel('关注主题').fill(topic);
      await app.getByLabel('时区').fill(input.timezone);
      await app.getByRole('checkbox', { name: '启用每日计划' }).check();
      scheduledAt = Math.ceil((Date.now() + 20_000) / 60_000) * 60_000;
      input.time = new Date(scheduledAt).toISOString().slice(11, 16);
      await app.getByLabel('每天时间').fill(input.time);
      const saving = page.waitForResponse(
        (response) => response.url().endsWith(planPath) && response.request().method() === 'PUT',
      );
      await app.getByRole('button', { name: '保存计划' }).click();
      const response = await saving;
      expect(response.status(), 'save a schedule through the installed app').toBe(200);
      const { plan } = (await response.json()) as { plan: ApiCloudAgentPlan };
      expect(Date.parse(plan.nextRunAt ?? '')).toBe(scheduledAt);
    } finally {
      await context.close();
    }
    expect(contextClosed, 'the interactive browser context is closed').toBe(true);
    expect(Date.now(), 'browser context is closed before the plan is due').toBeLessThan(
      scheduledAt,
    );
    await expect
      .poll(
        async () => {
          const current = await getWorkspace();
          return `${current.desiredState}:${current.observedState}`;
        },
        { timeout: 10_000 },
      )
      .toBe('stopped:stopped');

    let run: ApiCloudAgentRun | undefined;
    const newRuns = async () =>
      (await getRuns()).filter(({ id }) => !previousRuns.some((old) => old.id === id));
    await expect
      .poll(
        async () => {
          [run] = await newRuns();
          return run && ['failed', 'succeeded', 'canceled', 'needs_review'].includes(run.status);
        },
        { timeout: 120_000 },
      )
      .toBe(true);
    if (!run) throw new Error('Scheduled run was absent.');

    const countsAfter = await fixtureCounts();
    const providerCalls = countsAfter.retryProviderCalls - countsBefore.retryProviderCalls;
    const syntheticFailures = countsAfter.retryFailures - countsBefore.retryFailures;
    const successfulScheduledCalls =
      countsAfter.scheduledInvocations - countsBefore.scheduledInvocations;
    // The worker forwards the certified daily-brief opt-in once, so the
    // gateway makes exactly one extra call within the same worker attempt and
    // the same held reservation.
    const evidence =
      `run=${run.id} status=${run.status} attempts=${run.attempts} ` +
      `providerCalls=${providerCalls} syntheticFailures=${syntheticFailures} ` +
      `successfulScheduledCalls=${successfulScheduledCalls}` +
      (run.error ? ` error=${run.error}` : '');
    test.info().annotations.push({ type: 'scheduled-retry-evidence', description: evidence });
    console.log(`Scheduled retry evidence: ${evidence}`);

    expect(run, 'the scheduled run retries and succeeds').toMatchObject({
      trigger: 'schedule',
      status: 'succeeded',
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
      spec: { topic },
    });
    expect(
      run.attempts,
      'one real queue claim/attempt: the gateway retries inside the same held reservation',
    ).toBe(1);
    expect(
      providerCalls,
      '2 provider calls: one synthetic explicit 503 and one same-key success',
    ).toBe(2);
    expect(syntheticFailures, 'provider calls include exactly one synthetic explicit 503').toBe(1);
    expect(successfulScheduledCalls, 'exactly one provider call succeeds').toBe(1);
    expect(await newRuns(), 'the schedule materialized exactly one run').toHaveLength(1);

    const result = run.result as { path: string } | undefined;
    expect(result?.path).toBe(`agent-runs/${run.id}.md`);
    const artifactPath = `${workspacePath}/content?path=${encodeURIComponent(result?.path ?? '')}`;
    const readArtifact = async () => {
      const response = await owner.call(artifactPath);
      expect(response.status, 'read the durable article path').toBe(200);
      return Buffer.from(await response.arrayBuffer());
    };
    const saved = await readArtifact();
    const markdown = saved.toString('utf8');
    expect(markdown).toContain('# 巡星本地定时简报');
    expect(markdown).toContain('重试测试已完成');
    expect(markdown).toContain(`[巡星验收通讯](${original})`);
    expect(markdown).toContain(original);
    expect(await getWorkspace()).toMatchObject(stopped);

    const files = await read<ApiWorkspaceFiles>(
      await owner.call(`${workspacePath}/files?path=agent-runs`),
      'agent runs directory',
    );
    const articles = files.items.filter((item) => !item.isDir && item.name.startsWith(run.id));
    expect(articles, 'the retry produces exactly one durable article').toHaveLength(1);
    expect(articles[0].name).toBe(`${run.id}.md`);

    const newCharges = (await getCharges()).filter(({ id }) => !chargeIdsBefore.has(id));
    expect(newCharges, 'exactly one settled formal-brief charge').toHaveLength(1);
    expect(newCharges[0]).toMatchObject({
      model: 'formal-brief',
      capability: 'chat',
      entryType: 'charge',
      amountMicros: -120,
      usageUnits: { input_tokens_1k: 0.008, output_tokens_1k: 0.004 },
    });
    expect(await getWallet()).toMatchObject({
      balanceMicros: balanceBefore + newCharges[0].amountMicros,
      reservedMicros: 0,
    });

    const notices = briefNotices(await getNotifications(), noticeIdsBefore);
    const successes = notices.filter(({ kind }) => kind === successNotice.kind);
    const failures = notices.filter(({ kind }) => kind === failureNotice.kind);
    expect(successes, 'one durable notice for the committed scheduled brief').toHaveLength(1);
    expect(
      failures,
      'a retried transient failure is not reported as a terminal failure',
    ).toHaveLength(0);
    expect(successes[0]).toMatchObject({ ...successNotice, read: false });
    expect(successes[0].taskId ?? '').toBe('');
    expect(successes[0].artifactPath ?? '').toBe('');

    // Re-reading after every terminal write proves the retry left no duplicate.
    expect(await readArtifact()).toEqual(saved);
    expect((await getCharges()).filter(({ id }) => !chargeIdsBefore.has(id))).toEqual(newCharges);
    expect(
      briefNotices(await getNotifications(), noticeIdsBefore).filter(
        ({ kind }) => kind === successNotice.kind,
      ),
      'the retry does not add a duplicate notice',
    ).toHaveLength(1);
    expect(await newRuns(), 'the retry does not materialize a duplicate run').toHaveLength(1);
    expect(
      await getWorkspace(),
      'the workspace stays stopped after the scheduled run',
    ).toMatchObject(stopped);
  } finally {
    await owner.call(planPath, 'PUT', { ...input, enabled: false });
  }
});
