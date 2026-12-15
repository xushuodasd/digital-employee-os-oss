import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import type { ApiWorkspace, LoginResult } from '../../apps/shell/src/api/client';

const web = new URL(process.env.DEOS_WORKSPACE_E2E_URL ?? 'http://127.0.0.1:15375');
const node = new URL(process.env.DEOS_WORKSPACE_E2E_NODE_URL ?? 'http://127.0.0.1:15383');
const instance = process.env.DEOS_FORMAL_INSTANCE;
const appPort = 8080;
const closeTimeout = 1_000;

type SocketState = { output: string; closedAt?: number };

test.skip(!instance, 'Run -VerifyRevocation with a disposable formal stack.');

test.beforeAll(async ({ request }) => {
  expect(instance, 'require a disposable formal stack').toMatch(
    /^(?:smoke|qiyao-scheduled)-[a-f0-9]{12}$/,
  );
  for (const [target, role] of [
    [web, 'web'],
    [node, 'node'],
  ] as const) {
    expect(target.protocol).toBe('http:');
    expect(target.hostname).toBe('127.0.0.1');
    const container = `deos-formal-${role}-${instance}`;
    const label = execFileSync(
      'docker.exe',
      ['inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}', container],
      { encoding: 'utf8' },
    ).trim();
    expect(label).toBe(instance);
    expect(execFileSync('docker.exe', ['port', container], { encoding: 'utf8' })).toContain(
      `127.0.0.1:${target.port}`,
    );
  }
  const readiness = await request.get(new URL('/readyz', node).href);
  expect(readiness.status()).toBe(200);
  expect(await readiness.json()).toMatchObject({ status: 'ready', backend: 'nerdctl' });
});

async function login(request: APIRequestContext, email: string, password: string) {
  // Signing in rotates any browser session carried in the request. Keep the test actors independent.
  const response = await fetch(new URL('/v1/auth/login', web), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(10_000),
  });
  expect(response.status, 'sign in to the isolated fixture').toBe(200);
  const { user, token } = (await response.json()) as LoginResult;
  return {
    user,
    call: (path: string, method = 'GET', data?: object) =>
      request.fetch(`/v1/orgs/${user.orgId}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        data,
      }),
  };
}

type Actor = Awaited<ReturnType<typeof login>>;

async function openTerminal(actor: Actor, path: string) {
  const session = await actor.call(`${path}/terminal-sessions`, 'POST');
  expect(session.status(), 'create a real workspace terminal').toBe(201);
  const { websocketPath, token } = (await session.json()) as {
    websocketPath: string;
    token: string;
  };
  const endpoint = new URL(websocketPath, web);
  expect(endpoint.origin).toBe(web.origin);
  endpoint.protocol = 'ws:';
  const socket = new WebSocket(endpoint, ['deos.terminal.v1', token]);
  socket.binaryType = 'arraybuffer';
  const state: SocketState = { output: '' };
  socket.addEventListener('close', () => (state.closedAt = performance.now()));
  socket.addEventListener('message', (event) => {
    if (event.data instanceof ArrayBuffer) {
      state.output = (state.output + Buffer.from(event.data).toString('utf8')).slice(-32_768);
    }
  });
  try {
    await expect.poll(() => socket.readyState, { timeout: 8_000 }).toBe(WebSocket.OPEN);
  } catch (error) {
    socket.close();
    throw error;
  }
  return { socket, state };
}

async function serveApp(owner: Actor, path: string, id: string) {
  const terminal = await openTerminal(owner, path);
  try {
    const command = [
      `nohup ttyd --interface 0.0.0.0 --port ${appPort} --writable /bin/sh -c 'printf "FORMAL_APP_%s\\n" "${id}"; exec cat' >/tmp/deos-revocation-app.log 2>&1 </dev/null &`,
      `for i in $(seq 1 60); do wget -qO- http://127.0.0.1:${appPort}/token >/dev/null 2>&1 && { printf '\\n%s%s=ready\\n' 'FORMAL_SETUP_' '${id}'; break; }; sleep 0.1; done`,
    ].join('\n');
    terminal.socket.send(Buffer.from(`${command}\n`));
    await expect
      .poll(() => terminal.state.output, { timeout: 12_000 })
      .toContain(`FORMAL_SETUP_${id}=ready`);
  } finally {
    terminal.socket.close();
    await expect.poll(() => terminal.state.closedAt, { timeout: 5_000 }).toBeDefined();
  }
  const registered = await owner.call(`${path}/web-apps`, 'POST', { port: appPort });
  expect(registered.status(), 'register the actual app listener').toBe(201);
}

async function createEntry(actor: Actor, workspace: string) {
  const response = await actor.call(`${workspace}/web-sessions`, 'POST', { port: appPort });
  expect(response.status(), 'create the actual isolated app entry').toBe(201);
  const { entryUrl } = (await response.json()) as { entryUrl: string };
  const entry = new URL(entryUrl);
  expect(entry.protocol).toBe('http:');
  expect(entry.hostname).toMatch(/^ws-[a-f0-9-]{36}\.localhost$/);
  expect(entry.port).toBe(web.port);
  return entry;
}

async function openApp(page: Page, actor: Actor, workspace: string, id: string) {
  const entry = await createEntry(actor, workspace);
  const state: SocketState = { output: '' };
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).host !== entry.host || new URL(socket.url()).pathname !== '/ws') {
      return;
    }
    socket.on('framereceived', ({ payload }) => {
      state.output = (state.output + payload.toString()).slice(-32_768);
    });
    socket.on('close', () => (state.closedAt = performance.now()));
  });
  const response = await page.goto(entry.href);
  expect(response?.status(), 'redeem the browser cookie and serve the app').toBe(200);
  await expect.poll(() => state.output, { timeout: 12_000 }).toContain(`FORMAL_APP_${id}`);
  expect(state.closedAt, 'the real app WebSocket is still open').toBeUndefined();
  return { page, state, tokenUrl: new URL('/token', entry).href };
}

async function expectSessionRevoked(page: Page, url: string) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded' });
  expect(response?.status(), 'old credentials cannot authorize the app request').toBe(401);
}

async function withTeam(
  browser: Browser,
  request: APIRequestContext,
  scenario: (fixture: {
    owner: Actor;
    member: Actor;
    path: string;
    id: string;
    ownerPage: Page;
    memberPage: Page;
  }) => Promise<void>,
) {
  const owner = await login(
    request,
    process.env.DEOS_WORKSPACE_E2E_EMAIL!,
    process.env.DEOS_WORKSPACE_E2E_PASSWORD!,
  );
  const member = await login(request, 'viewer@deos.local', 'viewer1234');
  expect(member.user.orgId).toBe(owner.user.orgId);
  expect(member.user.id).not.toBe(owner.user.id);
  const created = await owner.call('/workspaces', 'POST', { kind: 'team' });
  expect(created.status(), 'create an isolated team workspace').toBe(201);
  const workspace = (await created.json()) as ApiWorkspace;
  const path = `/workspaces/${workspace.id}`;
  const ownerPage = await browser.newPage();
  const memberPage = await browser.newPage();
  try {
    const granted = await owner.call(`${path}/members`, 'POST', { userId: member.user.id });
    expect(granted.status()).toBe(201);
    expect((await owner.call(`${path}/start`, 'POST')).status()).toBe(200);
    await expect
      .poll(
        async () => {
          const response = await owner.call(path);
          return response.ok() ? ((await response.json()) as ApiWorkspace).observedState : '';
        },
        { timeout: 12_000 },
      )
      .toBe('ready');
    const id = randomUUID().replaceAll('-', '');
    await serveApp(owner, path, id);
    await scenario({ owner, member, path, id, ownerPage, memberPage });
  } finally {
    await Promise.all([ownerPage.close(), memberPage.close()]);
    expect.soft((await owner.call(`${path}/stop`, 'POST')).status()).toBe(200);
  }
}

async function expectSocketRevoked(state: SocketState, requestedAt: number, label: string) {
  await expect.poll(() => state.closedAt, { timeout: closeTimeout, message: label }).toBeDefined();
  const elapsed = Math.round(state.closedAt! - requestedAt);
  expect(elapsed, label).toBeGreaterThanOrEqual(0);
  expect(elapsed, label).toBeLessThan(closeTimeout);
  console.log(`${label} closed ${elapsed} ms after requesting removal of access`);
}

test('disabling an organization account revokes its live terminal and workspace web session', async ({
  browser,
  request,
}) => {
  await withTeam(browser, request, async ({ owner, member, path, id, memberPage }) => {
    const terminal = await openTerminal(member, path);
    const memberPath = `/members/${member.user.id}`;
    let disabled = false;
    try {
      terminal.socket.send(
        Buffer.from(`printf '\\n%s%s=%s\\n' 'FORMAL_PTY_' '${id}' "$(uname -s)"\n`),
      );
      await expect.poll(() => terminal.state.output).toContain(`FORMAL_PTY_${id}=Linux`);
      const app = await openApp(memberPage, member, path, id);
      const pendingEntry = await createEntry(member, path);
      const requestedAt = performance.now();
      const changed = await owner.call(memberPath, 'PATCH', { status: 'disabled' });
      expect(changed.status(), 'disable the seeded organization member').toBe(200);
      disabled = true;
      expect(await changed.json()).toMatchObject({ status: 'disabled' });
      await Promise.all([
        expectSocketRevoked(terminal.state, requestedAt, 'Disabled member terminal'),
        expectSocketRevoked(app.state, requestedAt, 'Disabled member app WebSocket'),
      ]);
      await expectSessionRevoked(memberPage, app.tokenUrl);
      const restored = await owner.call(memberPath, 'PATCH', { status: 'active' });
      expect(restored.status()).toBe(200);
      disabled = false;
      await expectSessionRevoked(memberPage, app.tokenUrl);
      await expectSessionRevoked(memberPage, pendingEntry.href);
      const nextMember = await login(request, 'viewer@deos.local', 'viewer1234');
      await openApp(memberPage, nextMember, path, id);
    } finally {
      terminal.socket.close();
      if (disabled) {
        expect
          .soft((await owner.call(memberPath, 'PATCH', { status: 'active' })).status())
          .toBe(200);
      }
    }
  });
});

test('removing a team member closes its existing app WebSocket and preserves the owner connection', async ({
  browser,
  request,
}) => {
  await withTeam(browser, request, async ({ owner, member, path, id, ownerPage, memberPage }) => {
    const ownerApp = await openApp(ownerPage, owner, path, id);
    const memberApp = await openApp(memberPage, member, path, id);
    const requestedAt = performance.now();
    const removed = await owner.call(`${path}/members/${member.user.id}`, 'DELETE');
    expect(removed.status()).toBe(204);
    await expectSocketRevoked(memberApp.state, requestedAt, 'Removed member app WebSocket');
    await expectSessionRevoked(memberPage, memberApp.tokenUrl);

    const marker = `OWNER_STILL_CONNECTED_${id}`;
    const ownerInput = ownerPage.locator('.xterm-helper-textarea');
    await ownerInput.focus();
    await ownerPage.keyboard.insertText(marker);
    await ownerPage.keyboard.press('Enter');
    await expect.poll(() => ownerApp.state.output).toContain(marker);
    expect(ownerApp.state.closedAt).toBeUndefined();

    const restored = await owner.call(`${path}/members`, 'POST', { userId: member.user.id });
    expect(restored.status()).toBe(201);
    await expectSessionRevoked(memberPage, memberApp.tokenUrl);
    await openApp(memberPage, member, path, id);
  });
});
