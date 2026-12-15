import { expect, test, type Page } from '@playwright/test';
import { mockControlPlane, seedSession } from './api-mock';

async function openRemoteDemo(page: Page) {
  await mockControlPlane(page, { installed: ['app-store'] });
  await seedSession(page);
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .locator('.launchpad')
    .getByRole('button', { name: /应用市场/ })
    .click();

  const store = page.getByRole('dialog', { name: '应用市场' });
  await store.getByRole('button', { name: /^远程演示/ }).click();
  await expect(store.getByRole('heading', { name: '远程演示' })).toBeVisible();
  await store.getByRole('button', { name: '安装', exact: true }).click();
  await store.getByRole('button', { name: /^打开$/ }).click();
  return page.getByRole('dialog', { name: '远程演示' });
}

test('returns from an app detail to the catalog', async ({ page }) => {
  await mockControlPlane(page, { installed: ['app-store'] });
  await seedSession(page);
  await page.goto('/console/os');

  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .locator('.launchpad')
    .getByRole('button', { name: /应用市场/ })
    .click();

  const store = page.getByRole('dialog', { name: '应用市场' });
  const search = store.getByRole('textbox', { name: '搜索应用' });
  await search.fill('远程');
  const card = store.getByRole('button', { name: /^远程演示/ });
  await card.click();
  await expect(store.getByRole('heading', { name: '远程演示' })).toBeVisible();

  await store.getByRole('button', { name: '返回应用市场' }).click();
  await expect(store.getByRole('heading', { name: '应用市场', level: 2 })).toBeVisible();
  await expect(search).toHaveValue('远程');
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await expect(store.getByRole('heading', { name: '远程演示' })).toHaveCount(0);
});

test('installs and runs a remote app in a sandbox', async ({ page }) => {
  const app = await openRemoteDemo(page);
  await expect(app).toBeVisible();

  const frameElement = app.locator('iframe');
  await expect(frameElement).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
  await expect(frameElement).toHaveAttribute('allow', '');
  await expect(frameElement).toHaveAttribute('referrerpolicy', 'no-referrer');

  const frame = app.frameLocator('iframe');
  await expect(frame.getByText('已连接宿主')).toBeVisible();
  await expect(frame.getByText('授权：host.notify、host.close')).toBeVisible();

  await frame.getByRole('button', { name: '尝试读取父页面' }).click();
  await expect(frame.getByText(/父页面 DOM：已阻止/)).toBeVisible();
  await expect(frame.getByText(/父页面存储：已阻止/)).toBeVisible();

  await frame.getByRole('button', { name: '发送通知' }).click();
  await expect(frame.getByText('通知已发送')).toBeVisible();

  await page.getByRole('button', { name: '通知' }).click();
  const center = page.getByRole('region', { name: '通知中心' });
  await expect(center).toContainText('来自跨来源沙箱应用的通知');
});

test('refuses messages from an origin the app navigates to', async ({ page, request }) => {
  expect((await request.get('http://127.0.0.1:4175/healthz')).ok()).toBeTruthy();
  const app = await openRemoteDemo(page);
  const frame = app.frameLocator('iframe');
  await expect(frame.getByText('已连接宿主')).toBeVisible();

  await app.locator('iframe').evaluate((element) => {
    (element as HTMLIFrameElement).src = 'http://127.0.0.1:4175/';
  });

  // 宿主不再接受新来源的 ready/请求，握手超时后展示错误状态。
  await expect(app.getByRole('alert')).toContainText('未完成握手', { timeout: 10_000 });

  await page.getByRole('button', { name: '通知' }).click();
  await expect(page.getByRole('region', { name: '通知中心' })).not.toContainText('恶意来源');
});
