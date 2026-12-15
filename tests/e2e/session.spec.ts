import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession, SESSION_KEY, viewerUser } from './api-mock';

test('signs in with the demo owner account and shows the minimal desktop', async ({ page }) => {
  await mockControlPlane(page);
  await page.goto('/console/os');

  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
  await page.getByLabel('邮箱').fill('demo@deos.local');
  await page.getByLabel('密码').fill('demo1234');
  await page.getByRole('button', { name: '登录' }).click();

  await expect(page.locator('.dock-launchpad')).toBeVisible();
  await page.locator('.dock-launchpad').click({ force: true });
  const launchpad = page.getByRole('region', { name: '启动台' });
  await expect(launchpad.getByRole('button', { name: /^应用市场 / })).toBeVisible();
  await expect(launchpad.getByRole('button', { name: /^文件 / })).toBeVisible();
  await expect(launchpad.getByRole('button', { name: /^系统设置 / })).toBeVisible();
  await expect(launchpad.getByRole('button', { name: /^终端 / })).toBeVisible();
  await expect(launchpad.getByRole('button', { name: /^七曜巡星 / })).toBeVisible();
  await expect(launchpad.getByRole('button', { name: /标讯雷达|审批中心|Copilot/ })).toHaveCount(0);
});

test('opens a desktop shortcut on double click', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  await expect(page.locator('.desktop-surface')).toBeVisible();
  await page.getByRole('button', { name: '打开系统设置' }).dblclick();
  await expect(page.getByRole('dialog', { name: '系统设置' })).toBeVisible();
});

test('keeps an open app and the taskbar in reach on a phone', async ({ page }) => {
  const viewport = { width: 375, height: 812 };
  await page.setViewportSize(viewport);
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  await expect(taskbar.locator('.taskbar-app')).toHaveCount(0);
  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .getByRole('region', { name: '启动台' })
    .getByRole('button', { name: /^系统设置 / })
    .click();

  const app = page.getByRole('dialog', { name: '系统设置' });
  await expect(app).toBeVisible();
  await expect(taskbar.locator('.taskbar-app')).toHaveCount(1);
  await expect(app.getByRole('button', { name: '关闭' })).toBeVisible();
  await expect(app.getByRole('button', { name: '最小化' })).toBeVisible();
  await expect(app.getByRole('button', { name: '最大化' })).toBeVisible();

  const appBounds = await app.boundingBox();
  const taskbarBounds = await taskbar.boundingBox();
  expect(appBounds).not.toBeNull();
  expect(taskbarBounds).not.toBeNull();
  if (!appBounds || !taskbarBounds) throw new Error('Unable to measure app and taskbar');
  expect(appBounds.x).toBeGreaterThanOrEqual(0);
  expect(appBounds.x + appBounds.width).toBeLessThanOrEqual(viewport.width);
  expect(appBounds.y + appBounds.height).toBeLessThanOrEqual(taskbarBounds.y);
});

test('refits an already open window as the viewport narrows and restores its wide geometry', async ({
  page,
}) => {
  const wide = { width: 1440, height: 900 };
  const narrow = { width: 390, height: 675 };
  await page.setViewportSize(wide);
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开系统设置' }).dblclick();

  const app = page.getByRole('dialog', { name: '系统设置' });
  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  await expect(app).toBeVisible();
  const before = await app.boundingBox();
  expect(before?.width).toBeGreaterThan(narrow.width);
  await page.setViewportSize(narrow);

  await expect
    .poll(async () => {
      const bounds = await app.boundingBox();
      const dock = await taskbar.boundingBox();
      return Boolean(
        bounds &&
        dock &&
        bounds.x + bounds.width <= narrow.width &&
        bounds.y + bounds.height <= dock.y,
      );
    })
    .toBe(true);
  await expect(app.getByLabel('关闭')).toBeVisible();

  await page.setViewportSize(wide);
  await expect.poll(async () => (await app.boundingBox())?.width).toBe(before?.width);
});

test('lists only running apps in the taskbar', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  await expect(taskbar.locator('.taskbar-app')).toHaveCount(0);

  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .getByRole('region', { name: '启动台' })
    .getByRole('button', { name: /^系统设置 / })
    .click();
  const app = page.getByRole('dialog', { name: '系统设置' });
  await expect(app).toBeVisible();
  await expect(taskbar.locator('.taskbar-app')).toHaveCount(1);

  await app.getByRole('button', { name: '最小化' }).click();
  await expect(app).toBeHidden();
  await taskbar.getByRole('button', { name: '系统设置' }).click();
  await expect(app).toBeVisible();
});

test('rejects a wrong password', async ({ page }) => {
  await mockControlPlane(page);
  await page.goto('/console/os');

  await page.getByLabel('邮箱').fill('demo@deos.local');
  await page.getByLabel('密码').fill('wrong-password');
  await page.getByRole('button', { name: '登录' }).click();

  await expect(page.getByRole('alert')).toContainText('邮箱或密码不正确');
  await expect(page.locator('.dock')).toHaveCount(0);
});

test('restores a stored session after reload', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  await expect(page.locator('.dock-launchpad')).toBeVisible();
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), SESSION_KEY);
  expect(stored).toContain('e2e-token');

  await page.reload();
  await expect(page.locator('.dock-launchpad')).toBeVisible();
});

test('does not offer removed apps in the app store', async ({ page }) => {
  await mockControlPlane(page, { installed: ['app-store'] });
  await seedSession(page);
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .locator('.launchpad')
    .getByRole('button', { name: /应用市场/ })
    .click();

  const store = page.getByRole('dialog', { name: '应用市场' });
  await expect(store.getByRole('heading', { name: '应用市场', level: 2 })).toBeVisible();
  await expect(store.getByRole('button', { name: /审批中心|标讯雷达|对话 Copilot/ })).toHaveCount(
    0,
  );
});

test('viewer still opens the app store without removed apps', async ({ page }) => {
  await mockControlPlane(page, {
    user: viewerUser,
    installed: ['app-store'],
  });
  await seedSession(page, viewerUser);
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .locator('.launchpad')
    .getByRole('button', { name: /应用市场/ })
    .click();

  const store = page.getByRole('dialog', { name: '应用市场' });
  await expect(store).toBeVisible();
  await expect(store.getByRole('button', { name: /审批中心|标讯雷达/ })).toHaveCount(0);
});

test('shows identity and recent audit in the account menu', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  await page.getByRole('button', { name: '账户菜单' }).click();
  const menu = page.getByRole('region', { name: '账户菜单' });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText(demoUser.displayName);
  await expect(menu).toContainText('最近审计');
  await expect(menu).toContainText('安装应用');
  await expect(menu).toContainText('应用 · app-store');
});

test('keeps the filtered audit when the initial response arrives later', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  let releaseInitial!: () => void;
  const initialGate = new Promise<void>((resolve) => (releaseInitial = resolve));
  const initialRequest = (url: URL) =>
    /^\/v1\/orgs\/[^/]+\/audit$/.test(url.pathname) && !url.searchParams.has('action');
  await page.route(initialRequest, async (route) => {
    await initialGate;
    await route.fulfill({
      json: {
        limit: 20,
        offset: 0,
        items: [
          {
            id: 2,
            action: 'app.uninstall',
            resourceType: 'app',
            resourceId: 'retired-app',
            traceId: 'audit-initial',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    });
  });

  await page.goto('/console/os');
  await page.getByRole('button', { name: '账户菜单' }).click();
  const menu = page.getByRole('region', { name: '账户菜单' });
  await expect(menu.getByText('加载中…')).toBeVisible();
  await menu.getByText('最近审计').click();
  const action = menu.getByLabel('按动作筛选审计');
  await action.selectOption('app.install');
  await menu.getByRole('button', { name: '筛选', exact: true }).click();
  const rows = menu.locator('.account-audit li');
  await expect(rows).toHaveText([/安装应用.*应用 · app-store/]);

  const lateResponse = page.waitForResponse((response) => initialRequest(new URL(response.url())));
  releaseInitial();
  await (await lateResponse).finished();
  // Let the page process the response and paint any resulting update.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(action).toHaveValue('app.install');
  await expect(rows).toHaveText([/安装应用.*应用 · app-store/]);
});

test('keeps the applied audit filter across errors and account menu reopen', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  let failFilteredRequest = true;
  await page.route(/\/v1\/orgs\/[^/]+\/audit\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.get('action') !== 'app.uninstall') {
      await route.fallback();
      return;
    }

    if (failFilteredRequest) {
      await route.fulfill({ status: 500, json: { message: 'Audit backend unavailable' } });
      return;
    }

    await route.fulfill({
      json: {
        limit: 20,
        offset: 0,
        action: 'app.uninstall',
        items: [
          {
            id: 2,
            action: 'app.uninstall',
            resourceType: 'app',
            resourceId: 'retired-app',
            traceId: 'audit-uninstall',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
      },
    });
  });

  await page.goto('/console/os');
  const menu = page.getByRole('region', { name: '账户菜单' });
  const openMenu = async () => {
    await page.getByRole('button', { name: '账户菜单' }).click();
    await menu.getByText('最近审计').click();
  };
  await openMenu();
  await expect(menu.getByText('应用 · app-store')).toBeVisible();

  const action = menu.getByLabel('按动作筛选审计');
  await action.selectOption('app.uninstall');
  await menu.getByRole('button', { name: '筛选', exact: true }).click();
  await expect(menu.getByText(/审计加载失败.*Audit backend unavailable/)).toBeVisible();
  await expect(menu.getByText('应用 · app-store')).toHaveCount(0);

  await page.locator('.popover-backdrop').click({ position: { x: 10, y: 10 } });
  failFilteredRequest = false;
  await openMenu();
  await expect(action).toHaveValue('app.uninstall');
  await expect(menu.getByText('应用 · retired-app')).toBeVisible();

  await menu.getByRole('button', { name: '重置', exact: true }).click();
  await expect(action).toHaveValue('');
  await expect(menu.getByText('应用 · app-store')).toBeVisible();
});

test('signs out from the account menu', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  await page.getByRole('button', { name: '账户菜单' }).click();
  await page.getByRole('button', { name: '退出登录' }).click();

  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
  const stored = await page.evaluate((key) => window.localStorage.getItem(key), SESSION_KEY);
  expect(stored).toBeNull();
});

test('returns to login when the stored session is rejected', async ({ page }) => {
  await mockControlPlane(page, { meUnauthorized: true });
  await seedSession(page);
  await page.goto('/console/os');

  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('登录已过期');
});
