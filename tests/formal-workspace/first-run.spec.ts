import { expect, test } from '@playwright/test';
import { signInWebOS } from './webos-fixture';

test.use({ actionTimeout: 15_000 });

test('starts a first purpose in one click and keeps the picker dismissed after reload', async ({
  page,
}) => {
  await signInWebOS(page);

  const picks = page.getByRole('region', { name: '首次使用推荐' });
  await expect(picks).toBeVisible();

  // 会议纪要已开通时直接打开应用；未安装或订阅未生效时定位到市场详情。
  await picks.getByRole('button', { name: /^会议纪要：/ }).click();

  const appWindow = page.getByRole('dialog', { name: 'AI 会议纪要', exact: true });
  const market = page.getByRole('dialog', { name: '应用市场' });
  await expect(appWindow.or(market)).toBeVisible();
  if (await market.isVisible()) {
    await expect(market.getByRole('heading', { name: 'AI 会议纪要' })).toBeVisible();
  }

  await expect(picks).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.dock-launchpad')).toBeVisible();
  await expect(page.getByRole('region', { name: '首次使用推荐' })).toHaveCount(0);
});
