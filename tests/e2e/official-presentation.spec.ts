import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { mockControlPlane, seedSession } from './api-mock';

test('opens the PPT generator from the market and exports an edited saved deck', async ({
  page,
}) => {
  await mockControlPlane(page, {
    installed: ['app-store'],
    additionalApps: [
      {
        id: 'official-presentation',
        name: 'PPT 生成器',
        version: '1.0.0',
        type: 'native',
        category: 'content',
        entry: 'apps/official-presentation',
        icon: '/icons/deck.svg',
        permissions: ['deck.read', 'deck.write'],
        distribution: 'builtin',
        plan: 'free',
      },
    ],
  });
  await seedSession(page);
  await page.goto('/console/os');
  const launcher = page.locator('.dock-launchpad');
  const launchpad = page.getByRole('region', { name: '启动台' });
  await launcher.click({ force: true });
  await launchpad.getByRole('button', { name: /^应用市场 / }).click();
  const market = page.getByRole('dialog', { name: '应用市场' });
  await market.getByRole('button', { name: /PPT 生成器/ }).click();
  await market.getByRole('button', { name: '安装', exact: true }).click();
  await market.getByRole('button', { name: '打开', exact: true }).click();

  const app = page.getByRole('dialog', { name: 'PPT 生成器' });
  await app.getByLabel('汇报主题').fill('北区交付复盘');
  await app
    .getByLabel('汇报材料')
    .fill('主要论点：北区试点按期上线\n证据：验收 24 项全部通过\n行动项：周五完成南区培训');
  await app.getByRole('button', { name: '生成初稿' }).click();
  const outline = app.getByRole('navigation', { name: '页面列表' });
  await outline.getByRole('button', { name: /行动项/ }).click();
  await app.getByLabel('页面标题').fill('落实南区培训');
  await app.getByLabel('页面备注').fill('培训后归档签到表');
  await app.getByRole('button', { name: '上移本页' }).click();
  await app.getByRole('button', { name: '保存', exact: true }).click();
  await expect(app.getByText('已保存 v1')).toBeVisible();

  await page.reload();
  await launcher.click({ force: true });
  await launchpad.getByRole('button', { name: /^PPT 生成器 / }).click();
  await app.getByLabel('打开已保存文稿').selectOption({ label: '北区交付复盘（4 页）' });
  await expect(outline.getByRole('button').nth(2)).toContainText('落实南区培训');
  await outline.getByRole('button', { name: /落实南区培训/ }).click();
  await expect(app.getByLabel('页面备注')).toHaveValue('培训后归档签到表');

  const exporting = page.waitForEvent('download');
  await app.getByRole('button', { name: '导出 PPTX' }).click();
  const download = await exporting;
  expect(download.suggestedFilename()).toBe('北区交付复盘.pptx');
  const archive = await readFile(await download.path());
  expect(archive.readUInt32LE()).toBe(0x04034b50);
});
