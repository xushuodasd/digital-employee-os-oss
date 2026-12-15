import { expect, test } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

test('filters imported meals and reopens a saved choice', async ({ page }) => {
  const app = await installFromMarket(page, '北理工园区吃什么');
  await app.getByText('导入自己的菜单', { exact: true }).click();
  await app.getByLabel('从文件读取').setInputFiles({
    name: 'menu.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      '鲜虾云吞面|良乡校区|午餐|16|鲜香\n川味牛肉饭|良乡校区|午餐|23|微辣\n时蔬豆腐饭|中关村校区|晚餐|15|素食',
    ),
  });
  await expect(app.getByText('已导入 3 道餐点。')).toBeVisible();
  await app.getByRole('combobox', { name: '园区', exact: true }).selectOption('良乡校区');
  await app.getByLabel('预算上限（元）').fill('16');
  await app.getByRole('button', { name: '帮我选' }).click();
  await expect(app.getByRole('region', { name: '本次推荐' })).toContainText('鲜虾云吞面');
  await app.getByRole('button', { name: '收藏 鲜虾云吞面' }).click();
  await app.getByRole('button', { name: '保存用餐记录' }).click();
  await expect(app.getByText('用餐记录已保存')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^北理工园区吃什么 /);
  await expect(app.getByLabel('预算上限（元）')).toHaveValue('16');
  await expect(app.getByRole('region', { name: '我的收藏' })).toContainText('鲜虾云吞面');
  await expect(app.getByRole('region', { name: '选择记录' })).toContainText('鲜虾云吞面');
});

test('retains the milk tea menu through a source failure and saves an adjusted recipe', async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const app = await installFromMarket(page, '奶茶选择器');
  const source = new URL('/formal-fixture/milk-tea', baseURL).href;
  let fail = true;
  await page.route(source, (route) =>
    fail
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          json: {
            name: '茶档接口样例',
            drinks: [
              {
                id: 'plum',
                name: '青梅冷泡',
                kind: '果茶',
                priceCents: 1350,
                sugar: ['无糖', '半糖'],
                ice: ['少冰', '常温'],
                toppings: [{ id: 'jelly', name: '茉莉冻', priceCents: 150 }],
              },
            ],
          },
        }),
  );
  const menu = app.getByRole('region', { name: '选择饮品' });
  await expect(menu.getByRole('button').first()).toBeVisible();
  const originalChoices = await menu.getByRole('button').count();
  await app.getByLabel('菜单 API 地址').fill(source);
  await app.getByRole('button', { name: '连接菜单 API' }).click();
  await expect(app.getByRole('alert')).toContainText('菜单 API 暂不可用');
  await expect(menu.getByRole('button')).toHaveCount(originalChoices);

  fail = false;
  await app.getByRole('button', { name: '重试连接' }).click();
  await menu.getByRole('button', { name: /青梅冷泡/ }).click();
  await app.getByLabel('无糖', { exact: true }).check();
  await app.getByLabel('常温', { exact: true }).check();
  await app.getByRole('checkbox', { name: /茉莉冻/ }).check();
  await app.getByRole('button', { name: '收藏这份配方' }).click();
  await app.getByRole('button', { name: '保存菜单与配方' }).click();
  await expect(app.getByText('菜单与配方已保存')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^奶茶选择器 /);
  const collection = app.getByRole('region', { name: '收藏配方' });
  await expect(collection).toContainText('无糖 · 常温 · 茉莉冻');
  await expect(collection).toContainText('¥15.00');
});

test('plays and stops a configured rhythm and restores its saved tempo', async ({ page }) => {
  const app = await installFromMarket(page, '赛博伴奏器');
  await app.getByLabel('速度（BPM）').fill('39');
  await expect(app.getByRole('button', { name: '开始伴奏' })).toBeDisabled();
  await app.getByLabel('速度（BPM）').fill('112');
  const meter = app.getByRole('combobox', { name: '拍号', exact: true });
  await meter.selectOption('6/8');
  await app.getByRole('button', { name: '开始伴奏' }).click();
  await app.getByRole('button', { name: '停止伴奏' }).click();
  await expect(app.getByRole('button', { name: '开始伴奏' })).toBeVisible();

  await app.getByRole('button', { name: '保存伴奏配置' }).click();
  await expect(app.getByText('伴奏配置已保存')).toBeVisible();
  await page.reload();
  await openFromLaunchpad(page, /^赛博伴奏器 /);
  await expect(app.getByLabel('速度（BPM）')).toHaveValue('112');
  await expect(meter).toHaveValue('6/8');
});
