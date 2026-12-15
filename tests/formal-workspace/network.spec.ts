import { expect, test } from '@playwright/test';
import type { ApiWorkspace, LoginResult } from '../../apps/shell/src/api/client';

test('isolates workspace egress and allows only the configured probe', async ({ page }) => {
  const probe = process.env.DEOS_WORKSPACE_E2E_EGRESS_PROBE;
  const nodeAddr = process.env.DEOS_WORKSPACE_E2E_NODE_ADDR;
  test.skip(!probe, 'set DEOS_WORKSPACE_E2E_EGRESS_PROBE to the allowed probe URL');

  let output = '';
  page.on('websocket', (socket) => {
    if (!/\/terminal-sessions\/[^/]+\/ws$/.test(new URL(socket.url()).pathname)) return;
    socket.on('framereceived', ({ payload }) => {
      if (Buffer.isBuffer(payload)) output += payload.toString('utf8');
    });
  });

  await page.goto('/console/os');
  await page.getByLabel('邮箱').fill(process.env.DEOS_WORKSPACE_E2E_EMAIL!);
  await page.getByLabel('密码').fill(process.env.DEOS_WORKSPACE_E2E_PASSWORD!);
  const [login] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/v1/auth/login',
    ),
    page.getByRole('button', { name: '登录', exact: true }).click(),
  ]);
  expect(login.status()).toBe(200);
  const { token, user } = (await login.json()) as LoginResult;
  const headers = { Authorization: `Bearer ${token}` };
  const workspacesPath = `/v1/orgs/${encodeURIComponent(user.orgId)}/workspaces`;
  const ensured = await page.request.post(workspacesPath, { headers });
  const workspace = (await ensured.json()) as ApiWorkspace;
  const workspacePath = `${workspacesPath}/${workspace.id}`;
  const start = await page.request.post(`${workspacePath}/start`, { headers });
  expect(start.status()).toBe(200);
  await expect
    .poll(async () => {
      const response = await page.request.get(workspacePath, { headers });
      return ((await response.json()) as ApiWorkspace).observedState;
    })
    .toBe('ready');

  await page
    .getByRole('navigation', { name: '桌面快捷方式' })
    .getByRole('button', { name: '打开终端', exact: true })
    .press('Enter');
  const terminal = page.getByRole('dialog', { name: '终端', exact: true });
  await expect(terminal.getByText('已连接', { exact: true })).toBeVisible();
  const input = terminal.locator('.xterm-helper-textarea');
  const run = async (command: string) => {
    await input.focus();
    await page.keyboard.insertText(command);
    await page.keyboard.press('Enter');
  };
  const expectOutput = async (marker: string) => {
    await expect.poll(() => output.replaceAll('\r', '')).toContain(marker);
  };

  await run(`printf '\\nROUTE=%s\\n' "$(ip route | grep -c '^default')"`);
  await expectOutput('ROUTE=1');

  await run(`printf '\\nALLOWED=%s\\n' "$(wget -qO- -T 3 '${probe}' | grep -c PROBE_OK)"`);
  await expectOutput('ALLOWED=1');

  await run(
    `printf '\\nDENIED=%s\\n' "$(wget -qO- -T 3 http://1.1.1.1:9090/ >/dev/null 2>&1; echo $?)"`,
  );
  await expect.poll(() => output.replaceAll('\r', '')).toMatch(/DENIED=[1-9]/);

  if (nodeAddr) {
    await run(
      `printf '\\nNODEDENIED=%s\\n' "$(wget -qO- -T 3 'http://${nodeAddr}/readyz' >/dev/null 2>&1; echo $?)"`,
    );
    await expect.poll(() => output.replaceAll('\r', '')).toMatch(/NODEDENIED=[1-9]/);
  }

  await page.request.post(`${workspacePath}/stop`, { headers });
});
