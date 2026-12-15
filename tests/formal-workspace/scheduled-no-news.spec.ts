import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentPlan,
  ApiCloudAgentRun,
  ApiUserNotification,
  ApiWorkspace,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { installOrReuseFromMarket, signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
const original = 'https://news.example.test/formal/scheduled-brief';
// Deliberately unrelated to the fixture article's title and description, so the
// feed is fully readable but no article matches.
const syntheticTopic = '量子航海观测日志';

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

test('a scheduled brief with readable sources and zero matches writes a no-news receipt', async ({
  browser,
  baseURL,
}) => {
  test.skip(!instance, 'Use the isolated formal scheduled brief launcher.');
  test.setTimeout(230_000);
  expect(instance).toMatch(/^qiyao-scheduled-[a-z0-9-]{1,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');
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

  async function checkWorkers() {
    const workers = docker(
      'exec',
      node,
      'sh',
      '-ec',
      'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; echo "$pid"; done',
    ).split(/\s+/);
    expect(new Set(workers).size).toBe(2);
  }
  const scheduledInvocationCount = () =>
    Number(
      JSON.parse(docker('exec', node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/counts'))
        .scheduledInvocations,
    );
  await checkWorkers();
  // The fixed RSS source still carries its normal article; only the synthetic
  // topic fails to match it.
  const feed = docker('exec', node, 'wget', '-qO-', 'http://deos-formal-fixture:8080/feed.xml');
  expect(feed).toContain('巡星验收通讯');
  expect(feed).toContain(original);
  const invocationsBefore = scheduledInvocationCount();

  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const org = `/v1/orgs/${owner.user.orgId}`;
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
  const workspacePath = `${org}/workspaces/${workspace.id}`;
  const planPath = `${workspacePath}/agent/plans/daily-brief`;
  const runsPath = `${workspacePath}/agent/runs`;
  const getRuns = async () =>
    (
      await read<{ items: ApiCloudAgentRun[] }>(
        await owner.call(`${runsPath}?skill=daily-brief`),
        'runs',
      )
    ).items;
  const getWorkspace = async () =>
    read<ApiWorkspace>(await owner.call(workspacePath), 'personal workspace');
  const getWallet = async () =>
    read<ApiBillingWallet>(await owner.call(`${org}/billing/wallet`), 'wallet');
  const settledCharges = async () => {
    const page = await read<{ items: ApiBillingLedgerEntry[] }>(
      await owner.call(`${org}/billing/ledger`),
      'ledger',
    );
    return page.items.filter(
      (entry) => entry.model === 'formal-brief' && entry.entryType === 'charge',
    );
  };
  const notificationsPath = `${org}/notifications`;
  const getNotifications = async () =>
    (
      await read<{ items: ApiUserNotification[] }>(
        await owner.call(`${notificationsPath}?limit=30`),
        'notifications',
      )
    ).items;
  // Exact generic copy committed by queue/store.go's briefSucceededNotice.
  const briefNotice = {
    kind: 'task.succeeded',
    title: '政策简报已生成',
    body: '定时政策简报已完成，可在应用内查看。',
  } as const;
  const newBriefNotices = async (previousIds: ReadonlySet<string>) =>
    (await getNotifications()).filter(
      (entry) =>
        !previousIds.has(entry.id) &&
        entry.kind === briefNotice.kind &&
        entry.title === briefNotice.title &&
        entry.body === briefNotice.body,
    );

  const stopped = { desiredState: 'stopped', observedState: 'stopped' };
  expect(await getWorkspace()).toMatchObject(stopped);
  const previousRuns = await getRuns();
  const chargesBefore = (await settledCharges()).length;
  const noticeIdsBefore = new Set((await getNotifications()).map(({ id }) => id));
  const balanceBefore = (await getWallet()).balanceMicros;
  const input = {
    enabled: true,
    time: '08:00',
    timezone: 'UTC',
    spec: { topic: syntheticTopic },
  };
  try {
    const context = await browser.newContext({ baseURL });
    let scheduledAt = 0;
    try {
      const page = await context.newPage();
      await signInWebOS(page);
      const app = await installOrReuseFromMarket(page, '政策、情报员工');
      await app.getByRole('radio', { name: '每天' }).check();
      await app.getByLabel('关注主题').fill(input.spec.topic);
      await app.getByLabel('时区').fill(input.timezone);
      await app.getByRole('checkbox', { name: '启用每日计划' }).check();
      scheduledAt = Math.ceil((Date.now() + 12_000) / 60_000) * 60_000;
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
      expect(plan.spec.topic).toBe(syntheticTopic);
    } finally {
      await context.close();
    }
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
          return run && ['failed', 'succeeded', 'canceled'].includes(run.status);
        },
        { timeout: 100_000 },
      )
      .toBe(true);
    expect(run, 'the zero-match scheduled attempt completes once').toMatchObject({
      trigger: 'schedule',
      status: 'succeeded',
      attempts: 1,
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
    });
    if (!run) throw new Error('Scheduled run was absent.');
    expect(run.spec).toMatchObject({ topic: syntheticTopic });
    const result = run.result as { path: string } | undefined;
    expect(result?.path).toBe(`agent-runs/${run.id}.md`);
    const artifactPath = `${workspacePath}/content?path=${encodeURIComponent(result?.path ?? '')}`;
    const artifact = async () => {
      const response = await owner.call(artifactPath);
      expect(response.status, 'read the stopped workspace artifact').toBe(200);
      return Buffer.from(await response.arrayBuffer());
    };
    const saved = await artifact();
    const markdown = saved.toString('utf8');
    const topicPattern = syntheticTopic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expect(markdown, 'exact deterministic no-news receipt').toMatch(
      new RegExp(
        `^# 每日简报 · ${topicPattern}\\n\\n生成日期：\\d{4}-\\d{2}-\\d{2}（UTC）\\n\\n` +
          '已检查新闻源，未发现与当前主题匹配的新闻。\\n\\n' +
          '## Sources\\n\\n- sources\\.read \\(sha256:[0-9a-f]{64}\\)\\n$',
      ),
    );
    expect(markdown).not.toContain('巡星验收通讯');
    expect(markdown).not.toContain(original);
    expect(markdown).not.toContain('巡星本地定时简报');
    expect(await artifact(), 'the receipt is durable while the workspace is stopped').toEqual(
      saved,
    );
    expect(await getWorkspace()).toMatchObject(stopped);
    expect(await newRuns()).toHaveLength(1);
    expect(scheduledInvocationCount() - invocationsBefore, 'no provider call').toBe(0);
    const charges = await settledCharges();
    expect(charges, 'no charge for a deterministic receipt').toHaveLength(chargesBefore);
    expect(await getWallet()).toMatchObject({
      balanceMicros: balanceBefore,
      reservedMicros: 0,
    });

    const notices = await newBriefNotices(noticeIdsBefore);
    expect(notices, 'one durable notice for the committed scheduled brief').toHaveLength(1);
    expect(notices[0]).toMatchObject({ ...briefNotice, read: false });
    expect(notices[0].taskId ?? '').toBe('');
    expect(notices[0].artifactPath ?? '').toBe('');

    const readContext = await browser.newContext({ baseURL });
    try {
      const page = await readContext.newPage();
      await signInWebOS(page);
      await page.getByRole('button', { name: '通知', exact: true }).click();
      const inbox = page.getByRole('region', { name: '通知中心' });
      // The copy is intentionally generic, so the durable per-run notice was
      // already identified by its new id above; the inbox only has to render it.
      const notice = inbox.getByRole('article').filter({ hasText: briefNotice.title }).first();
      await expect(notice, 'the real taskbar inbox shows the no-news notice').toBeVisible();
      await expect(notice.locator('strong')).toHaveText(briefNotice.title);
      await expect(notice.locator('p')).toHaveText(briefNotice.body);
      for (const secret of [syntheticTopic, run.id, workspace.id]) {
        await expect(notice, 'inbox copy must not leak run details').not.toContainText(secret);
      }
      await page.keyboard.press('Escape');
      await expect(inbox).toHaveCount(0);
      const app = await installOrReuseFromMarket(page, '政策、情报员工');
      await expect(app.getByRole('region', { name: '最近运行结果' })).toContainText(syntheticTopic);
      await app.getByRole('button', { name: '查看最近简报', exact: true }).click();
      const reader = app.getByRole('region', { name: '简报正文' });
      await expect(
        reader.getByRole('heading', { name: `每日简报 · ${syntheticTopic}` }),
      ).toBeVisible();
      await expect(
        reader.getByText('已检查新闻源，未发现与当前主题匹配的新闻。').first(),
      ).toBeVisible();
      await expect(reader.getByText('巡星验收通讯')).toHaveCount(0);
      await expect(reader.getByText(original)).toHaveCount(0);
    } finally {
      await readContext.close();
    }
    console.log(
      `Scheduled run ${run.id}: readable RSS with zero matching articles produced a deterministic receipt without a provider call or charge.`,
    );
  } finally {
    await owner.call(planPath, 'PUT', { ...input, enabled: false });
  }
});
