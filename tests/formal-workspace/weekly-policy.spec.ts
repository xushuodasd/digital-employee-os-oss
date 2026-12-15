import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import type {
  ApiCloudAgentPlan,
  ApiCloudAgentPlanInput,
  ApiWorkspace,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { installOrReuseFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
const DAY_MS = 86_400_000;
const SELECTED_WEEKDAYS = [1, 4];
const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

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

function isoWeekday(date: Date) {
  const day = date.getUTCDay();
  return day === 0 ? 7 : day;
}

function clockAfter(minutes: number) {
  const date = new Date(Date.now() + minutes * 60_000);
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const mins = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hours}:${mins}`;
}

// The formal fixture runs the clock in UTC, so a weekday occurrence is the
// strictly-next UTC instant with the chosen clock on one of the chosen days.
function nextUtcOccurrence(time: string, weekdays: readonly number[], after: number) {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const day = new Date(after);
  const anchor = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute);
  for (let offset = 0; offset < 8; offset += 1) {
    const candidate = anchor + offset * DAY_MS;
    const matchesWeekday =
      weekdays.length === 0 || weekdays.includes(isoWeekday(new Date(candidate)));
    if (candidate > after && matchesWeekday) return candidate;
  }
  throw new Error(`No UTC occurrence for ${time} on ${weekdays.join(',') || 'daily'}`);
}

// The control plane recomputes nextRunAt between the request start and its
// response. Both brackets name the same instant unless the request crosses the
// chosen minute, so accept either while still asserting the intended schedule.
function expectedNextRunAt(
  time: string,
  weekdays: readonly number[],
  started: number,
  finished: number,
) {
  return Array.from(
    new Set([
      nextUtcOccurrence(time, weekdays, started),
      nextUtcOccurrence(time, weekdays, finished),
    ]),
  );
}

test('weekly policy plan keeps ISO weekdays through an old-style edit and resets to daily', async ({
  page,
  baseURL,
}) => {
  test.skip(!instance, 'Use the isolated formal scheduled brief launcher.');
  test.setTimeout(120_000);
  expect(instance).toMatch(/^qiyao-scheduled-[a-z0-9-]{1,20}$/);
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL;
  if (!nodeURL) throw new Error('Missing formal node URL.');

  const docker = localDocker();
  const node = `deos-formal-node-${instance}`;
  const endpoints: Array<[string, string]> = [
    [node, nodeURL],
    [`deos-formal-web-${instance}`, baseURL],
  ];
  for (const [container, origin] of endpoints) {
    const url = new URL(origin);
    expect(url.protocol, 'the formal stack must be plain loopback HTTP').toBe('http:');
    expect(url.hostname, 'the formal stack must bind only to loopback').toBe('127.0.0.1');
    expect(
      docker('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container),
    ).toBe(instance);
    expect(docker('port', container)).toContain(`127.0.0.1:${url.port}`);
  }

  const owner = await signIn(baseURL, 'demo@deos.local', 'demo1234');
  const org = `/v1/orgs/${owner.user.orgId}`;
  const prepared = await owner.call(`${org}/workspaces`, 'POST', { kind: 'personal' });
  expect([200, 201]).toContain(prepared.status);
  const workspace = (await prepared.json()) as ApiWorkspace;
  const planPath = `${org}/workspaces/${workspace.id}/agent/plans/daily-brief`;

  const topic = `每周验收-${Date.now()}`;
  const weeklyTime = clockAfter(120);
  const legacyTime = clockAfter(300);
  const dailyTime = clockAfter(480);
  const dailyLegacyTime = clockAfter(660);
  expect(new Set([weeklyTime, legacyTime, dailyTime, dailyLegacyTime]).size).toBe(4);

  let cleanup: ApiCloudAgentPlanInput = {
    enabled: false,
    time: weeklyTime,
    timezone: 'UTC',
    weekdays: [],
    spec: { topic },
  };
  const remember = (plan: ApiCloudAgentPlan) => {
    cleanup = {
      enabled: false,
      time: plan.time,
      timezone: plan.timezone,
      weekdays: [],
      spec: plan.spec,
    };
  };

  let planPutRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith(planPath)) planPutRequests += 1;
  });

  try {
    await signInWebOS(page);
    const app = await installOrReuseFromMarket(page, '政策、情报员工');
    await app.getByLabel('关注主题').fill(topic);
    await app.getByRole('radio', { name: '每周' }).check();

    // Start from an empty weekday selection so the required-day rule is
    // exercised regardless of what a previous fixture left behind.
    for (const label of WEEKDAY_LABELS) {
      const checkbox = app.getByRole('checkbox', { name: label });
      if (await checkbox.isChecked()) await checkbox.uncheck();
    }
    await app.getByLabel('运行时间').fill(weeklyTime);
    await app.getByLabel('时区').fill('UTC');
    await app.getByRole('checkbox', { name: '启用每周计划' }).check();

    await app.getByRole('button', { name: '保存计划' }).click();
    await expect(app.getByRole('alert')).toContainText('至少需要选择一天');
    expect(planPutRequests, 'a weekly plan without days never reaches the server').toBe(0);

    // Select Thursday before Monday. The app must still submit ISO order.
    await app.getByRole('checkbox', { name: '周四' }).check();
    await app.getByRole('checkbox', { name: '周一' }).check();
    const saveStarted = Date.now();
    const saving = page.waitForResponse(
      (response) => response.url().endsWith(planPath) && response.request().method() === 'PUT',
    );
    await app.getByRole('button', { name: '保存计划' }).click();
    const saved = await saving;
    const saveFinished = Date.now();
    expect(saved.status(), 'save a weekly schedule through the installed app').toBe(200);
    expect(planPutRequests, 'the valid weekly draft produced one plan write').toBe(1);
    expect((saved.request().postDataJSON() as ApiCloudAgentPlanInput).weekdays).toEqual(
      SELECTED_WEEKDAYS,
    );
    const { plan } = (await saved.json()) as { plan: ApiCloudAgentPlan };
    remember(plan);
    expect(plan).toMatchObject({
      enabled: true,
      time: weeklyTime,
      timezone: 'UTC',
      weekdays: SELECTED_WEEKDAYS,
    });
    const weeklyNext = Date.parse(plan.nextRunAt ?? '');
    expect(Number.isFinite(weeklyNext), 'the saved weekly plan has a next run').toBe(true);
    expect(weeklyNext, 'the next run is strictly after now').toBeGreaterThan(Date.now());
    expect(SELECTED_WEEKDAYS, 'the next run is on a selected UTC weekday').toContain(
      isoWeekday(new Date(weeklyNext)),
    );
    expect(
      new Date(weeklyNext).toISOString().slice(11, 16),
      'the next run keeps the chosen UTC clock',
    ).toBe(weeklyTime);
    expect(
      expectedNextRunAt(weeklyTime, SELECTED_WEEKDAYS, saveStarted, saveFinished),
      'the server recalculated the intended weekly occurrence',
    ).toContain(weeklyNext);

    // An old client does not know about weekdays. Updating only the clock must
    // retain the stored mask and recompute the next run from that mask.
    const legacyBody = {
      enabled: true,
      time: legacyTime,
      timezone: 'UTC',
      spec: plan.spec,
    };
    expect(Object.prototype.hasOwnProperty.call(legacyBody, 'weekdays')).toBe(false);
    const legacyStarted = Date.now();
    const legacyResponse = await owner.call(planPath, 'PUT', legacyBody);
    const legacyFinished = Date.now();
    expect(legacyResponse.status, 'old-style plan update').toBe(200);
    const { plan: legacyPlan } = (await legacyResponse.json()) as { plan: ApiCloudAgentPlan };
    remember(legacyPlan);
    expect(legacyPlan.weekdays, 'an omitted weekdays field keeps the weekly mask').toEqual(
      SELECTED_WEEKDAYS,
    );
    expect(legacyPlan.time).toBe(legacyTime);
    const legacyNext = Date.parse(legacyPlan.nextRunAt ?? '');
    expect(Number.isFinite(legacyNext)).toBe(true);
    expect(legacyNext, 'the legacy edit still schedules the future').toBeGreaterThan(Date.now());
    expect(legacyNext).not.toBe(weeklyNext);
    expect(SELECTED_WEEKDAYS).toContain(isoWeekday(new Date(legacyNext)));
    expect(new Date(legacyNext).toISOString().slice(11, 16)).toBe(legacyTime);
    expect(
      expectedNextRunAt(legacyTime, SELECTED_WEEKDAYS, legacyStarted, legacyFinished),
      'the legacy edit recalculated from the retained weekly mask',
    ).toContain(legacyNext);

    await page.reload();
    await openFromLaunchpad(page, /^政策、情报员工 /);
    const reloaded = page.getByRole('dialog', { name: '政策、情报员工' });
    await expect(reloaded.getByLabel('关注主题')).toHaveValue(topic);
    await expect(reloaded.getByRole('radio', { name: '每周' })).toBeChecked();
    await expect(reloaded.getByRole('checkbox', { name: '周一' })).toBeChecked();
    await expect(reloaded.getByRole('checkbox', { name: '周二' })).not.toBeChecked();
    await expect(reloaded.getByRole('checkbox', { name: '周四' })).toBeChecked();
    await expect(reloaded.getByLabel('运行时间')).toHaveValue(legacyTime);
    await expect(reloaded.getByLabel('时区')).toHaveValue('UTC');

    // Switching to daily is an explicit reset: the browser must send an empty
    // array and the server must persist a daily schedule.
    await reloaded.getByRole('radio', { name: '每天' }).check();
    await expect(reloaded.getByRole('checkbox', { name: '周一' })).toHaveCount(0);
    await reloaded.getByLabel('每天时间').fill(dailyTime);
    await reloaded.getByRole('checkbox', { name: '启用每日计划' }).check();
    const dailyStarted = Date.now();
    const dailySaving = page.waitForResponse(
      (response) => response.url().endsWith(planPath) && response.request().method() === 'PUT',
    );
    await reloaded.getByRole('button', { name: '保存计划' }).click();
    const dailySaved = await dailySaving;
    const dailyFinished = Date.now();
    expect(dailySaved.status(), 'reset the plan to daily from the app').toBe(200);
    expect((dailySaved.request().postDataJSON() as ApiCloudAgentPlanInput).weekdays).toEqual([]);
    const { plan: dailyPlan } = (await dailySaved.json()) as { plan: ApiCloudAgentPlan };
    remember(dailyPlan);
    expect(dailyPlan.weekdays ?? [], 'daily plans omit the legacy weekdays field').toEqual([]);
    expect(dailyPlan.enabled).toBe(true);
    const dailyNext = Date.parse(dailyPlan.nextRunAt ?? '');
    expect(Number.isFinite(dailyNext)).toBe(true);
    expect(dailyNext).toBeGreaterThan(Date.now());
    expect(dailyNext, 'a daily plan runs within the next UTC day').toBeLessThanOrEqual(
      dailyFinished + DAY_MS,
    );
    expect(new Date(dailyNext).toISOString().slice(11, 16)).toBe(dailyTime);
    expect(
      expectedNextRunAt(dailyTime, [], dailyStarted, dailyFinished),
      'the explicit empty mask reset the schedule to every day',
    ).toContain(dailyNext);

    // A legacy client omitting weekdays against that daily row must stay daily.
    const dailyLegacyBody = {
      enabled: true,
      time: dailyLegacyTime,
      timezone: 'UTC',
      spec: dailyPlan.spec,
    };
    expect(Object.prototype.hasOwnProperty.call(dailyLegacyBody, 'weekdays')).toBe(false);
    const dailyLegacyStarted = Date.now();
    const dailyLegacyResponse = await owner.call(planPath, 'PUT', dailyLegacyBody);
    const dailyLegacyFinished = Date.now();
    expect(dailyLegacyResponse.status, 'old-style update of a daily plan').toBe(200);
    const { plan: dailyLegacyPlan } = (await dailyLegacyResponse.json()) as {
      plan: ApiCloudAgentPlan;
    };
    remember(dailyLegacyPlan);
    expect(dailyLegacyPlan.weekdays ?? [], 'omitted weekdays keep the legacy daily row').toEqual(
      [],
    );
    const dailyLegacyNext = Date.parse(dailyLegacyPlan.nextRunAt ?? '');
    expect(Number.isFinite(dailyLegacyNext)).toBe(true);
    expect(dailyLegacyNext).toBeGreaterThan(Date.now());
    expect(new Date(dailyLegacyNext).toISOString().slice(11, 16)).toBe(dailyLegacyTime);
    expect(
      expectedNextRunAt(dailyLegacyTime, [], dailyLegacyStarted, dailyLegacyFinished),
      'the server still reads the empty/omitted mask as daily',
    ).toContain(dailyLegacyNext);

    await page.reload();
    await openFromLaunchpad(page, /^政策、情报员工 /);
    const dailyReloaded = page.getByRole('dialog', { name: '政策、情报员工' });
    await expect(dailyReloaded.getByRole('radio', { name: '每天' })).toBeChecked();
    await expect(dailyReloaded.getByRole('radio', { name: '每周' })).not.toBeChecked();
    await expect(dailyReloaded.getByLabel('每天时间')).toHaveValue(dailyLegacyTime);
    await expect(dailyReloaded.getByRole('checkbox', { name: '周一' })).toHaveCount(0);
  } finally {
    const disabled = await owner.call(planPath, 'PUT', cleanup);
    expect(disabled.status, 'disable the plan so other fixtures start clean').toBe(200);
  }
});
