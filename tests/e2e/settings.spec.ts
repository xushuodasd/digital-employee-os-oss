import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const DESKTOP_KEY = `deos.desktop.v2:${encodeURIComponent(demoUser.orgId)}:${encodeURIComponent(demoUser.id)}`;

async function openSettings(page: import('@playwright/test').Page) {
  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开系统设置' }).dblclick();
  const app = page.getByRole('dialog', { name: '系统设置' });
  await expect(app).toBeVisible();
  return app;
}

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockControlPlane(page);
  await page.route(`**/v1/orgs/${demoUser.orgId}/notifications*`, (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await seedSession(page);
});

test('groups settings and applies notification preferences', async ({ page }) => {
  const app = await openSettings(page);

  for (const group of ['个性化', '辅助功能', '工作区', '关于']) {
    await expect(app.getByRole('group', { name: group })).toBeVisible();
  }

  await app.getByRole('button', { name: '通知' }).click();
  const notifications = page.getByRole('region', { name: '通知设置' });
  const desktops = notifications.getByRole('switch', { name: '桌面通知' });
  await expect(desktops).toBeChecked();
  await desktops.click();
  await expect(desktops).not.toBeChecked();

  const dnd = notifications.getByRole('switch', { name: '免打扰' });
  await expect(dnd).not.toBeChecked();
  await dnd.click();
  await expect(dnd).toBeChecked();

  await expect
    .poll(async () =>
      page.evaluate((key) => {
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { notifyEnabled?: boolean; dndEnabled?: boolean };
        return [parsed.notifyEnabled, parsed.dndEnabled];
      }, DESKTOP_KEY),
    )
    .toEqual([false, true]);
});

test('applies reduced motion and copies diagnostics without the session token', async ({
  page,
}) => {
  const app = await openSettings(page);

  await app.getByRole('button', { name: '无障碍' }).click();
  const reduced = page.getByRole('switch', { name: '减少动态效果' });
  await expect(reduced).not.toBeChecked();
  await reduced.click();
  await expect(reduced).toBeChecked();
  await expect(page.locator('.desktop')).toHaveAttribute('data-motion', 'reduce');

  await app.getByRole('button', { name: '关于与诊断' }).click();
  const about = page.getByRole('region', { name: '关于与诊断' });
  await expect(about.getByText('七曜数字员工 OS')).toBeVisible();
  await expect(about.getByText('构建提交')).toBeVisible();
  await about.getByRole('button', { name: '复制诊断信息' }).click();
  await expect(about.getByText('已复制诊断信息')).toBeVisible();

  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('七曜数字员工 OS');
  expect(copied).toContain('构建提交');
  expect(copied).not.toContain('e2e-token');
});

test('switches the desktop to light from appearance settings without a focus ring', async ({
  page,
}) => {
  const app = await openSettings(page);
  const desktop = page.locator('.desktop');
  const group = app.getByRole('group', { name: '颜色模式' });
  const light = group.getByRole('button', { name: '浅色' });
  const dark = group.getByRole('button', { name: '深色' });

  await expect(desktop).toHaveAttribute('data-theme', 'dark');
  await light.click();
  await expect(desktop).toHaveAttribute('data-theme', 'light');
  await expect(app).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  await dark.focus();
  await page.keyboard.press('Enter');
  await expect(desktop).toHaveAttribute('data-theme', 'dark');
  await expect(dark).toHaveCSS('outline-style', 'none');

  const containerRings = await page.evaluate(() => {
    const read = (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) return null;
      el.focus();
      return {
        focusVisible: el.matches(':focus-visible'),
        outline: getComputedStyle(el).outlineStyle,
      };
    };
    return { content: read('.window-content'), pane: read('[data-settings-pane]') };
  });
  expect(containerRings).toEqual({
    content: { focusVisible: true, outline: 'none' },
    pane: { focusVisible: true, outline: 'none' },
  });
});

test('closes every window from the desktop context menu', async ({ page }) => {
  await page.goto('/console/os');
  await page.getByRole('button', { name: '打开系统设置' }).dblclick();
  await expect(page.getByRole('dialog', { name: '系统设置' })).toBeVisible();

  await page.locator('.wallpaper').dispatchEvent('contextmenu', { clientX: 120, clientY: 200 });
  const menu = page.getByRole('menu', { name: '桌面菜单' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: '关闭全部窗口' }).click();

  await expect(page.getByRole('dialog', { name: '系统设置' })).toHaveCount(0);
  await expect(
    page.getByRole('navigation', { name: '任务栏' }).locator('.taskbar-app'),
  ).toHaveCount(0);
});
