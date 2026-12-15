import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  return readFile(await (await pending).path(), 'utf8');
}

async function expectInTreeFold(app: Locator, target: Locator) {
  await expect(target).toBeVisible();
  const [box, fold] = await Promise.all([
    target.boundingBox(),
    app.locator('.tree-app').boundingBox(),
  ]);
  expect(box).not.toBeNull();
  expect(fold).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(fold!.x - 1);
  expect(box!.y).toBeGreaterThanOrEqual(fold!.y - 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(fold!.x + fold!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(fold!.y + fold!.height + 1);
}

test('checks exact invoice totals and keeps the recorded local reimbursement', async ({ page }) => {
  await signInWebOS(page);
  const app = await installFromMarket(page, '发票报销工具');
  await app
    .getByLabel('粘贴票据 CSV 或文本')
    .fill(
      [
        '日期,商户,发票号,类别,金额,事由',
        '2026-11-02,示例宾馆（合成）,FIXTURE-001,住宿,680.00,项目驻场住宿',
        '2026-11-03,示例交通（合成）,FIXTURE-002,交通,42.50,现场往返地铁',
      ].join('\n'),
    );
  await app.getByRole('button', { name: '导入票据', exact: true }).click();
  await expect(app.getByText('已导入 2 条票据，原文已保留', { exact: true })).toBeVisible();
  await app.getByLabel('选择票据 1').check();
  await app.getByLabel('选择票据 2').check();
  const claimName = '本地验收差旅单';
  await app.getByLabel('分组名称').fill(claimName);
  await app.getByRole('button', { name: /建立报销分组/ }).click();
  const claim = app.getByRole('region', { name: claimName });
  await expect(claim.getByText('¥722.50', { exact: true })).toBeVisible();
  await claim.getByRole('button', { name: '提交审批' }).click();
  await claim.getByRole('button', { name: '本地审批通过' }).click();
  await expect(claim.getByRole('alert')).toContainText('请先勾选确认');
  await claim.getByLabel('我已核对票据原文与金额').check();
  await claim.getByRole('button', { name: '本地审批通过' }).click();
  await claim.getByLabel('本地报销凭证号（仅登记）').fill('BX-FIXTURE-001');
  await claim.getByRole('button', { name: '登记本地报销' }).click();
  await app.getByRole('button', { name: '保存记录' }).click();
  await expect(app.getByText('报销记录已保存', { exact: true })).toBeVisible();

  const csv = await download(page, app.getByRole('button', { name: '导出记录' }));
  expect(csv).toContain('722.50');
  expect(csv).toContain('BX-FIXTURE-001');
  await page.reload();
  await openFromLaunchpad(page, /^发票报销工具 /);
  await expect(claim.getByText('本地报销已登记：BX-FIXTURE-001')).toBeVisible();
});

test('recalculates a typed cell and restores the saved grouped table', async ({ page }) => {
  await signInWebOS(page);
  const app = await installFromMarket(page, 'AI 多维表格');
  await app.getByRole('button', { name: '载入示例记录' }).click();
  const amount = app.getByLabel('小计 第 1 条记录的计算结果', { exact: true });
  await expect(amount).toHaveText('700');
  const groupedView = app.getByRole('button', { name: '按状态分组', exact: true });
  await groupedView.click();
  await expect(app.getByRole('heading', { name: '待开始', exact: true })).toBeVisible();
  const quantity = app.getByLabel('数量 第 1 条记录', { exact: true });
  await quantity.fill('4');
  await expect(amount).toHaveText('1,400');
  await app.getByLabel('事项 第 1 条记录', { exact: true }).fill('=8+1');
  await app.getByRole('button', { name: '保存表格' }).click();
  await expect(app.getByText('已保存', { exact: true })).toBeVisible();

  const csv = await download(page, app.getByRole('button', { name: '导出 CSV' }));
  expect(csv).toContain('事项,状态,数量,单价,小计');
  expect(csv).toContain("'=8+1,待开始,4,350,1400");
  await page.reload();
  await openFromLaunchpad(page, /^AI 多维表格 /);
  await expect(groupedView).toHaveAttribute('aria-pressed', 'true');
  await expect(quantity).toHaveValue('4');
  await expect(amount).toHaveText('1,400');
});

test('keeps imported sleep sources and their filtered trend after reopening', async ({ page }) => {
  await signInWebOS(page);
  const app = await installFromMarket(page, '睡眠监测器');
  const input = app
    .getByRole('region', { name: '导入本地记录' })
    .getByLabel('选择 CSV 文件', { exact: true });
  await input.setInputFiles({
    name: 'synthetic-sleep.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'date,start,end,source,asleep_minutes,deep_minutes,rem_minutes,light_minutes,awake_minutes,efficiency_percent',
        '2026-12-04,23:10,07:05,模拟腕带 A,430,95,80,225,30,93.5',
        '2026-12-03,22:50,06:40,模拟腕带 B,405,,70,unknown,25,',
      ].join('\n'),
    ),
  });
  const records = app.getByRole('region', { name: '记录明细' });
  const trends = app.getByRole('region', { name: '趋势统计' });
  await expect(trends).toContainText('共 2 晚');
  await expect(records.getByText('模拟腕带 A', { exact: true })).toBeVisible();
  await expect(records.getByText('模拟腕带 B', { exact: true })).toBeVisible();
  const source = app.getByRole('combobox', { name: '数据来源', exact: true });
  await source.selectOption('模拟腕带 A');
  await expect(trends).toContainText('共 1 晚');
  await expect(records.getByText('模拟腕带 B', { exact: true })).toHaveCount(0);
  await app.getByRole('button', { name: '保存记录与设置' }).click();
  await expect(app.getByText('记录与设置已保存', { exact: true })).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^睡眠监测器 /);
  await expect(source).toHaveValue('模拟腕带 A');
  await expect(records.getByText('模拟腕带 A', { exact: true })).toBeVisible();
  await expect(trends).toContainText('共 1 晚');
});

test('uses the keyboard after a simulated camera denial and reopens the exported tree', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value() {
        const requests = Number(sessionStorage.getItem('fixtureCameraRequests') ?? 0);
        sessionStorage.setItem('fixtureCameraRequests', String(requests + 1));
        return Promise.reject(new DOMException('Synthetic camera denial', 'NotAllowedError'));
      },
    });
  });
  await signInWebOS(page);
  const app = await installFromMarket(page, '手势交互圣诞树');
  const cameraRequests = () => page.evaluate(() => sessionStorage.getItem('fixtureCameraRequests'));

  // The first phone fold exposes the editing palette, the explicit camera opt-in,
  // the save/export actions, and the whole canvas without scrolling the app.
  const treeApp = app.locator('.tree-app');
  await expect(app.getByRole('group', { name: '选择挂饰' })).toBeVisible();
  expect(await treeApp.evaluate((element) => element.scrollTop)).toBe(0);
  for (const control of [
    app.getByRole('button', { name: '导出 SVG', exact: true }),
    app.getByRole('button', { name: '保存布局', exact: true }),
    app.getByRole('group', { name: '选择挂饰' }),
    app.getByRole('button', { name: '开启相机手势', exact: true }),
    app.getByRole('application', { name: '圣诞树画布' }),
  ]) {
    await expectInTreeFold(app, control);
  }

  // Opening the app must never request a device; the camera remains opt-in.
  expect(await cameraRequests()).toBeNull();
  await app.getByRole('button', { name: '开启相机手势' }).click();
  await expect(app.getByText('相机权限被拒绝。可继续用键盘和鼠标装饰。')).toBeVisible();
  expect(await cameraRequests()).toBe('1');

  const title = '冬夜验收树';
  await app.getByLabel('布局名称').fill(title);
  await app.getByRole('button', { name: '铃铛', exact: true }).click();
  const canvas = app.getByRole('application', { name: '圣诞树画布' });
  await canvas.press('ArrowRight');
  await canvas.press('Enter');
  await expect(app.getByText('1/36 件挂饰', { exact: true })).toBeVisible();
  await app.getByRole('button', { name: '保存布局' }).click();
  await expect(app.getByText('布局已保存', { exact: true })).toBeVisible();
  const svg = await download(page, app.getByRole('button', { name: '导出 SVG' }));
  expect(svg).toContain(title);
  expect(svg.match(/data-kind="bell"/g)).toHaveLength(1);

  await page.reload();
  await openFromLaunchpad(page, /^手势交互圣诞树 /);
  await expect(app.getByLabel('布局名称')).toHaveValue(title);
  await expect(app.getByRole('button', { name: '移除铃铛', exact: true })).toBeVisible();
  expect(await cameraRequests()).toBe('1');
});

test('distills a cited interview answer into a reviewed and reusable playbook', async ({
  page,
}) => {
  await signInWebOS(page);
  const app = await installFromMarket(page, '专家经验蒸馏器');
  await app.getByRole('button', { name: '载入示例访谈' }).click();
  const transcript = app.getByRole('region', { name: '访谈记录' });
  await transcript.getByRole('button', { name: '摘录第 2 句', exact: true }).click();
  const capture = app.getByRole('region', { name: '追问摘录' });
  await expect(capture.getByText(/您当时依据哪些线索/)).toBeVisible();
  const expertAnswer = '合成访谈：七天内再次出现同一故障，安排上门核查。';
  await capture.getByLabel('专家回答（逐字）', { exact: true }).fill(expertAnswer);
  await capture.getByRole('button', { name: '加入追问摘录' }).click();
  await capture.getByRole('button', { name: /转为经验步骤/ }).click();
  await expect(app.getByLabel('做法 1', { exact: true })).toHaveValue(expertAnswer);
  await expect(app.getByLabel('经验步骤 1 选择证据 1')).toBeChecked();
  await app.getByLabel('判断事项 1').fill('同一故障七天内二次报修');
  await app.getByLabel('前提条件 1').fill('七天内第二次报修');
  await app.getByLabel('例外情形 1').fill('客户已自行拆机');
  await app.getByLabel('反例 1').fill('误操作导致的单次重启');
  await app.getByRole('button', { name: '标记已复核', exact: true }).click();
  await app.getByLabel('手册标题').fill('售后上门判断经验');
  await app.getByRole('button', { name: '保存手册' }).click();
  await expect(app.getByText('经验手册已保存', { exact: true })).toBeVisible();

  const handbook = await download(page, app.getByRole('button', { name: '导出经验手册' }));
  expect(handbook).toContain('同一故障七天内第二次报修，我会直接安排上门');
  expect(handbook).toContain('第 2 行');
  expect(handbook).toContain(expertAnswer);
  expect(handbook).toContain('客户已自行拆机');
  await page.reload();
  await openFromLaunchpad(page, /^专家经验蒸馏器 /);
  await expect(app.getByLabel('判断事项 1')).toHaveValue('同一故障七天内二次报修');
  await expect(app.getByRole('button', { name: '撤销复核', exact: true })).toBeVisible();
});
