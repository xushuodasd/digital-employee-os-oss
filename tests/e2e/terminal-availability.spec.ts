import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

for (const [code, message] of [
  ['TERMINAL_DISABLED', '管理员已停用工作区终端。'],
  ['NODE_UNAVAILABLE', '工作区服务暂不可用，请稍后重新打开终端。'],
]) {
  test(`displays the terminal session failure for ${code}`, async ({ page }) => {
    await mockControlPlane(page);
    await seedSession(page);
    const workspaces = `**/v1/orgs/${demoUser.orgId}/workspaces`;
    const workspace = { id: 'test-personal', kind: 'personal', observedState: 'ready' };
    await page.route(workspaces, (route) => route.fulfill({ json: workspace }));
    await page.route(`${workspaces}/test-personal/start`, (route) =>
      route.fulfill({ json: workspace }),
    );
    await page.route(`${workspaces}/test-personal/terminal-sessions`, (route) =>
      route.fulfill({ status: 503, json: { code } }),
    );
    await page.goto('/console/os');
    await page.getByRole('button', { name: '打开终端', exact: true }).dblclick();
    await expect(page.locator('.system-terminal-formal__status')).toHaveText(message);
  });
}
