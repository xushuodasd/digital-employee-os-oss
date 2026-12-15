import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

test('creates and controls only the personal container, retaining observed state on failure', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  const path = `**/v1/orgs/${demoUser.orgId}/workspaces`;
  const personal = { id: 'own', kind: 'personal', observedState: 'stopped' };
  const team = { id: 'shared', kind: 'team', observedState: 'ready' };
  const items = [team];
  let starts = 0;
  await page.route(path, async (route) => {
    if (route.request().method() === 'POST') {
      items.push(personal);
      await route.fulfill({ json: personal });
    } else {
      await route.fulfill({ json: { items } });
    }
  });
  await page.route(`${path}/own/start`, async (route) => {
    starts += 1;
    if (starts === 1) {
      await route.fulfill({ status: 503, json: { code: 'NODE_UNAVAILABLE' } });
      return;
    }
    personal.observedState = 'ready';
    await route.fulfill({ json: personal });
  });
  await page.route(`${path}/own/stop`, async (route) => {
    personal.observedState = 'stopped';
    await route.fulfill({ json: personal });
  });
  await page.goto('/console/os-system');
  const teamCard = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: '团队容器' }) });
  await expect(teamCard.getByRole('button')).toHaveCount(0);
  await page.getByRole('button', { name: '启动个人容器' }).click();
  await expect(page.getByRole('alert')).toContainText('重试');
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: '个人容器' }) });
  await expect(card.getByRole('button', { name: '停止' })).toBeDisabled();
  await card.getByRole('button', { name: '启动' }).click();
  await expect(card.getByRole('button', { name: '启动' })).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await card.getByRole('button', { name: '停止' }).click();
  await expect(card.getByRole('button', { name: '停止' })).toBeDisabled();
  expect(starts).toBe(2);
  expect(items).toHaveLength(2);
});

test('keeps every mobile desktop shortcut below the greeting at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');
  const icons = page.getByRole('navigation', { name: '桌面快捷方式' }).getByRole('button');
  await expect(icons.first()).toBeVisible();
  const greeting = await page.locator('.desktop-greeting').boundingBox();
  if (!greeting) throw new Error('Mobile desktop greeting is missing');
  for (const icon of await icons.all()) {
    const bounds = await icon.boundingBox();
    if (!bounds) throw new Error('Mobile desktop shortcut is missing');
    expect(bounds.y).toBeGreaterThanOrEqual(greeting.y + greeting.height);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  }
});
