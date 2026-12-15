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
  ApiWorkspaceRuntimePolicyView,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { installOrReuseFromMarket, signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
// The fixed RSS item served by the formal scheduled fixture. The workspace
// network policy is disabled, so the worker must never reach this source.
const fixtureSource = {
  name: '巡星验收通讯',
  url: 'http://deos-formal-fixture:8080/feed.xml',
};
const topic = '巡星验收通讯';
const providerArticle = 'https://news.example.test/formal/scheduled-brief';
// Exact fixed reason from cloud-agent-worker's current reasonNetworkBlocked.
const networkReason = '工作区网络策略阻止访问来源';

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

test('a scheduled brief without workspace network access fails safely within the retry budget', async ({
  browser,
  baseURL,
}) => {
  test.skip(!instance, 'Use the isolated formal scheduled failure-reason launcher.');
  test.setTimeout(230_000);
  expect(instance).toMatch(/^qiyao-scheduled-[a-z0-9-]{1,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');

  const docker = localDocker();
  const node = `deos-formal-node-${instance}`;
  const web = `deos-formal-web-${instance}`;
  const fixture = `deos-formal-fixture-${instance}`;
  const network = `deos-formal-net-${instance}`;
  const label = '{{index .Config.Labels "deos.formal.instance"}}';

  // Guard the exact local fixture: loopback-only HTTP, instance-owned
  // containers, the fixed RSS source, and real scheduled workers.
  for (const [container, origin] of [
    [node, nodeURL],
    [web, baseURL],
  ] as const) {
    const url = new URL(origin);
    expect(url.protocol, 'the formal stack must be plain loopback HTTP').toBe('http:');
    expect(url.hostname, 'the formal stack must bind only to loopback').toBe('127.0.0.1');
    expect(docker('inspect', '--format', label, container)).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${url.port}`);
  }
  expect(docker('inspect', '--format', label, fixture)).toBe(instance);
  expect(
    docker('network', 'inspect', '--format', '{{index .Labels "deos.formal.instance"}}', network),
  ).toBe(instance);
  expect(
    docker(
      'inspect',
      '--format',
      `{{ (index .NetworkSettings.Networks "${network}").IPAddress }}`,
      fixture,
    ),
  ).toMatch(/^10\.\d+\.\d+\.\d+$/);
  const nodeEnv = JSON.parse(
    docker('inspect', '--format', '{{json .Config.Env}}', node),
  ) as string[];
  const publicNodeEnv = nodeEnv.filter(
    (entry) =>
      entry.startsWith('DEOS_CLOUD_AGENT_SOURCES=') ||
      entry.startsWith('DEOS_FORMAL_SCHEDULED_WORKERS='),
  );
  expect(publicNodeEnv, 'the worker uses the fixed formal RSS fixture').toContain(
    `DEOS_CLOUD_AGENT_SOURCES=${JSON.stringify([fixtureSource])}`,
  );
  expect(publicNodeEnv, 'the formal scheduled worker profile is active').toContain(
    'DEOS_FORMAL_SCHEDULED_WORKERS=2',
  );

  const workers = docker(
    'exec',
    node,
    'sh',
    '-ec',
    'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; echo "$pid"; done',
  ).split(/\s+/);
  expect(new Set(workers).size, 'both real cloud-agent workers are running').toBe(2);

  type FixtureCounts = {
    scheduledInvocations: number;
    retryProviderCalls: number;
    retryFailures: number;
  };
  const fixtureCounts = async () =>
    JSON.parse(
      docker('exec', node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'),
    ) as FixtureCounts;
  const countsBefore = await fixtureCounts();

  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const org = `/v1/orgs/${owner.user.orgId}`;
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
  const workspacePath = `${org}/workspaces/${workspace.id}`;
  const policyPath = `${workspacePath}/runtime-policy`;
  const planPath = `${workspacePath}/agent/plans/daily-brief`;
  const runsPath = `${workspacePath}/agent/runs`;
  const stopped = { desiredState: 'stopped', observedState: 'stopped' };

  const getWorkspace = async () =>
    read<ApiWorkspace>(await owner.call(workspacePath), 'personal workspace');
  const getPolicy = async () =>
    read<ApiWorkspaceRuntimePolicyView>(await owner.call(policyPath), 'runtime policy');
  const getRuns = async () =>
    (
      await read<{ items: ApiCloudAgentRun[] }>(
        await owner.call(`${runsPath}?skill=daily-brief`),
        'runs',
      )
    ).items;
  const getLedger = async () =>
    (
      await read<{ items: ApiBillingLedgerEntry[] }>(
        await owner.call(`${org}/billing/ledger`),
        'ledger',
      )
    ).items;
  const getWallet = async () =>
    read<ApiBillingWallet>(await owner.call(`${org}/billing/wallet`), 'wallet');
  const notificationsPath = `${org}/notifications`;
  const getNotifications = async () =>
    (
      await read<{ items: ApiUserNotification[] }>(
        await owner.call(`${notificationsPath}?limit=30`),
        'notifications',
      )
    ).items;
  // Exact generic copy committed by queue/store.go's terminal brief notice.
  const failureNotice = {
    kind: 'task.failed',
    title: '政策简报生成失败',
    body: '定时政策简报未能完成，请稍后重试或手动生成。',
  } as const;

  expect(await getWorkspace(), 'the interactive workspace is initially stopped').toMatchObject(
    stopped,
  );

  // The owner of a personal workspace is the validated role for this endpoint.
  const policy = await getPolicy();
  expect(policy.canManage, 'the owner may manage this personal workspace').toBe(true);
  const input = {
    enabled: true,
    time: '00:00',
    timezone: 'UTC',
    spec: { topic },
  };

  try {
    const policyResponse = await owner.call(policyPath, 'PUT', {
      idleTimeoutSeconds: policy.idleTimeoutSeconds,
      networkMode: 'disabled',
      revision: policy.revision,
    });
    expect([200, 202], 'disable workspace runtime network access').toContain(policyResponse.status);
    const savedPolicy = (await policyResponse.json()) as ApiWorkspaceRuntimePolicyView;
    expect(savedPolicy.networkMode).toBe('disabled');
    await expect
      .poll(
        async () => {
          const current = await getPolicy();
          return `${current.networkMode}:${current.networkStatus}`;
        },
        { timeout: 20_000 },
      )
      .toBe('disabled:applied');
    expect(await getPolicy()).toMatchObject({ networkMode: 'disabled', canManage: true });
    await expect
      .poll(
        async () => {
          const current = await getWorkspace();
          return `${current.desiredState}:${current.observedState}`;
        },
        { timeout: 20_000 },
      )
      .toBe('stopped:stopped');

    const previousRuns = await getRuns();
    const ledgerIdsBefore = new Set((await getLedger()).map(({ id }) => id));
    const noticeIdsBefore = new Set((await getNotifications()).map(({ id }) => id));
    const balanceBefore = (await getWallet()).balanceMicros;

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
    const providerCalls = countsAfter.scheduledInvocations - countsBefore.scheduledInvocations;
    const retryProviderCalls = countsAfter.retryProviderCalls - countsBefore.retryProviderCalls;
    const ledgerAfter = await getLedger();
    const runLedgerEntries = ledgerAfter.filter((entry) => entry.runId === run?.id);
    const newCharges = ledgerAfter.filter(
      (entry) =>
        !ledgerIdsBefore.has(entry.id) &&
        entry.entryType === 'charge' &&
        entry.model === 'formal-brief',
    );
    const evidence =
      `run=${run.id} status=${run.status} attempts=${run.attempts} error=${run.error ?? ''} ` +
      `providerCalls=${providerCalls} retryProviderCalls=${retryProviderCalls} ` +
      `ledgerEntries=${runLedgerEntries.length} charges=${newCharges.length}`;
    test
      .info()
      .annotations.push({ type: 'scheduled-failure-reason-evidence', description: evidence });
    console.log(`Scheduled failure-reason evidence: ${evidence}`);

    expect(run, 'the scheduled run reaches a terminal failure').toMatchObject({
      trigger: 'schedule',
      status: 'failed',
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
      spec: { topic },
    });
    expect(run.attempts, 'the existing three-attempt budget is exhausted').toBe(3);
    expect(run.error, 'the durable record carries only the fixed reason').toBe(networkReason);
    expect(run.result, 'a failed run publishes no artifact reference').toBeUndefined();
    expect(providerCalls, 'the disabled workspace network blocks the provider call').toBe(0);
    expect(retryProviderCalls, 'the retry fixture records no provider call').toBe(0);
    expect(runLedgerEntries, 'a blocked source read creates no reservation or charge').toHaveLength(
      0,
    );
    expect(newCharges, 'a blocked source read creates no formal-brief charge').toHaveLength(0);
    expect(await getWallet()).toMatchObject({
      balanceMicros: balanceBefore,
      reservedMicros: 0,
    });
    expect(await getPolicy()).toMatchObject({ networkMode: 'disabled' });

    const artifactPath = `agent-runs/${run.id}.md`;
    const contentResponse = await owner.call(
      `${workspacePath}/content?path=${encodeURIComponent(artifactPath)}`,
    );
    expect(contentResponse.status, 'the deterministic artifact path does not exist').toBe(404);
    const files = await read<ApiWorkspaceFiles>(
      await owner.call(`${workspacePath}/files`),
      'workspace files',
    );
    expect(
      files.items.filter((item) => item.path.includes(run?.id ?? '')),
      'the failure leaves no run artifact behind',
    ).toHaveLength(0);
    expect(await newRuns(), 'the schedule materialized exactly one run').toHaveLength(1);
    expect(await getWorkspace(), 'the workspace stays stopped').toMatchObject(stopped);

    const notices = (await getNotifications()).filter(
      (entry) =>
        !noticeIdsBefore.has(entry.id) &&
        entry.kind === failureNotice.kind &&
        entry.title === failureNotice.title &&
        entry.body === failureNotice.body,
    );
    expect(notices, 'exactly one generic terminal failure notice').toHaveLength(1);
    expect(notices[0]).toMatchObject({ ...failureNotice, read: false });
    expect(notices[0].taskId ?? '').toBe('');
    expect(notices[0].artifactPath ?? '').toBe('');
    for (const secret of [
      run.id,
      workspace.id,
      topic,
      fixtureSource.url,
      providerArticle,
      'formal-brief',
      'local-formal-fixture-only',
    ]) {
      expect(notices[0].body, `the inbox body must not leak ${secret}`).not.toContain(secret);
    }

    // Reopen the installed app and confirm only the safe Chinese cause and a
    // recovery action are visible; raw URLs, provider names, and tokens stay out.
    const readContext = await browser.newContext({ baseURL });
    try {
      const page = await readContext.newPage();
      await signInWebOS(page);
      const app = await installOrReuseFromMarket(page, '政策、情报员工');
      const receipt = app.getByRole('region', { name: '最近运行结果' });
      await expect(receipt, 'the reopened app shows the failed scheduled run').toHaveAttribute(
        'data-status',
        'failed',
      );
      await expect(receipt, 'the app shows the fixed Chinese failure cause').toContainText(
        networkReason,
      );
      await expect(
        receipt.getByRole('button', { name: '按当前计划重新生成' }),
        'the app offers a recovery action',
      ).toBeVisible();
      const visible = await receipt.innerText();
      for (const secret of [
        run.id,
        workspace.id,
        fixtureSource.url,
        providerArticle,
        'formal-brief',
        'formal-fixture',
        'local-formal-fixture-only',
        'workspace network policy',
        'network_blocked',
        'model_unavailable',
        'Bearer',
        'eyJ',
      ]) {
        expect(visible, `the failure UI must not expose ${secret}`).not.toContain(secret);
      }
      expect(visible, 'the failure UI must not expose a URL').not.toMatch(/https?:\/\//);
    } finally {
      await readContext.close();
    }
  } finally {
    await owner.call(planPath, 'PUT', { ...input, enabled: false });
    const currentPolicy = await getPolicy();
    const restored = await owner.call(policyPath, 'PUT', {
      idleTimeoutSeconds: policy.idleTimeoutSeconds,
      networkMode: policy.networkMode,
      revision: currentPolicy.revision,
    });
    expect([200, 202], 'restore the original workspace runtime policy').toContain(restored.status);
  }
});
