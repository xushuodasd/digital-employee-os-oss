import { createHash, randomUUID } from 'node:crypto';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
  type Response,
} from '@playwright/test';
import { installOrReuseFromMarket, openFromLaunchpad } from './webos-fixture';

const instance =
  process.env.DEOS_FORMAL_SHARED_INSTANCE ?? process.env.DEOS_FORMAL_SCHEDULED_INSTANCE;

test.skip(
  !instance,
  'Set DEOS_FORMAL_SHARED_INSTANCE (or DEOS_FORMAL_SCHEDULED_INSTANCE) to a qiyao-scheduled-kb- fixture.',
);
test.use({ actionTimeout: 20_000 });
test.setTimeout(180_000);

// Seeded only in the disposable formal database. The viewer is the same-org
// peer used for membership and post-revocation checks; other belongs to a
// different organization. Credentials stay in memory and never enter logs.
const credentials = {
  owner: { email: 'demo@deos.local', password: 'demo1234' },
  viewer: { email: 'viewer@deos.local', password: 'viewer1234' },
  other: { email: 'other@deos.local', password: 'other1234' },
} as const;

const APP_ID = 'official-enterprise-qa';
const APP_NAME = '企业知识问答助手';

type Identity = { token: string; user: { id: string; orgId: string } };
type ArtifactEvent = { kind: 'metadata' | 'content'; status: number };

function auth(who: Identity) {
  return { Authorization: `Bearer ${who.token}` };
}

async function login(
  request: APIRequestContext,
  account: { email: string; password: string },
): Promise<Identity> {
  const response = await request.post('/v1/auth/login', { data: account });
  expect(response.status()).toBe(200);
  return (await response.json()) as Identity;
}

function watchArtifactTraffic(page: Page, roomId: string, artifactId: string) {
  const events: ArtifactEvent[] = [];
  const roomPath = `/collaboration-rooms/${roomId}/`;
  const listener = (response: Response) => {
    const url = response.url();
    if (!url.includes(roomPath) || !url.includes('/artifacts')) return;
    // Ignore other rooms' artifacts; the list response carries no artifact ID.
    if (!url.includes(artifactId)) {
      events.push({ kind: 'metadata', status: response.status() });
      return;
    }
    events.push({
      kind: url.includes('/content') ? 'content' : 'metadata',
      status: response.status(),
    });
  };
  page.on('response', listener);
  return { events, stop: () => page.off('response', listener) };
}

async function signIn(
  browser: Browser,
  baseURL: string,
  account: { email: string; password: string },
) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto('/console/os');
  await page.getByLabel('邮箱').fill(account.email);
  await page.getByLabel('密码').fill(account.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.locator('.dock-launchpad')).toBeVisible();
  return page;
}

function sharedSourcePicker(app: Locator) {
  return app.getByRole('region', { name: '共享制度来源', exact: true });
}

async function ensureSharedPickerOpen(app: Locator) {
  const toggle = app.getByRole('button', { name: '引用共享制度', exact: true });
  const source = sharedSourcePicker(app);
  const rooms = source.getByRole('combobox');
  const alreadyOpen =
    (await source.isVisible().catch(() => false)) && (await rooms.isVisible().catch(() => false));
  if (!alreadyOpen) await toggle.click();
  await expect(source).toBeVisible();
  await expect(rooms).toBeVisible();
  return source;
}

async function chooseSharedArtifact(app: Locator, room: string, artifact: string) {
  const source = await ensureSharedPickerOpen(app);
  const rooms = source.getByRole('combobox');
  await expect(rooms).toHaveCount(1);
  await rooms.selectOption({ label: room });
  await expect(source.getByRole('option', { name: room, exact: true })).toHaveCount(1);
  const checkbox = source.getByRole('checkbox', { name: artifact, exact: true });
  await expect(checkbox).toBeVisible();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  return source;
}

test('serves a shared policy only while the viewer remains a room member', async ({
  browser,
  baseURL,
  request,
}) => {
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const web = new URL(baseURL);
  expect(web.protocol).toBe('http:');
  expect(web.hostname).toBe('127.0.0.1');
  expect(instance).toMatch(/^qiyao-scheduled-kb-[a-z0-9-]{1,20}$/);

  const [owner, viewer, other] = await Promise.all([
    login(request, credentials.owner),
    login(request, credentials.viewer),
    login(request, credentials.other),
  ]);
  expect(other.user.orgId).not.toBe(owner.user.orgId);

  const tag = randomUUID().replace(/-/g, '').slice(0, 10);
  const topic = `七曜通行证${tag}`;
  const roomName = `共享制度-${tag}`;
  const sharedKey = `shared-${tag}`;
  const controlKey = `control-${tag}`;
  const sharedPath = `${sharedKey}.md`;
  const controlPath = `${controlKey}.md`;
  const sharedMarker = `共享正文-${tag}`;
  const controlMarker = `未共享正文-${tag}`;
  const privateTitle = `本地私有制度-${tag}`;
  const privateBody = `规定：本地资料归档-${tag}｜私有本地正文-${tag}。`;
  const question = `${topic}如何办理？`;
  const sharedLines = [
    `规定：${topic}｜${sharedMarker}，凭接待人登记后领取。`,
    `适用：${topic}｜工作日 09:00-17:00。`,
    `咨询：${topic}｜行政服务台分机 8123。`,
  ];
  const sharedBytes = Buffer.from(sharedLines.join('\n'), 'utf8');
  const controlBytes = Buffer.from(`规定：${topic}｜${controlMarker}，未共享不得读取。`, 'utf8');

  const roomResponse = await request.post(`/v1/orgs/${owner.user.orgId}/collaboration-rooms`, {
    headers: auth(owner),
    data: { name: roomName },
  });
  expect(roomResponse.status()).toBe(201);
  const { room } = (await roomResponse.json()) as { room: { id: string } };

  const workspaceResponse = await request.post(`/v1/orgs/${owner.user.orgId}/workspaces`, {
    headers: auth(owner),
  });
  expect([200, 201]).toContain(workspaceResponse.status());
  const { id: workspaceId } = (await workspaceResponse.json()) as { id: string };

  async function putWorkspaceFile(path: string, bytes: Buffer) {
    const response = await request.fetch(
      `/v1/orgs/${owner.user.orgId}/workspaces/${workspaceId}/content?path=${encodeURIComponent(path)}`,
      {
        method: 'PUT',
        headers: { ...auth(owner), 'Content-Type': 'application/octet-stream' },
        data: bytes,
      },
    );
    expect(response.status()).toBe(204);
  }
  await putWorkspaceFile(sharedPath, sharedBytes);
  // This private file matches the same query but is never shared to the room.
  await putWorkspaceFile(controlPath, controlBytes);

  const shareResponse = await request.post(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/artifacts`,
    {
      headers: auth(owner),
      data: { workspaceId, path: sharedPath, clientId: randomUUID() },
    },
  );
  expect(shareResponse.status()).toBe(201);
  const { artifact } = (await shareResponse.json()) as { artifact: { id: string } };

  const ownerArtifactsResponse = await request.get(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/artifacts`,
    { headers: auth(owner) },
  );
  expect(ownerArtifactsResponse.status()).toBe(200);
  const { artifacts } = (await ownerArtifactsResponse.json()) as {
    artifacts: { name: string }[];
  };
  expect(artifacts.map((item) => item.name)).toEqual([sharedPath]);

  const statuses: Record<string, string> = {};
  async function artifactAccess(
    who: Identity,
    orgId: string,
    expected: number | readonly number[],
  ) {
    const allowed = typeof expected === 'number' ? [expected] : expected;
    const metadata = await request.get(
      `/v1/orgs/${orgId}/collaboration-rooms/${room.id}/artifacts`,
      { headers: auth(who) },
    );
    expect(allowed).toContain(metadata.status());
    const content = await request.get(
      `/v1/orgs/${orgId}/collaboration-rooms/${room.id}/artifacts/${artifact.id}/content`,
      { headers: auth(who) },
    );
    expect(allowed).toContain(content.status());
    return `${metadata.status()}/${content.status()}`;
  }

  statuses.owner = await artifactAccess(owner, owner.user.orgId, 200);
  statuses.peerBefore = await artifactAccess(viewer, owner.user.orgId, 404);
  statuses.otherOwnerOrg = await artifactAccess(other, owner.user.orgId, 403);
  statuses.otherOwnOrg = await artifactAccess(other, other.user.orgId, 404);

  const ownerContent = await request.get(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/artifacts/${artifact.id}/content`,
    { headers: auth(owner) },
  );
  expect(ownerContent.status()).toBe(200);
  const sharedSha256 = createHash('sha256')
    .update(await ownerContent.body())
    .digest('hex');
  expect(sharedSha256).toBe(createHash('sha256').update(sharedBytes).digest('hex'));

  const addViewer = await request.put(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/members/${viewer.user.id}`,
    { headers: auth(owner) },
  );
  expect(addViewer.status()).toBe(204);
  statuses.peerMember = await artifactAccess(viewer, owner.user.orgId, 200);
  const memberRooms = await request.get(`/v1/orgs/${viewer.user.orgId}/collaboration-rooms`, {
    headers: auth(viewer),
  });
  expect(memberRooms.status()).toBe(200);
  const roomsAsMember = (await memberRooms.json()) as { rooms: { id: string }[] };
  expect(roomsAsMember.rooms.some((item) => item.id === room.id)).toBe(true);

  const memberContent = await request.get(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/artifacts/${artifact.id}/content`,
    { headers: auth(viewer) },
  );
  expect(memberContent.status()).toBe(200);
  expect(
    createHash('sha256')
      .update(await memberContent.body())
      .digest('hex'),
  ).toBe(sharedSha256);

  // Room membership never grants access to the owner's original private files.
  for (const path of [sharedPath, controlPath]) {
    const denied = await request.get(
      `/v1/orgs/${owner.user.orgId}/workspaces/${workspaceId}/content?path=${encodeURIComponent(path)}`,
      { headers: auth(viewer) },
    );
    expect(denied.status()).toBe(404);
  }

  // Separate Chrome contexts keep the two browser sessions from sharing storage.
  const ownerPage = await signIn(browser, baseURL, credentials.owner);
  await expect(ownerPage.locator('.dock-launchpad')).toBeVisible();
  // Installs are organization-scoped and admin-only, so the owner installs and
  // opens the app before the viewer signs in to the now-installed catalog.
  const ownerApp = await installOrReuseFromMarket(ownerPage, APP_NAME);
  await expect(ownerApp.getByLabel('制度标题')).toBeVisible();
  const viewerPage = await signIn(browser, baseURL, credentials.viewer);
  const traffic = watchArtifactTraffic(viewerPage, room.id, artifact.id);
  // The viewer can open the organization-installed app but must not install it.
  await openFromLaunchpad(viewerPage, /^企业知识问答助手 /);
  const app = viewerPage.getByRole('dialog', { name: APP_NAME, exact: true });

  await app.getByLabel('制度标题').fill(privateTitle);
  await app.getByLabel('制度正文').fill(privateBody);
  await app.getByRole('button', { name: '添加制度' }).click();
  await expect(app.getByRole('button', { name: `移除 ${privateTitle}` })).toBeVisible();

  let picker = await chooseSharedArtifact(app, roomName, sharedPath);
  await expect
    .poll(() => traffic.events.some((event) => event.kind === 'metadata' && event.status === 200))
    .toBe(true);

  await app.getByLabel('查找制度依据').fill(question);
  await app.getByRole('button', { name: '查找', exact: true }).click();
  const answer = app.getByRole('region', { name: '制度答复', exact: true });
  await expect(answer.getByText(sharedMarker)).toBeVisible();
  // A working shared answer must not masquerade as a no-result or handoff.
  await expect(answer.getByText('没有找到直接相关的条款。', { exact: false })).toHaveCount(0);
  await expect(answer.getByRole('region', { name: '转人工', exact: true })).toHaveCount(0);
  await expect
    .poll(() => traffic.events.some((event) => event.kind === 'content' && event.status === 200))
    .toBe(true);
  await expect(app.getByText(controlMarker)).toHaveCount(0);
  await expect(app.getByText(controlKey)).toHaveCount(0);

  const ruleArticle = app.locator('article').filter({ hasText: sharedMarker });
  await expect(ruleArticle).toHaveCount(1);
  const citation = ruleArticle.getByRole('button');
  await expect(citation).toContainText('第 1 行');

  traffic.events.length = 0;
  await citation.click();
  const preview = app.getByRole('region', { name: '共享制度原文', exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.locator('li[data-highlight]')).toHaveText(sharedLines[0]);
  await expect(preview.getByRole('button', { name: '关闭原文', exact: true })).toBeVisible();
  await expect
    .poll(() => traffic.events.some((event) => event.kind === 'metadata' && event.status === 200))
    .toBe(true);
  await preview.getByRole('button', { name: '关闭原文', exact: true }).click();
  await expect(preview).toHaveCount(0);

  // Positive control: an actual private save persists only the local policy.
  const save = app.getByRole('button', { name: '保存知识库' });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(app.getByText('知识库已保存')).toBeVisible();
  const stateResponse = await request.get(
    `/v1/orgs/${viewer.user.orgId}/apps/${APP_ID}/user-state`,
    { headers: auth(viewer) },
  );
  expect(stateResponse.status()).toBe(200);
  const stateBody = (await stateResponse.json()) as { revision: number; data: unknown };
  expect(stateBody.revision).toBeGreaterThan(0);
  const state = JSON.stringify(stateBody);
  expect(state).toContain(privateTitle);
  expect(state).toContain(`私有本地正文-${tag}`);
  for (const forbidden of [
    artifact.id,
    room.id,
    roomName,
    sharedPath,
    sharedKey,
    sharedMarker,
    controlPath,
    controlKey,
    controlMarker,
    '第 1 行',
  ]) {
    expect(state).not.toContain(forbidden);
  }

  // Keep the shared-source picker open so revoking membership cannot close it.
  picker = await ensureSharedPickerOpen(app);
  await expect(picker.getByRole('option', { name: roomName, exact: true })).toHaveCount(1);

  traffic.events.length = 0;
  const revoke = await request.delete(
    `/v1/orgs/${owner.user.orgId}/collaboration-rooms/${room.id}/members/${viewer.user.id}`,
    { headers: auth(owner) },
  );
  expect(revoke.status()).toBe(204);
  // A raw request after revocation is generically forbidden or missing.
  statuses.peerAfter = await artifactAccess(viewer, owner.user.orgId, [403, 404]);
  const roomsAfterRevoke = await request.get(`/v1/orgs/${viewer.user.orgId}/collaboration-rooms`, {
    headers: auth(viewer),
  });
  expect(roomsAfterRevoke.status()).toBe(200);
  const remainingRooms = (await roomsAfterRevoke.json()) as { rooms: { id: string }[] };
  expect(remainingRooms.rooms.some((item) => item.id === room.id)).toBe(false);

  await expect(picker).toBeVisible();

  // The open citation reauthorizes metadata before showing the old line.
  traffic.events.length = 0;
  await citation.click();
  await expect
    .poll(() => traffic.events.find((event) => event.status === 403 || event.status === 404))
    .toBeTruthy();
  const deniedCitation = traffic.events.find(
    (event) => event.status === 403 || event.status === 404,
  );
  expect([403, 404]).toContain(deniedCitation?.status);
  expect(traffic.events.some((event) => event.kind === 'content' && event.status === 200)).toBe(
    false,
  );

  await expect(
    app.getByText(/无权|不可用|已撤销|失效|权限|无法读取|不可读取/).first(),
  ).toBeVisible();
  await expect(answer.getByRole('region', { name: '转人工', exact: true })).toBeVisible();
  await expect(answer.getByText(sharedMarker)).toHaveCount(0);
  await expect(answer.getByText(new RegExp(sharedKey))).toHaveCount(0);
  await expect(preview.getByText(sharedMarker)).toHaveCount(0);
  await expect(preview.getByText(new RegExp(sharedKey))).toHaveCount(0);

  // The picker stayed open, but the revoked room and old artifact are gone.
  await expect(picker).toBeVisible();
  await expect(app.getByText(roomName, { exact: true })).toHaveCount(0);
  await expect(app.getByRole('option', { name: roomName, exact: true })).toHaveCount(0);
  await expect(app.getByText(sharedPath)).toHaveCount(0);
  await expect(app.getByText(new RegExp(sharedKey))).toHaveCount(0);
  await expect(app.getByRole('checkbox', { name: sharedPath, exact: true })).toHaveCount(0);
  await expect(app.getByText(sharedMarker)).toHaveCount(0);

  await app.getByLabel('查找制度依据').fill(question);
  await app.getByRole('button', { name: '查找', exact: true }).click();
  await expect(app.getByText('没有找到直接相关的条款。', { exact: false })).toBeVisible();
  await expect(answer.getByRole('region', { name: '转人工', exact: true })).toBeVisible();
  await expect(app.getByText(sharedMarker)).toHaveCount(0);
  await expect(app.getByText(roomName, { exact: true })).toHaveCount(0);
  await expect(app.getByText(sharedPath)).toHaveCount(0);
  await expect(app.getByText(new RegExp(sharedKey))).toHaveCount(0);
  await expect(app.getByText(controlMarker)).toHaveCount(0);
  await expect(app.getByText(new RegExp(controlKey))).toHaveCount(0);

  console.log(`shared-kb statuses ${JSON.stringify(statuses)}`);
  console.log(`shared-kb sha256 ${sharedSha256.slice(0, 16)} bytes ${sharedBytes.length}`);
  console.log(
    `shared-kb artifacts ${artifacts.length} user-state revision ${stateBody.revision} bytes ${state.length}`,
  );

  await viewerPage.reload();
  await openFromLaunchpad(viewerPage, /^企业知识问答助手 /);
  const reloaded = viewerPage.getByRole('dialog', { name: APP_NAME, exact: true });
  await expect(reloaded.getByLabel('制度标题')).toBeVisible();
  await expect(reloaded.getByText(privateTitle)).toBeVisible();
  await expect(reloaded.getByText(sharedMarker)).toHaveCount(0);
  await expect(reloaded.getByText(roomName, { exact: true })).toHaveCount(0);
  await expect(reloaded.getByText(sharedPath)).toHaveCount(0);
  await expect(reloaded.getByText(new RegExp(sharedKey))).toHaveCount(0);

  const pickerToggle = reloaded.getByRole('button', { name: '引用共享制度', exact: true });
  if ((await pickerToggle.count()) > 0 && (await pickerToggle.isEnabled())) {
    await pickerToggle.click();
    const reloadedPicker = sharedSourcePicker(reloaded);
    await expect(reloadedPicker).toBeVisible();
    await expect(reloadedPicker.getByText(roomName, { exact: true })).toHaveCount(0);
    await expect(
      reloadedPicker.getByRole('checkbox', { name: sharedPath, exact: true }),
    ).toHaveCount(0);
  }
  await expect(reloaded.getByText(sharedMarker)).toHaveCount(0);
  await expect(reloaded.getByText(sharedPath)).toHaveCount(0);
  traffic.stop();

  await expect(ownerApp.getByLabel('制度标题')).toBeVisible();
  await expect(ownerApp.getByText(privateTitle)).toHaveCount(0);
  await expect(ownerApp.getByText(sharedMarker)).toHaveCount(0);
});
