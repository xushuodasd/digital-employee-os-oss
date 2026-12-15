import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

async function importCsv(region: Locator, filename: string, csv: string) {
  await region.getByLabel('选择 CSV 文件').setInputFiles({
    name: filename,
    mimeType: 'text/csv',
    buffer: Buffer.from(csv, 'utf8'),
  });
}

async function downloadReport(page: Page, button: Locator) {
  const download = page.waitForEvent('download');
  await button.click();
  return readFile(await (await download).path(), 'utf8');
}

test('reopens a followed order and exports the carrier trail from the real market app', async ({
  page,
}) => {
  const app = await installFromMarket(page, '订单追踪助手');
  await importCsv(
    app.getByRole('region', { name: '订单表' }),
    'orders.csv',
    '订单号,承运商,运单号,承诺日期\nA-032,北方速运,T321,2026-12-01\nB-048,城际专线,T343,2026-12-10',
  );
  await importCsv(
    app.getByRole('region', { name: '物流轨迹表' }),
    'tracking.csv',
    '订单号,时间,状态,轨迹说明\nA-032,2026-11-28,已揽收,青岛集货\nA-032,2026-12-01,运输中,济南中转\nB-048,2026-12-04,运输中,东区发车',
  );
  await expect(app.getByText('济南中转')).toBeVisible();
  await app.getByLabel('核查日期').fill('2026-12-04');
  await app.getByRole('combobox', { name: '筛选' }).selectOption('issues');
  await expect(app.getByRole('button', { name: /B-048/ })).toHaveCount(0);
  await app.getByLabel('跟进人').fill('东区值班组');
  await app.getByLabel('跟进记录').fill('向承运商确认转运');
  await app.getByRole('button', { name: '保存订单工作台' }).click();
  await expect(app.getByText('订单工作台已保存')).toBeVisible();

  const report = await downloadReport(page, app.getByRole('button', { name: '导出跟进清单' }));
  expect(report).toContain('向承运商确认转运');
  expect(report).toContain('T321');

  await page.reload();
  await openFromLaunchpad(page, /^订单追踪助手 /);
  await expect(app.getByLabel('跟进人')).toHaveValue('东区值班组');
  await expect(app.getByText('青岛集货')).toBeVisible();
});

test('matches split receipts, rejects a malformed amount and retains a five-cent discrepancy', async ({
  page,
}) => {
  const app = await installFromMarket(page, '财务 AI 数字员工');
  await importCsv(
    app.getByRole('region', { name: '应收账单' }),
    'expected.csv',
    '订单号,应收金额\nA-100,0.30\nA-200,5.00',
  );
  const receipts = app.getByRole('region', { name: '回款流水' });
  await importCsv(
    receipts,
    'receipts.csv',
    '回款号,订单号,实收金额\nR-01,A-100,0.10\nR-02,A-100,0.20\nR-03,A-200,4.95\nR-04,,1.00',
  );
  await expect(app.getByRole('row').filter({ hasText: 'A-100' })).toContainText('已对齐');
  await expect(app.getByRole('region', { name: '分笔来源' })).toContainText('R-02');
  await receipts.getByLabel('粘贴 CSV').fill('回款号,订单号,实收金额\nR-01,A-100,0.001');
  await receipts.getByRole('button', { name: '导入' }).click();
  await expect(receipts.getByRole('alert')).toContainText('第 2 行');
  await app.getByRole('button', { name: 'A-200' }).click();
  await app.getByRole('combobox', { name: '复核状态' }).selectOption('待补录');
  await app.getByLabel('复核记录').fill('核对余款和原始凭证');
  await app.getByRole('button', { name: '保存对账' }).click();
  await expect(app.getByText('对账已保存')).toBeVisible();

  const report = await downloadReport(page, app.getByRole('button', { name: '导出差异报告' }));
  expect(report).toContain('"A-200","少收","5","4.95","-0.05"');
  expect(report).toContain('核对余款和原始凭证');

  await page.reload();
  await openFromLaunchpad(page, /^财务 AI 数字员工 /);
  await app.getByRole('button', { name: 'A-200' }).click();
  await expect(app.getByLabel('复核记录')).toHaveValue('核对余款和原始凭证');
});

test('drills down from a threshold anomaly into real source rows and downloads the report', async ({
  page,
}) => {
  const app = await installFromMarket(page, '企业数据分析数字员工');
  await importCsv(
    app.getByRole('region', { name: '数据表 CSV' }),
    'shops.csv',
    '区域,销售额,门店\n华北,60,北京一店\n华北,82,北京二店\n华南,20,南山一店\n华南,,海珠一店\n华西,53,城西一店\n华东,,杭州一店',
  );
  await app.getByRole('combobox', { name: '计算方式' }).selectOption('average');
  await app.getByRole('combobox', { name: '异常条件' }).selectOption('below');
  await app.getByRole('textbox', { name: '阈值', exact: true }).fill('50');
  await expect(app.getByText('1 个异常分组')).toBeVisible();
  await expect(app.getByText('2 行空白或无效数值未参与计算。')).toBeVisible();
  await app.getByLabel('分析记录').fill('核对海珠一店未填数据');
  await app.getByRole('button', { name: '保存分析' }).click();
  await expect(app.getByText('分析已保存')).toBeVisible();

  const report = await downloadReport(page, app.getByRole('button', { name: '导出分析 CSV' }));
  expect(report).toContain('"华南","20","1","2","是"');
  expect(report).toContain('"华南","5","否","华南","","海珠一店"');
  expect(report).toContain('"华东","","0","1","未判定"');
  expect(report).toContain('核对海珠一店未填数据');

  await page.reload();
  await openFromLaunchpad(page, /^企业数据分析数字员工 /);
  await app.getByRole('button', { name: '查看华南明细' }).click();
  await expect(app.getByRole('region', { name: '来源明细' })).toContainText('南山一店');
  await expect(app.getByRole('region', { name: '来源明细' })).toContainText('未参与');
  await expect(app.getByLabel('分析记录')).toHaveValue('核对海珠一店未填数据');
});
