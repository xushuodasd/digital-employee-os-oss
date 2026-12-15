import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type {
  ApiBillingLedgerEntry,
  ApiBillingWallet,
  ApiCloudAgentPlan,
  ApiCloudAgentRun,
  ApiCollaborationArtifact,
  ApiCollaborationRoom,
  ApiUserNotification,
  ApiWorkspace,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

const instance = process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;
const original = 'https://news.example.test/formal/scheduled-brief';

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

test('scheduled briefing survives a closed WebOS and can be shared with room members', async ({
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
  const invocationsBefore = scheduledInvocationCount();

  const [owner, peer, outsider] = await Promise.all([
    signIn(baseURL, 'demo@deos.local', 'demo1234'),
    signIn(baseURL, 'viewer@deos.local', 'viewer1234'),
    signIn(baseURL, 'other@deos.local', 'other1234'),
  ]);
  expect(peer.user.orgId).toBe(owner.user.orgId);
  expect(outsider.user.orgId).not.toBe(owner.user.orgId);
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
    spec: { topic: '巡星验收通讯' },
  };
  try {
    const context = await browser.newContext({ baseURL });
    let scheduledAt = 0;
    try {
      const page = await context.newPage();
      await signInWebOS(page);
      const app = await installFromMarket(page, '政策、情报员工');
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
    expect(
      run,
      'a scheduled attempt succeeds while WebOS and the workspace are stopped',
    ).toMatchObject({
      trigger: 'schedule',
      status: 'succeeded',
      attempts: 1,
      orgId: owner.user.orgId,
      ownerId: owner.user.id,
    });
    if (!run) throw new Error('Scheduled run was absent.');
    const result = run.result as { path: string } | undefined;
    expect(result?.path).toBe(`agent-runs/${run.id}.md`);
    const artifactPath = `${workspacePath}/content?path=${encodeURIComponent(result?.path ?? '')}`;
    const artifact = async () => {
      const response = await owner.call(artifactPath);
      expect(response.status, 'read the stopped workspace artifact').toBe(200);
      return Buffer.from(await response.arrayBuffer());
    };
    const saved = await artifact();
    expect(saved.toString('utf8')).toContain('# 巡星本地定时简报');
    expect(saved.toString('utf8')).toContain(`[巡星验收通讯](${original})`);
    expect(await getWorkspace()).toMatchObject(stopped);
    expect(await newRuns()).toHaveLength(1);
    expect(scheduledInvocationCount() - invocationsBefore).toBe(1);
    const charges = await settledCharges();
    expect(charges).toHaveLength(chargesBefore + 1);
    const digest = (fields: string[]) =>
      createHash('sha256').update(fields.join('\0')).digest('hex');
    const key = `dialog-${digest([owner.user.orgId, owner.user.id, run.id, '1'])}`;
    const requestId = digest([owner.user.orgId, owner.user.id, key]).slice(0, 32);
    expect(charges[0]).toMatchObject({
      requestId,
      amountMicros: -120,
      capability: 'chat',
      usageUnits: { input_tokens_1k: 0.008, output_tokens_1k: 0.004 },
    });
    expect(await getWallet()).toMatchObject({
      balanceMicros: balanceBefore + charges[0].amountMicros,
      reservedMicros: 0,
    });

    const notices = await newBriefNotices(noticeIdsBefore);
    expect(notices, 'one durable notice for the committed scheduled brief').toHaveLength(1);
    expect(notices[0]).toMatchObject({ ...briefNotice, read: false });
    expect(notices[0].taskId ?? '').toBe('');
    expect(notices[0].artifactPath ?? '').toBe('');

    for (const account of [peer, outsider]) {
      for (const path of [`${runsPath}/${run.id}`, artifactPath]) {
        const response = await account.call(path);
        expect([403, 404], 'another account cannot read a run or artifact').toContain(
          response.status,
        );
      }
    }

    const started = () => docker('inspect', '--format', '{{.State.StartedAt}}', node);
    const before = started();
    docker('restart', '--time', '15', node);
    expect(started()).not.toBe(before);
    await expect
      .poll(
        async () => {
          try {
            const response = await caller(nodeURL)('/readyz');
            return response.ok && (await response.json()).backend;
          } catch {
            return null;
          }
        },
        { timeout: 40_000 },
      )
      .toBe('nerdctl');
    await expect(async () => checkWorkers()).toPass({ timeout: 15_000 });
    expect(await getWorkspace()).toMatchObject(stopped);
    expect(await artifact()).toEqual(saved);
    expect(await newRuns()).toHaveLength(1);
    expect(await settledCharges()).toEqual(charges);
    expect(await newBriefNotices(noticeIdsBefore), 'restart adds no duplicate notice').toEqual(
      notices,
    );
    expect(scheduledInvocationCount() - invocationsBefore).toBe(1);

    const readContext = await browser.newContext({ baseURL });
    try {
      const page = await readContext.newPage();
      await signInWebOS(page);
      const noticeTrigger = page.getByRole('button', { name: '通知', exact: true });
      await noticeTrigger.click();
      const inbox = page.getByRole('region', { name: '通知中心' });
      const notice = inbox.getByRole('article').filter({ hasText: briefNotice.title });
      await expect(notice, 'the real taskbar inbox shows the scheduled notice once').toHaveCount(1);
      await expect(notice.locator('strong')).toHaveText(briefNotice.title);
      await expect(notice.locator('p')).toHaveText(briefNotice.body);
      for (const secret of [original, run.id, workspace.id, input.spec.topic]) {
        await expect(notice, 'inbox copy must not leak run details').not.toContainText(secret);
      }
      const authoritativeNotice = (await getNotifications()).find(({ id }) => id === notices[0].id);
      expect(
        authoritativeNotice,
        'the authoritative notice keeps the approved generic copy',
      ).toMatchObject(briefNotice);
      expect(
        authoritativeNotice?.cloudAgentRun,
        'the authoritative notice names the exact scheduled run',
      ).toEqual({ workspaceId: workspace.id, runId: run.id });
      const openRun = notice.getByRole('button', { name: '查看运行' });
      const runRequest = page.waitForResponse(
        (response) =>
          response.url().endsWith(`${runsPath}/${run.id}`) && response.request().method() === 'GET',
      );
      await openRun.click();
      const runResponse = await runRequest;
      expect(runResponse.status(), 'read the exact scheduled run from its notice').toBe(200);
      const runDetail = inbox.getByRole('region', { name: '运行详情' });
      await expect(runDetail).toBeVisible();
      await expect(runDetail.locator('.notification-run-status')).toHaveText('已完成');
      await expect(runDetail.locator('.notification-run-meta')).toContainText('定时');
      const downloadBrief = runDetail.getByRole('button', { name: '下载简报' });
      await downloadBrief.focus();
      await expect(
        downloadBrief,
        'the download action owns keyboard focus before activation',
      ).toBeFocused();
      const downloading = page.waitForEvent('download');
      await page.keyboard.press('Enter');
      const download = await downloading;
      await expect(
        runDetail,
        'the pending download keeps focus on the stable detail region',
      ).toBeFocused();
      expect(download.suggestedFilename(), 'download the generated brief by its own name').toBe(
        `${run.id}.md`,
      );
      const downloadPath = await download.path();
      expect(downloadPath, 'the browser received a brief file').not.toBeNull();
      if (!downloadPath) throw new Error('Missing brief download path.');
      expect(
        await readFile(downloadPath),
        'the downloaded brief matches the stored artifact bytes',
      ).toEqual(saved);
      expect(await newRuns(), 'downloading a brief creates no run').toHaveLength(1);
      expect(await settledCharges(), 'downloading a brief charges nothing').toEqual(charges);
      await expect(notice, 'the approved generic statement remains the inbox copy').toContainText(
        briefNotice.body,
      );
      await page.keyboard.press('Escape');
      await expect(runDetail, 'Escape first closes only the run detail').toHaveCount(0);
      await expect(openRun, 'Escape returns to the exact 查看运行 action').toBeFocused();
      const unreadBefore = (await getNotifications()).filter((entry) => !entry.read).length;
      const marking = page.waitForResponse(
        (response) =>
          response.url().endsWith(`${notificationsPath}/read`) &&
          response.request().method() === 'POST',
      );
      await inbox.getByRole('button', { name: '全部已读' }).click();
      const marked = await marking;
      expect(marked.status(), 'mark the scheduled notice read').toBe(200);
      expect((await marked.json()) as { marked: number }).toEqual({ marked: unreadBefore });
      await expect(inbox.getByRole('button', { name: '全部已读' })).toHaveCount(0);
      await expect(notice).not.toHaveClass(/is-unread/);
      expect(
        (await getNotifications()).find(({ id }) => id === notices[0].id),
        'server persists the read receipt',
      ).toMatchObject({ read: true });
      await page.keyboard.press('Escape');
      await expect(inbox).toHaveCount(0);
      await expect(noticeTrigger, 'closing the inbox returns focus to the taskbar').toBeFocused();
      const roomName = '巡星验收交接室';
      const roomsPath = `${org}/collaboration-rooms`;
      const roomApp = await installFromMarket(page, '人机协作室');
      await roomApp.getByLabel('房间名称').fill(roomName);
      const creating = page.waitForResponse(
        (response) => response.url().endsWith(roomsPath) && response.request().method() === 'POST',
      );
      await roomApp.getByRole('button', { name: '创建房间' }).click();
      const created = await creating;
      expect(created.status(), 'create a room from the installed app').toBe(201);
      const { room } = (await created.json()) as { room: ApiCollaborationRoom };
      const roomPath = `${roomsPath}/${room.id}`;
      await roomApp.getByRole('button', { name: '添加成员' }).click();
      const member = roomApp.getByLabel('组织成员');
      await expect(member.getByRole('option', { name: peer.user.displayName })).toHaveCount(1);
      await member.selectOption(peer.user.id);
      await roomApp.getByRole('button', { name: '确认添加' }).click();
      const removeMember = roomApp.getByRole('button', { name: `移除 ${peer.user.displayName}` });
      await expect(removeMember).toBeVisible();

      await openFromLaunchpad(page, /^政策、情报员工 /);
      const app = page.getByRole('dialog', { name: '政策、情报员工' });
      const receipt = app.getByRole('region', { name: '最近运行结果' });
      await expect(receipt).toContainText(input.spec.topic);
      await receipt.getByRole('button', { name: '查看最近简报', exact: true }).click();
      await expect(app.getByRole('heading', { name: '巡星本地定时简报' })).toBeVisible();
      await expect(app.getByRole('link', { name: '巡星验收通讯' })).toHaveAttribute(
        'href',
        original,
      );
      await app.getByRole('button', { name: '分享到协作室' }).click();
      const destination = app.getByLabel('目标房间');
      await expect(destination.getByRole('option', { name: roomName })).toHaveCount(1);
      await destination.selectOption(room.id);
      const sharing = page.waitForResponse(
        (response) =>
          response.url().endsWith(`${roomPath}/artifacts`) &&
          response.request().method() === 'POST',
      );
      await app.getByRole('button', { name: '确认分享' }).click();
      const shared = await sharing;
      expect(shared.status(), 'share the scheduled run from its brief viewer').toBe(201);
      const { artifact: roomCopy } = (await shared.json()) as {
        artifact: ApiCollaborationArtifact;
      };
      expect(roomCopy).toMatchObject({
        sourceWorkspaceId: workspace.id,
        sourcePath: result?.path,
        sourceRunId: run.id,
        sourceSkill: 'daily-brief',
      });
      await expect(app.getByText(`已分享到「${roomName}」。`)).toBeVisible();

      const copyPath = `${roomPath}/artifacts/${roomCopy.id}/content`;
      const memberCopy = await peer.call(copyPath);
      expect(memberCopy.status, 'invited members can read the shared copy').toBe(200);
      expect(Buffer.from(await memberCopy.arrayBuffer())).toEqual(saved);
      const outsiderPath = copyPath.replace(org, `/v1/orgs/${outsider.user.orgId}`);
      expect((await outsider.call(outsiderPath)).status).toBe(404);

      await openFromLaunchpad(page, /^人机协作室 /);
      await roomApp.getByRole('button', { name: '刷新房间', exact: true }).click();
      await roomApp.getByRole('button', { name: `查看 ${roomCopy.name}` }).click();
      const preview = roomApp.getByRole('region', { name: '房间文件预览' });
      await expect(preview.getByRole('heading', { name: '巡星本地定时简报' })).toBeVisible();
      await expect(preview.getByRole('link', { name: '巡星验收通讯' })).toHaveAttribute(
        'href',
        original,
      );
      await removeMember.click();
      await expect(removeMember).toHaveCount(0);
      expect((await peer.call(copyPath)).status, 'revoked members lose access').toBe(404);
    } finally {
      await readContext.close();
    }
    console.log(
      `Scheduled run ${run.id}: one claim, one upstream call and one charge. Markdown survived node restart and reached only authorized room members.`,
    );
  } finally {
    await owner.call(planPath, 'PUT', { ...input, enabled: false });
  }
});
