import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

test('preserves raw minutes, revisions and the confirmed handoff in a downloadable archive', async ({
  page,
}) => {
  const app = await installFromMarket(page, '工作交接助手');
  await app.getByLabel('交接项目').fill('本地交接');
  await app.getByLabel('接手人').fill('值班组');
  for (const version of [
    { title: '第一次例会', date: '2026-12-01', line: '大家同意先让运营组试用。' },
    { title: '第二次例会', date: '2026-12-03', line: '调整为技术组先使用两天。' },
  ]) {
    await app.getByLabel('材料标题').fill(version.title);
    await app.getByLabel('版本日期').fill(version.date);
    await app.getByLabel('记录正文').fill(`会议纪要原文\n${version.line}`);
    await app.getByRole('button', { name: '添加版本' }).click();
    const source = app
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: version.title }) })
      .first();
    await source.locator('summary').first().click();
    await source.getByRole('button', { name: '从原文标注' }).click();
    const form = source.getByRole('form', { name: `标注 ${version.title}` });
    const option = form.getByRole('option', { name: /第 2 行/ });
    const anchor = await option.getAttribute('value');
    if (!anchor) throw new Error('The original text line has no anchor.');
    await form.getByRole('combobox', { name: '原文行' }).selectOption(anchor);
    await form.getByLabel('事项名称').fill('试用对象');
    await form.getByRole('button', { name: '加入复核' }).click();
    await expect(form.getByText('原文标注已加入复核')).toBeVisible();
  }

  await expect(app.getByRole('button', { name: '导出交接包' })).toBeDisabled();
  await app.getByRole('button', { name: '确认当前决定' }).click();
  await app.getByRole('button', { name: '保存草稿' }).click();
  await expect(app.getByText('交接草稿已保存')).toBeVisible();
  await page.reload();
  await openFromLaunchpad(page, /^工作交接助手 /);
  await expect(app.getByLabel('接手人')).toHaveValue('值班组');
  const exporting = page.waitForEvent('download');
  await app.getByRole('button', { name: '导出交接包' }).click();
  const exported = await exporting;
  expect(exported.suggestedFilename()).toBe('本地交接-交接包.txt');
  const contents = await readFile(await exported.path(), 'utf8');
  expect(contents).toContain('第 2 行］ 调整为技术组先使用两天。');
  expect(contents).toContain('已被替代：大家同意先让运营组试用。');
});

test('answers from a plain policy and abstains after the evidence is removed', async ({ page }) => {
  const app = await installFromMarket(page, '企业知识问答助手');
  await app.getByLabel('制度标题').fill('财务须知');
  await app.getByLabel('制度正文').fill('差旅报销须先开具发票，再填报申请。');
  await app.getByRole('button', { name: '添加制度' }).click();
  await app.getByLabel('查找制度依据').fill('报销怎么走？');
  await app.getByRole('button', { name: '查找', exact: true }).click();
  await expect(app.getByText('差旅报销须先开具发票，再填报申请。')).toBeVisible();
  await app.getByRole('button', { name: /财务须知.*第 1 行/ }).click();
  await expect(app.getByRole('region', { name: '制度原文' })).toContainText('再填报申请');
  await app.getByRole('button', { name: '移除 财务须知' }).click();
  await expect(app.getByRole('button', { name: /财务须知.*第 1 行/ })).toHaveCount(0);
  await app.getByRole('button', { name: '保存知识库' }).click();
  await expect(app.getByText('知识库已保存')).toBeVisible();
  await page.reload();
  await openFromLaunchpad(page, /^企业知识问答助手 /);
  await expect(app.getByText('没有找到直接相关的条款。', { exact: false })).toBeVisible();
});

test('rechecks both SOP versions when a rule changes and exports original evidence', async ({
  page,
}) => {
  const app = await installFromMarket(page, 'SOP 规范过滤器');
  const release = app.getByRole('article', { name: '示例 · 发布版 · 档案保管' });
  const draft = app.getByRole('article', { name: '示例 · 草案 · 档案保管' });
  await app.getByRole('button', { name: '载入示例规范' }).click();
  await expect(release).toContainText('符合');
  await expect(draft).toContainText('措辞差异');
  await app.getByRole('button', { name: '编辑 档案保管' }).click();
  await app.getByLabel('应包含的文字').fill('保存两年');
  await app.getByRole('button', { name: '更新核对项' }).click();
  await expect(release).toContainText('措辞差异');
  await expect(draft).toContainText('符合');
  await release.getByLabel('修订意见').fill('核对正式版所写的保管期限');
  await app.getByRole('button', { name: '保存核对记录' }).click();
  await expect(app.getByText('核对记录已保存')).toBeVisible();
  const exporting = page.waitForEvent('download');
  await app.getByRole('button', { name: '导出修订清单' }).click();
  const contents = await readFile(await (await exporting).path(), 'utf8');
  expect(contents).toContain('第 1 行：档案保管：保存三年。');
  expect(contents).toContain('修订意见：核对正式版所写的保管期限');

  await page.reload();
  await openFromLaunchpad(page, /^SOP 规范过滤器 /);
  await expect(release.getByLabel('修订意见')).toHaveValue('核对正式版所写的保管期限');
});
