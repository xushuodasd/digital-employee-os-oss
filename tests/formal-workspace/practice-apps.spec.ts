import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

async function download(page: Page, button: Locator) {
  const downloading = page.waitForEvent('download');
  await button.click();
  return readFile(await (await downloading).path(), 'utf8');
}

test('compares actual tool facts with the expected result and keeps both training runs', async ({
  page,
}) => {
  const app = await installFromMarket(page, '数字员工训练场');
  await app.getByRole('button', { name: '载入示例场景' }).click();
  await app.getByRole('combobox', { name: '回放夹具' }).selectOption('builtin:1');
  await app.getByRole('button', { name: '开始本地回放' }).click();
  await expect(app.getByText('回放未通过')).toBeVisible();
  const result = app.getByRole('region', { name: '回放结果' });
  await expect(result.getByRole('group', { name: '第 1 步输出差异' })).toBeVisible();
  await app.getByRole('button', { name: '用实际夹具修正期望' }).click();
  await app.getByRole('button', { name: '开始本地回放' }).click();
  await expect(app.getByText('回放通过')).toBeVisible();
  const report = await download(page, result.getByRole('button', { name: '导出本次复核' }));
  expect(report).toContain('2/2 步一致');
  expect(report).toContain('archive');
  await app.getByRole('button', { name: '保存场景与记录' }).click();
  await expect(app.getByText('已保存', { exact: true })).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^数字员工训练场 /);
  await expect(app.getByLabel('参数 path 1')).toHaveValue('archive');
  await expect(app.getByText(/2\/2 步一致/)).toBeVisible();
});

test('reopens a changed node and exports a standalone flow diagram', async ({ page }) => {
  const app = await installFromMarket(page, '架构流程图生成器');
  await app.getByLabel('流程描述').fill('访客 -> 登录页 -> 人工核验\n登录页 -> 申请 <草稿>');
  await app.getByRole('button', { name: '生成流程图' }).click();
  await expect(app.getByText('已生成 4 个节点、3 条连线。')).toBeVisible();
  const node = app.getByRole('button', { name: /^节点 访客/ });
  await node.press('ArrowRight');
  await expect(node).toHaveAttribute('aria-label', /位置 64, 48/);
  await app.getByRole('button', { name: '保存架构图' }).click();
  await expect(app.getByText('架构图已保存')).toBeVisible();

  const svg = await download(page, app.getByRole('button', { name: '导出 SVG' }));
  const parsed = await page.evaluate((markup) => {
    const document = new DOMParser().parseFromString(markup, 'image/svg+xml');
    return {
      root: document.documentElement.localName,
      labels: [...document.querySelectorAll('text')].map((el) => el.textContent),
    };
  }, svg);
  expect(parsed.root).toBe('svg');
  expect(parsed.labels).toContain('申请 <草稿>');

  await page.reload();
  await openFromLaunchpad(page, /^架构流程图生成器 /);
  await expect(node).toHaveAttribute('aria-label', /位置 64, 48/);
});

test('records a scoped invitation and exports the handoff without contacting the recipient', async ({
  page,
}) => {
  const app = await installFromMarket(page, '投放员工');
  await app.getByLabel('活动名称').fill('园区开放日');
  await app.getByLabel('联系人').fill('合成样例');
  await app.getByLabel('公司或机构').fill('远山书店');
  await app.getByLabel('收件人').fill('fixture@example.invalid');
  await app.getByLabel('负责人').fill('值班组');
  await app.getByLabel('备注').fill('确认到场人数');
  await app.getByRole('combobox', { name: '联系同意' }).selectOption('已同意');
  await app.getByRole('button', { name: '加入队列' }).click();
  await expect(app.getByRole('alert')).toContainText('短信渠道需填写手机号');
  await app.getByRole('combobox', { name: '渠道', exact: true }).selectOption({ label: '邮件' });
  await app.getByRole('button', { name: '加入队列' }).click();
  await app.getByRole('button', { name: '记录邀约（不发送）' }).click();
  await expect(app.getByRole('alert')).toContainText('需填写下次动作时间');
  await app.getByLabel('下次动作时间').fill('2030-01-02T10:30');
  await app.getByRole('button', { name: '记录邀约（不发送）' }).click();
  await expect(app.getByText(/已记录邀约，未发送任何消息/)).toBeVisible();
  await app.getByRole('button', { name: '保存活动' }).click();
  await expect(app.getByText('活动已保存')).toBeVisible();

  await app.getByRole('button', { name: /分发稿与导出/ }).click();
  const report = await download(page, app.getByRole('button', { name: '导出跟进任务' }));
  expect(report).toContain('确认到场人数');
  expect(report).toContain('值班组');

  await page.reload();
  await openFromLaunchpad(page, /^投放员工 /);
  await expect(app.getByLabel('活动名称')).toHaveValue('园区开放日');
  const leads = app.getByRole('list', { name: '线索列表' });
  await expect(leads.getByText('合成样例')).toBeVisible();
  await expect(leads.getByText('已邀约')).toBeVisible();
});

test('retains the approved wording in a new public-document revision and downloads escaped HTML', async ({
  page,
}) => {
  const app = await installFromMarket(page, 'AI 公文协作助手');
  await app.getByLabel('公文标题').fill('关于开展<档案>检查的通知');
  await app.getByLabel('责任单位').fill('综合办公室');
  await app.getByLabel('成文日期').fill('2026-12-10');
  await app.getByLabel('正文来源与素材').fill('检查范围包括各科室。\n请于12月20日前完成自查。');
  await app.getByRole('button', { name: '生成初稿' }).click();
  await app.getByLabel('公文正文').fill('请各科室于12月20日前提交自查记录。');
  await app.getByRole('button', { name: '保存并记录版本' }).click();
  await expect(app.getByText('已保存并记录第 1 版。')).toBeVisible();

  const html = await download(page, app.getByRole('button', { name: '导出清稿 HTML' }));
  expect(html).toContain('开展&lt;档案&gt;检查');
  expect(html).toContain('各科室于12月20日前提交自查记录');

  await page.reload();
  await openFromLaunchpad(page, /^AI 公文协作助手 /);
  await expect(app.getByLabel('公文正文')).toHaveValue('请各科室于12月20日前提交自查记录。');
});

test('finds contrasting payment clauses and retains the reviewer action with source lines', async ({
  page,
}) => {
  const app = await installFromMarket(page, '法务与合同审阅助手');
  await app.getByRole('button', { name: '载入示例合同' }).click();
  const payment = app.getByRole('article', { name: '第二条 付款方式' });
  await expect(payment).toContainText('30%');
  await expect(payment).toContainText('50%');
  await payment.getByRole('combobox', { name: /处理状态/ }).selectOption('confirmed');
  await payment.getByRole('combobox', { name: /风险等级/ }).selectOption('high');
  await payment.getByLabel(/处理动作/).fill('核对付款日期后复审');
  await app.getByRole('button', { name: '保存审阅记录' }).click();
  await expect(app.getByText('审阅记录已保存')).toBeVisible();
  await payment.getByRole('button', { name: /原版 · 第二条 付款方式/ }).click();
  await expect(app.getByRole('region', { name: '原文定位' })).toContainText('当前定位：原版第');

  const report = await download(page, app.getByRole('button', { name: '导出审阅清单' }));
  expect(report).toContain('核对付款日期后复审');
  expect(report).toContain('原版条款：第二条 付款方式（原文第');

  await page.reload();
  await openFromLaunchpad(page, /^法务与合同审阅助手 /);
  await expect(payment.getByLabel(/处理动作/)).toHaveValue('核对付款日期后复审');
});
