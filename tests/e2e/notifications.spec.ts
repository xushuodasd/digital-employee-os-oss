import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const DESKTOP_KEY = `deos.desktop.v2:${encodeURIComponent(demoUser.orgId)}:${encodeURIComponent(demoUser.id)}`;

const unreadNotification = {
  id: '00000000-0000-0000-0000-0000000000aa',
  orgId: demoUser.orgId,
  userId: demoUser.id,
  title: '每日简报已生成',
  body: '政策与情报员工已完成今天的简报。',
  read: false,
  createdAt: '2026-12-07T00:00:00Z',
};

async function mockNotifications(page: import('@playwright/test').Page) {
  await page.route(/\/v1\/orgs\/[^/]+\/notifications\?/, (route) =>
    route.fulfill({ json: { items: [unreadNotification] } }),
  );
  await page.route(`**/v1/orgs/${demoUser.orgId}/notifications/read`, (route) =>
    route.fulfill({ json: { marked: 1 } }),
  );
}

async function seedDesktopPreferences(
  page: import('@playwright/test').Page,
  preferences: { welcomeSeen?: boolean; dndEnabled?: boolean },
) {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, JSON.stringify({ version: 1, ...value }));
    },
    { key: DESKTOP_KEY, value: preferences },
  );
}

test('shows server unread notifications on the taskbar and clears them when read', async ({
  page,
}) => {
  await mockControlPlane(page);
  await mockNotifications(page);
  await seedSession(page);
  await seedDesktopPreferences(page, { welcomeSeen: true });
  await page.goto('/console/os');

  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  const bell = taskbar.getByRole('button', { name: '通知' });
  await expect(bell.locator('.notification-count')).toHaveText('1');

  await bell.click();
  const drawer = page.getByRole('region', { name: '通知中心' });
  await expect(drawer.getByText('每日简报已生成')).toBeVisible();
  await drawer.getByRole('button', { name: '全部已读' }).click();

  await expect(bell.locator('.notification-count')).toHaveCount(0);
});

test('loads older pages with the cursor and marks one notification read', async ({ page }) => {
  await mockControlPlane(page);
  const newer = {
    ...unreadNotification,
    id: '00000000-0000-0000-0000-0000000000ab',
    title: '较新的通知',
  };
  const older = {
    ...unreadNotification,
    id: '00000000-0000-0000-0000-0000000000ac',
    title: '较早的通知',
  };
  const readBodies: string[] = [];

  await page.route(/\/v1\/orgs\/[^/]+\/notifications\?/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    return route.fulfill({
      json: cursor === newer.id ? { items: [older] } : { items: [newer], nextCursor: newer.id },
    });
  });
  await page.route(`**/v1/orgs/${demoUser.orgId}/notifications/read`, (route) => {
    readBodies.push(route.request().postData() ?? '');
    return route.fulfill({ json: { marked: 1 } });
  });
  await seedSession(page);
  await seedDesktopPreferences(page, { welcomeSeen: true });
  await page.goto('/console/os');

  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  const bell = taskbar.getByRole('button', { name: '通知' });
  await bell.click();
  const drawer = page.getByRole('region', { name: '通知中心' });
  await expect(drawer.getByText('较新的通知')).toBeVisible();

  await drawer.getByRole('button', { name: '加载更多' }).click();
  await expect(drawer.getByText('较早的通知')).toBeVisible();
  await expect(drawer.getByRole('button', { name: '加载更多' })).toHaveCount(0);
  await expect(bell.locator('.notification-count')).toHaveText('2');

  await drawer.getByRole('button', { name: '标为已读：较新的通知' }).click();
  await expect(drawer.getByRole('button', { name: '标为已读：较新的通知' })).toHaveCount(0);
  await expect(bell.locator('.notification-count')).toHaveText('1');
  expect(readBodies.map((body) => JSON.parse(body))).toEqual([{ ids: [newer.id] }]);
});

test('hides the unread badge while do not disturb is on', async ({ page }) => {
  await mockControlPlane(page);
  await mockNotifications(page);
  await seedSession(page);
  await seedDesktopPreferences(page, { welcomeSeen: true, dndEnabled: true });
  await page.goto('/console/os');

  const taskbar = page.getByRole('navigation', { name: '任务栏' });
  const bell = taskbar.getByRole('button', { name: '通知' });
  await expect(bell).toBeVisible();
  await bell.click();
  const drawer = page.getByRole('region', { name: '通知中心' });
  await expect(drawer.getByText('每日简报已生成')).toBeVisible();
  await page.locator('.popover-backdrop').click({ position: { x: 10, y: 10 } });
  await expect(drawer).toBeHidden();

  await expect(taskbar.locator('.notification-count')).toHaveCount(0);
});
