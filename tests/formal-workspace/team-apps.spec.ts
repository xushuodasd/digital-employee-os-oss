import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });
test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  return readFile(await (await pending).path(), 'utf8');
}

test('collects an actual answer separately from survey samples and exports safe CSV', async ({
  page,
}) => {
  const app = await installFromMarket(page, 'AI 问卷');
  await app.getByRole('button', { name: '载入示例问卷' }).click();
  await app.getByRole('button', { name: '填写测试' }).click();
  await app.getByRole('button', { name: '清空示例答卷并开始收集' }).click();
  await app.getByRole('button', { name: '提交答卷' }).click();
  await expect(app.getByRole('alert')).toContainText('第 1 题为必答');
  await app.getByLabel('第 1 题作答').fill('=SUM(A1,A2) 流程培训');
  await app.getByLabel('笔记本电脑').check();
  await app.getByLabel('数据看板').check();
  const rating = app.getByRole('group', { name: '第 4 题评分' });
  await rating.getByText('4 分', { exact: true }).click();
  await expect(rating.getByRole('radio', { name: '4 分', exact: true })).toBeChecked();
  await app.getByRole('button', { name: '提交答卷' }).click();
  await expect(app.getByText(/已提交第 1 份答卷/)).toBeVisible();
  await app.getByRole('button', { name: /^答卷汇总/ }).click();
  const csv = await download(page, app.getByRole('button', { name: '导出 CSV' }));
  expect(csv).toContain("'=SUM(A1,A2) 流程培训");
  expect(csv).not.toContain('希望增加现场演练和案例讨论。');
  await app.getByRole('button', { name: '保存问卷' }).click();
  await expect(app.getByText('问卷已保存')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^AI 问卷 /);
  await expect(app.getByLabel('问卷标题')).toHaveValue('培训需求调研');
});

test('exports a human-checked tender response with the exact original qualification', async ({
  page,
}) => {
  const app = await installFromMarket(page, '招标助手');
  const original = '投标人须具有独立法人资格，并提供营业执照副本。';
  await app.getByLabel('材料标题（选填）').fill('本地档案服务采购');
  await app.getByLabel('招标原文').fill(`资格要求\n${original}\n评分标准\n实施方案满分 20 分。`);
  await app.getByRole('button', { name: '导入并整理' }).click();
  await expect(app.getByLabel('响应事项 1')).toHaveValue(original);
  await app.getByRole('combobox', { name: '证据状态 1' }).selectOption('evidenced');
  await app.getByLabel('证据说明 1').fill('核对本地样例营业执照');
  await app.getByLabel('负责人 1').fill('标书复核组');
  await app.getByRole('button', { name: '保存清单' }).click();
  await expect(app.getByText('清单已保存')).toBeVisible();

  const csv = await download(page, app.getByRole('button', { name: '导出 CSV' }));
  expect(csv).toContain(original);
  expect(csv).toContain('核对本地样例营业执照');
  expect(csv).toContain('标书复核组');
});

test('edits a channel-specific content draft and downloads the saved wording', async ({ page }) => {
  const app = await installFromMarket(page, '内容员工');
  await app.getByLabel('品牌名称').fill('七曜工坊');
  await app.getByLabel('产品名称').fill('档案台账');
  await app.getByRole('radio', { name: /公告通知/ }).check();
  await app.getByLabel('活动名称').fill('春季版本公告');
  await app.getByLabel('目标受众').fill('园区运营与行政团队');
  await app.getByLabel('核心卖点与原始资料').fill('支持按项目归档资料\n权限跟随组织成员');
  await app.getByLabel('资料来源与授权').fill('经本地示例内容维护人确认');
  await app.getByLabel('我确认以上品牌资料与图片属于本品牌或已获授权。').check();
  await app.getByRole('button', { name: '按资料整理三渠道草稿' }).click();
  await expect(app.getByLabel('公众号推文 标题')).not.toHaveValue('');
  await app.getByLabel('公众号推文 标题').fill('档案台账开放园区试用');
  await app.getByRole('button', { name: '保存', exact: true }).click();
  await expect(app.getByText('已保存当前稿。')).toBeVisible();

  const html = await download(page, app.getByRole('button', { name: '导出 HTML' }));
  expect(html).toContain('档案台账开放园区试用');
  expect(html).toContain('支持按项目归档资料');

  await page.reload();
  await openFromLaunchpad(page, /^内容员工 /);
  await expect(app.getByLabel('公众号推文 标题')).toHaveValue('档案台账开放园区试用');
});

test('moves a service case from unverified evidence to an actionable recommendation', async ({
  page,
}) => {
  const app = await installFromMarket(page, '增值服务员工');
  await app.getByRole('button', { name: '载入示例数据' }).click();
  const advice = app.getByRole('region', { name: '办理建议' });
  await expect(advice).toContainText('出处：交付手册 · 3.1');
  await app.getByRole('radio', { name: '符合：客户侧已指定迁移对接人', exact: true }).check();
  await expect(advice).toContainText('未填写证据，按未核实处理');
  await app.getByLabel('证据：客户侧已指定迁移对接人').fill('本地确认由信息中心值班组对接');
  await expect(advice).toContainText('符合条件，可以办理「数据迁移与初始化」');
  await app.getByRole('button', { name: '保存记录' }).click();
  await expect(app.getByText('记录已保存')).toBeVisible();
  const report = await download(page, app.getByRole('button', { name: '导出建议' }));
  expect(report).toContain('本地确认由信息中心值班组对接');
});

test('keeps original policy citations and the locally recorded support reply', async ({ page }) => {
  const app = await installFromMarket(page, '客服员工');
  await app.getByRole('button', { name: '载入示例数据' }).click();
  await expect(app.getByText('《示例 · 退换与售后》第 1 行', { exact: true })).toBeVisible();
  await expect(app.getByLabel('答复内容')).toHaveValue(/签收后 7 天内可申请无理由退货/);
  const reply = '已经登记本次退货，请保留原包装。';
  await app.getByLabel('答复内容').fill(reply);
  await app.getByRole('button', { name: '模拟发送答复' }).click();
  const history = app.getByRole('region', { name: '对话与处理记录' });
  await expect(history.getByText(reply)).toBeVisible();
  await app.getByRole('button', { name: '保存工作区' }).click();
  await expect(app.getByText('工作区已保存。')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^客服员工 /);
  await expect(history.getByText(reply)).toBeVisible();
});

test('saves a blocked project task and retains the dependency in exported JSON', async ({
  page,
}) => {
  const app = await installFromMarket(page, '项目任务看板');
  await app.getByLabel('任务标题').fill('确认业务范围');
  await app.getByLabel('负责人').fill('交付组');
  await app.getByRole('button', { name: '添加任务', exact: true }).click();
  await app.getByLabel('任务标题').fill('实现接口');
  await app.getByLabel('负责人').fill('研发组');
  await app.getByRole('checkbox', { name: /确认业务范围/ }).check();
  await app.getByRole('button', { name: '添加任务', exact: true }).click();
  await expect(app.getByText(/受阻：等待「确认业务范围」/)).toBeVisible();
  await app.getByRole('button', { name: '保存看板' }).click();
  await expect(app.getByText('看板已保存')).toBeVisible();
  const file = await download(page, app.getByRole('button', { name: '导出 JSON' }));
  const exported = JSON.parse(file);
  expect(exported.cards[0]).toMatchObject({ title: '确认业务范围' });
  expect(exported.cards[1]).toMatchObject({
    title: '实现接口',
    dependsOn: [exported.cards[0].id],
  });

  await page.reload();
  await openFromLaunchpad(page, /^项目任务看板 /);
  await expect(app.getByText(/受阻：等待「确认业务范围」/)).toBeVisible();
});

test('reports contrasting source claims and retains the GEO evidence after saving', async ({
  page,
}) => {
  const app = await installFromMarket(page, 'GEO 员工');
  await app.getByRole('button', { name: '载入示例审计' }).click();
  await app.getByRole('button', { name: /数据可以导出吗/ }).click();
  await expect(
    app
      .locator('#geo-question-sample-q-export')
      .getByText(/管理员可按客户、商机和跟进记录导出 CSV/),
  ).toBeVisible();
  await app.getByRole('button', { name: '保存审计' }).click();
  await expect(app.getByText('审计已保存')).toBeVisible();
  const html = await download(page, app.getByRole('button', { name: '导出审核报告' }));
  expect(html).toContain('180 天');
  expect(html).toContain('90 天');
  expect(html).toContain('ISO 27001');
});

test('keeps human resources records and exports only the selected employee', async ({ page }) => {
  const app = await installFromMarket(page, '人事管理系统');
  await app.getByRole('button', { name: '载入本地示例数据' }).click();
  await app.getByRole('button', { name: '保存人事记录' }).click();
  await expect(app.getByText('人事记录已保存。')).toBeVisible();
  await app.getByRole('button', { name: /^员工/ }).click();
  await app.getByLabel('搜索员工').fill('DEMO-002');
  const csv = await download(page, app.getByRole('button', { name: '导出筛选员工 CSV' }));
  expect(csv).toContain('DEMO-002');
  expect(csv).not.toContain('DEMO-001');
});
