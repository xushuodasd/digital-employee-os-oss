import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ApiWorkspace, LoginResult } from '../../apps/shell/src/api/client';

const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL ?? 'http://127.0.0.1:15383';

function watchTerminalSockets(page: Page) {
  const sessions: { path: string; output: string; closed: boolean }[] = [];
  page.on('websocket', (socket) => {
    const path = new URL(socket.url()).pathname;
    if (!/\/terminal-sessions\/[^/]+\/ws$/.test(path)) return;
    const session = { path, output: '', closed: false };
    sessions.push(session);
    socket.on('framereceived', ({ payload }) => {
      if (Buffer.isBuffer(payload)) {
        session.output = (session.output + payload.toString('utf8')).slice(-65_536);
      }
    });
    socket.on('close', () => {
      session.closed = true;
    });
  });
  return sessions;
}

async function submitFromBrowser(page: Page, pathname: string, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname === pathname,
    ),
    action(),
  ]);
  return response;
}

async function openApp(page: Page, name: string) {
  // Desktop shortcuts expose an "打开<应用>" accessible name and launch from
  // the keyboard (or a double click) rather than a single click.
  await page
    .getByRole('navigation', { name: '桌面快捷方式' })
    .getByRole('button', { name: `打开${name}`, exact: true })
    .press('Enter');
  return page.getByRole('dialog', { name, exact: true });
}

async function closeApp(app: Locator) {
  await app.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(app).toBeHidden();
}

async function enterCommand(page: Page, terminal: Locator, command: string) {
  const input = terminal.locator('.xterm-helper-textarea');
  await input.focus();
  await expect(input).toBeFocused();
  await page.keyboard.insertText(command);
  await page.keyboard.press('Enter');
}

test('the formal Linux desktop preserves terminal-written bytes across a workload restart', async ({
  page,
  request,
  browser,
}) => {
  const runId = randomUUID();
  const fileName = `deos-formal-${runId}.txt`;
  const filePath = `/workspace/${fileName}`;
  const content = `formal-workspace-${runId}`;
  const webFileName = `deos-web-${runId}.html`;
  // The workspace mounts /tmp noexec, so the helper script must live on /workspace.
  const webScriptName = `deos-web-${runId}.sh`;
  const webMarker = `WEB_APP_${runId}`;
  const query = new URLSearchParams({ path: fileName });
  // Split the output marker in the command so terminal input echo cannot satisfy the assertion.
  const incarnation = new RegExp(`^DEOS_PTY_${runId}=(\\d+)`, 'm');
  const printIncarnation = `printf '\\n%s%s=%s\\n' 'DEOS_PTY_' '${runId}' "$(awk '{print $22}' /proc/1/stat)"`;
  const sessions = watchTerminalSockets(page);

  await test.step('verify the isolated node is using the formal OCI engine', async () => {
    const readiness = await request.get(new URL('/readyz', nodeURL).href);
    expect(readiness.status()).toBe(200);
    expect(await readiness.json()).toMatchObject({ status: 'ready', backend: 'nerdctl' });
  });

  await page.goto('/console/os');
  await page.getByLabel('邮箱').fill(process.env.DEOS_WORKSPACE_E2E_EMAIL!);
  await page.getByLabel('密码').fill(process.env.DEOS_WORKSPACE_E2E_PASSWORD!);
  const login = await submitFromBrowser(page, '/v1/auth/login', () =>
    page.getByRole('button', { name: '登录', exact: true }).click(),
  );
  expect(login.status(), 'sign in to the isolated fixture').toBe(200);
  const { token, user } = (await login.json()) as LoginResult;
  const headers = { Authorization: `Bearer ${token}` };
  const workspaces = `/v1/orgs/${encodeURIComponent(user.orgId)}/workspaces`;
  const listed = await page.request.get(workspaces, { headers });
  expect(listed.status()).toBe(200);
  const { items } = (await listed.json()) as { items: ApiWorkspace[] };
  const existing = items.find((item) => item.kind === 'personal');
  if (existing) {
    expect(existing, 'the local fixture is idle before acceptance').toMatchObject({
      desiredState: 'stopped',
      observedState: 'stopped',
    });
  }

  let cleanupPath: string | undefined;
  let attemptedWrite = false;
  try {
    const terminal = page.getByRole('dialog', { name: '终端', exact: true });
    const ensured = await submitFromBrowser(page, workspaces, async () => {
      await openApp(page, '终端');
    });
    expect(ensured.status(), 'create or get the personal workspace').toBe(existing ? 200 : 201);
    const workspace = (await ensured.json()) as ApiWorkspace;
    const workspacePath = `${workspaces}/${workspace.id}`;
    cleanupPath = workspacePath;
    expect(workspace.kind).toBe('personal');
    await expect(terminal.getByText('已连接', { exact: true })).toBeVisible();
    expect(sessions).toHaveLength(1);
    const initial = sessions[0];
    const getWorkspace = async () => {
      const response = await page.request.get(workspacePath, { headers });
      expect(response.status()).toBe(200);
      return (await response.json()) as ApiWorkspace;
    };
    const started = await getWorkspace();
    expect(started).toMatchObject({ desiredState: 'running', observedState: 'ready' });
    expect(started.volumeId).toBeTruthy();
    expect(started.workloadId).toBeTruthy();
    expect(initial.path).toContain(`${workspacePath}/terminal-sessions/`);

    const verifyFileBytes = async () => {
      const bytes = await page.request.get(`${workspacePath}/content?${query}`, { headers });
      expect(bytes.status()).toBe(200);
      expect(await bytes.body()).toEqual(Buffer.from(`${content}\n`));
    };
    const verifyFilePreview = async () => {
      const files = await openApp(page, '文件');
      const file = files.getByRole('button', { name: fileName, exact: true });
      await expect(file).toBeVisible();
      await file.press('Enter');
      await expect(files.getByText(content, { exact: true })).toBeVisible();
      await closeApp(files);
    };

    await test.step('write from the non-root Linux xterm and read exact bytes through Files', async () => {
      attemptedWrite = true;
      await enterCommand(
        page,
        terminal,
        `test "$(uname -s)" = Linux && test "$(id -u)" -ne 0 && printf '%s\\n' '${content}' > '${filePath}' && ${printIncarnation}`,
      );
      await expect.poll(() => initial.output.replaceAll('\r', '')).toMatch(incarnation);
      await verifyFileBytes();
      await verifyFilePreview();
    });

    await test.step('stop and restart the same workspace from System Settings', async () => {
      const settings = await openApp(page, '系统设置');
      await settings.getByRole('button', { name: '容器', exact: true }).click();
      const stop = await submitFromBrowser(page, `${workspacePath}/stop`, () =>
        settings.getByRole('button', { name: '停止', exact: true }).click(),
      );
      expect(stop.status(), 'stop the workspace').toBe(200);
      await expect(settings.getByText('已停止', { exact: true }).first()).toBeVisible();
      expect(await getWorkspace()).toMatchObject({
        id: started.id,
        workloadId: started.workloadId,
        desiredState: 'stopped',
        observedState: 'stopped',
      });
      await expect.poll(() => initial.closed).toBe(true);
      await verifyFileBytes();
      // System Settings is the top window; close it before closing the terminal
      // and reopen it for the restart, so each close targets the active window.
      await closeApp(settings);
      await closeApp(terminal);

      const settingsForStart = await openApp(page, '系统设置');
      await settingsForStart.getByRole('button', { name: '容器', exact: true }).click();
      const start = await submitFromBrowser(page, `${workspacePath}/start`, () =>
        settingsForStart.getByRole('button', { name: '启动', exact: true }).click(),
      );
      expect(start.status(), 'restart the workspace').toBe(200);
      await expect(settingsForStart.getByText('运行中', { exact: true }).first()).toBeVisible();
      const restarted = await getWorkspace();
      expect(restarted).toMatchObject({
        id: started.id,
        workloadId: started.workloadId,
        desiredState: 'running',
        observedState: 'ready',
        volumeId: started.volumeId,
      });
      expect(restarted.generation).toBeGreaterThan(started.generation);
      await closeApp(settingsForStart);
    });

    await test.step('verify the new Linux workload reads the same volume', async () => {
      await openApp(page, '终端');
      await expect(terminal.getByText('已连接', { exact: true })).toBeVisible();
      expect(sessions).toHaveLength(2);
      const restarted = sessions[1];
      expect(restarted.path).toContain(`${workspacePath}/terminal-sessions/`);
      expect(restarted.path).not.toBe(initial.path);
      await enterCommand(page, terminal, `cat '${filePath}' && ${printIncarnation}`);
      await expect.poll(() => restarted.output.replaceAll('\r', '')).toMatch(incarnation);
      expect(restarted.output.replaceAll('\r', '').split('\n')).toContain(content);
      const startedAt = incarnation.exec(initial.output.replaceAll('\r', ''))?.[1];
      const restartedAt = incarnation.exec(restarted.output.replaceAll('\r', ''))?.[1];
      expect(Number(restartedAt)).toBeGreaterThan(Number(startedAt));
      await verifyFileBytes();
      await verifyFilePreview();
      await closeApp(terminal);
    });

    await test.step('serve a container port through an isolated authorised origin', async () => {
      await openApp(page, '终端');
      await expect(terminal.getByText('已连接', { exact: true })).toBeVisible();
      expect(sessions).toHaveLength(3);
      const webSession = sessions[2];
      const html = `<p id="deos-web-marker">${webMarker}</p>`;
      const startServer = [
        `printf '%s' '${html}' > '/workspace/${webFileName}'`,
        `printf '%s\\n' '#!/bin/sh' 'printf "HTTP/1.0 200 OK\\r\\nContent-Type: text/html\\r\\n\\r\\n"' "cat '/workspace/${webFileName}'" > '/workspace/${webScriptName}'`,
        `chmod +x '/workspace/${webScriptName}'`,
        `(socat TCP-LISTEN:8080,fork,reuseaddr SYSTEM:/workspace/${webScriptName} >/tmp/deos-web.log 2>&1 &)`,
        `for i in $(seq 1 50); do wget -qO- 'http://127.0.0.1:8080/${webFileName}' >/dev/null 2>&1 && break; sleep 0.1; done`,
        `printf '\\nDEOS_WEB_%s=%s\\n' '${runId}' "$(wget -qO- 'http://127.0.0.1:8080/${webFileName}' | grep -c '${webMarker}')"`,
      ].join(' && ');
      await enterCommand(page, terminal, startServer);
      await expect
        .poll(() => webSession.output.replaceAll('\r', ''))
        .toContain(`DEOS_WEB_${runId}=1`);

      const register = await page.request.post(`${workspacePath}/web-apps`, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        data: { port: 8080, label: 'e2e' },
      });
      expect(register.status(), 'register the container port').toBe(201);

      const unregistered = await page.request.post(`${workspacePath}/web-sessions`, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        data: { port: 8081 },
      });
      expect(unregistered.status(), 'unregistered port is rejected').toBe(404);

      const created = await page.request.post(`${workspacePath}/web-sessions`, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        data: { port: 8080 },
      });
      expect(created.status(), 'create a one-time web entry').toBe(201);
      const webEntry = (await created.json()) as {
        origin: string;
        entryUrl: string;
        generation: number;
        expiresAt: string;
      };
      expect(webEntry.origin).toMatch(/^http:\/\/ws-[0-9a-f-]+\.localhost:\d+$/);
      expect(new URL(webEntry.origin).host).not.toBe(new URL(page.url()).host);

      const appPage = await page.context().newPage();
      await appPage.goto(webEntry.entryUrl);
      await appPage.goto(`${webEntry.origin}/${webFileName}`);
      await expect(appPage.locator('#deos-web-marker')).toHaveText(webMarker);
      expect(new URL(appPage.url()).origin).toBe(webEntry.origin);
      const appCookies = await page.context().cookies(webEntry.origin);
      const webCookie = appCookies.find((cookie) => cookie.name === 'deos_web_session');
      expect(webCookie, 'bind the entry cookie to the app origin').toBeTruthy();
      expect(webCookie?.httpOnly, 'keep the entry cookie HttpOnly').toBe(true);
      expect(webCookie?.domain, 'scope the entry cookie to the session host').toBe(
        new URL(webEntry.origin).hostname,
      );
      expect(appCookies.every((cookie) => !cookie.domain.includes('127.0.0.1'))).toBe(true);
      const desktopCookies = await page.context().cookies(page.url());
      expect(
        desktopCookies.some((cookie) => cookie.name === 'deos_web_session'),
        'do not share the entry cookie with the desktop origin',
      ).toBe(false);

      const replayPage = await page.context().newPage();
      await replayPage.goto(webEntry.entryUrl);
      await expect(replayPage.getByText(/ticket is invalid or expired/)).toBeVisible();
      await replayPage.close();

      const anonymous = await browser.newContext();
      try {
        const anonymousPage = await anonymous.newPage();
        await anonymousPage.goto(`${webEntry.origin}/`);
        await expect(anonymousPage.getByText(/workspace web session required/)).toBeVisible();
      } finally {
        await anonymous.close();
      }
      await appPage.close();
      await closeApp(terminal);
    });
  } finally {
    if (cleanupPath) {
      const [deleted, stopped] = await Promise.allSettled([
        attemptedWrite
          ? page.request
              .delete(`${cleanupPath}/files?${query}`, { headers })
              .then((response) => response.status())
          : null,
        page.request.post(`${cleanupPath}/stop`, { headers }).then(async (response) => ({
          status: response.status(),
          state: response.ok() ? ((await response.json()) as ApiWorkspace).observedState : null,
        })),
      ]);
      // Report cleanup separately so a cleanup failure cannot replace the original assertion.
      if (attemptedWrite) {
        expect
          .soft([204, 404], 'remove the test file')
          .toContain('value' in deleted ? deleted.value : null);
      }
      if (cleanupPath) {
        const webRemoved = await page.request
          .delete(`${cleanupPath}/files?path=${encodeURIComponent(webFileName)}`, { headers })
          .then((response) => response.status())
          .catch(() => null);
        expect.soft([204, 404], 'remove the web test file').toContain(webRemoved);
        const scriptRemoved = await page.request
          .delete(`${cleanupPath}/files?path=${encodeURIComponent(webScriptName)}`, { headers })
          .then((response) => response.status())
          .catch(() => null);
        expect.soft([204, 404], 'remove the web helper script').toContain(scriptRemoved);
      }
      expect.soft('value' in stopped ? stopped.value : null, 'leave the fixture stopped').toEqual({
        status: 200,
        state: 'stopped',
      });
    }
  }
});
