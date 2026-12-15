import { expect, test } from '@playwright/test';
import { mockControlPlane, seedSession } from './api-mock';

test('shows the three first-run entries as one quiet row', async ({ page }) => {
  await mockControlPlane(page, {
    additionalApps: [
      {
        id: 'official-meeting',
        name: 'AI 会议纪要',
        version: '1.0.0',
        type: 'native',
        category: 'ai',
        entry: 'apps/official-meeting',
        icon: '/icons/app-store.svg',
        permissions: [],
        distribution: 'builtin',
        plan: 'free',
      },
      {
        id: 'official-policy-intelligence',
        name: '政策、情报员工',
        version: '1.0.0',
        type: 'native',
        category: 'ai',
        entry: 'apps/official-policy-intelligence',
        icon: '/icons/app-store.svg',
        permissions: [],
        distribution: 'builtin',
        plan: 'free',
      },
      {
        id: 'official-quote',
        name: '方案报价生成器',
        version: '1.0.0',
        type: 'native',
        category: 'ai',
        entry: 'apps/official-quote',
        icon: '/icons/app-store.svg',
        permissions: [],
        distribution: 'builtin',
        plan: 'free',
      },
    ],
  });
  await seedSession(page);
  await page.goto('/console/os');

  const region = page.getByRole('region', { name: '首次使用推荐' });
  await expect(region).toBeVisible();
  await expect(region.getByText('开始')).toBeVisible();

  const buttons = region.getByRole('button');
  await expect(buttons).toHaveCount(3);
  await expect(buttons.first().locator('svg')).toHaveAttribute('stroke-width', '1.8');

  const labels = ['会议纪要', '政策简报', '方案报价'];
  for (let index = 0; index < labels.length; index += 1) {
    await expect(buttons.nth(index)).toHaveText(labels[index]);
  }

  const boxes = await Promise.all(labels.map((_, index) => buttons.nth(index).boundingBox()));
  for (const box of boxes) {
    expect(box).not.toBeNull();
  }
  for (let index = 1; index < boxes.length; index += 1) {
    expect(Math.abs(boxes[index]!.y - boxes[0]!.y)).toBeLessThanOrEqual(1);
  }

  const regionBox = await region.boundingBox();
  expect(regionBox).not.toBeNull();
  expect(regionBox!.height).toBeLessThanOrEqual(80);

  const styles = await region.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      backgroundColor: computed.backgroundColor,
      borderTopWidth: computed.borderTopWidth,
    };
  });
  expect(styles.backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(styles.borderTopWidth).toBe('0px');

  await buttons.first().click();
  await expect(region).toHaveCount(0);
});
