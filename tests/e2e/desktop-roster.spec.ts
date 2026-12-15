import { expect, test } from '@playwright/test';
import { mockControlPlane, seedSession } from './api-mock';

test('shows on-duty digital employees and opens the agent from a row', async ({ page }) => {
  await mockControlPlane(page);
  await seedSession(page);
  await page.goto('/console/os');

  const roster = page.getByRole('region', { name: '在岗数字员工' });
  await expect(roster).toBeVisible();
  await expect(roster.getByText('标讯监控员')).toBeVisible();

  await roster.getByRole('button', { name: /标讯监控员/ }).click();

  await expect(page.getByRole('dialog', { name: '七曜巡星' })).toBeVisible();
});
