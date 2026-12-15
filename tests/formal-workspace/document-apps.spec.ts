import { readFile } from 'node:fs/promises';
import { expect, test, type Route } from '@playwright/test';
import type { ApiDeck, ApiDeckInput } from '../../apps/shell/src/api/client';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');

test('persists and exports real documents from the installed quote and presentation apps', async ({
  page,
}) => {
  await signInWebOS(page);

  await test.step('quote is stored without truncating decimal values and exports matching HTML', async () => {
    const app = await installFromMarket(page, '方案报价生成器');
    await app.getByLabel('报价标题').fill('本地验收报价');
    await app.getByLabel('客户名称').fill('东区项目组');
    await app.getByLabel('服务范围').fill('部署和交接');
    await app.getByLabel('服务名称 1').fill('部署培训');
    await app.getByLabel('数量 1').fill('3');
    await app.getByLabel('单价（元） 1').fill('0.109');
    await app.getByRole('button', { name: '保存报价' }).click();
    await expect(app.getByRole('alert')).toContainText('最多两位小数');
    await expect(app.getByLabel('单价（元） 1')).toHaveValue('0.109');
    await app.getByLabel('单价（元） 1').fill('19.99');
    await app.getByRole('button', { name: '保存报价' }).click();
    await expect(app.getByText('报价已保存')).toBeVisible();

    await page.reload();
    await openFromLaunchpad(page, /^方案报价生成器 /);
    await expect(app.getByLabel('单价（元） 1')).toHaveValue('19.99');
    const preview = app.frameLocator('iframe[title="报价单预览"]');
    await expect(preview.locator('body')).toContainText('¥59.97');
    const exporting = page.waitForEvent('download');
    await app.getByRole('button', { name: '导出 HTML' }).click();
    const file = await exporting;
    expect(file.suggestedFilename()).toBe('报价-本地验收报价.html');
    expect(await readFile(await file.path(), 'utf8')).toContain('¥59.97');
  });

  await test.step('presentation saves once after a lost receipt and preserves a conflicting draft', async () => {
    const app = await installFromMarket(page, 'PPT 生成器');
    await app.getByLabel('汇报主题').fill('本地交付复盘');
    await app.getByLabel('汇报材料').fill('主要论点：本地试点上线\n行动项：周五归档验收记录');
    await app.getByRole('button', { name: '生成初稿' }).click();
    const pages = app.getByRole('navigation', { name: '页面列表' });
    await pages.getByRole('button', { name: /行动项/ }).click();
    await app.getByLabel('页面标题').fill('归档验收记录');
    await app.getByLabel('页面备注').fill('周五由项目组确认');

    const decksEndpoint = /\/v1\/orgs\/[^/]+\/decks$/;
    const omitReceipt = async (route: Route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.fulfill({ status: 201, contentType: 'application/json', body: '' });
    };
    await page.route(decksEndpoint, omitReceipt);
    await app.getByRole('button', { name: '保存', exact: true }).click();
    await expect(app.getByRole('alert')).toContainText('保存失败');
    await expect(app.getByLabel('页面备注')).toHaveValue('周五由项目组确认');
    await page.unroute(decksEndpoint, omitReceipt);

    const retry = page.waitForResponse(
      (response) => decksEndpoint.test(response.url()) && response.request().method() === 'POST',
    );
    await app.getByRole('button', { name: '保存', exact: true }).click();
    const receipt = await retry;
    expect(receipt.status()).toBe(201);
    const input = receipt.request().postDataJSON() as ApiDeckInput;
    const savedDeck = (await receipt.json()) as ApiDeck;
    const authorization = await receipt.request().headerValue('authorization');
    if (!authorization) throw new Error('The local authenticated save has no session header.');
    await expect(app.getByText('已保存 v1')).toBeVisible();

    await page.reload();
    await openFromLaunchpad(page, /^PPT 生成器 /);
    const saved = app.getByLabel('打开已保存文稿');
    const document = saved.getByRole('option', { name: /^本地交付复盘/ });
    await expect(document).toHaveCount(1);
    await saved.selectOption(savedDeck.id);
    await pages.getByRole('button', { name: /归档验收记录/ }).click();
    await expect(app.getByLabel('页面备注')).toHaveValue('周五由项目组确认');
    const exporting = page.waitForEvent('download');
    await app.getByRole('button', { name: '导出 PPTX' }).click();
    const file = await exporting;
    expect(file.suggestedFilename()).toBe('本地交付复盘.pptx');
    expect((await readFile(await file.path())).readUInt32LE()).toBe(0x04034b50);

    await app.getByLabel('页面备注').fill('本窗口的未提交备注');
    const otherSession = await page.request.put(`${receipt.url()}/${savedDeck.id}`, {
      headers: { Authorization: authorization, 'If-Match': '"1"' },
      data: { ...input, title: '其他会话已保存的文稿' },
    });
    expect(otherSession.status()).toBe(200);
    await app.getByRole('button', { name: '保存', exact: true }).click();
    await expect(app.getByRole('alert')).toContainText('该文稿已在其他会话中保存');
    await expect(app.getByLabel('页面备注')).toHaveValue('本窗口的未提交备注');
    const latest = await page.request.get(`${receipt.url()}/${savedDeck.id}`, {
      headers: { Authorization: authorization },
    });
    expect(latest.status()).toBe(200);
    expect(await latest.json()).toMatchObject({ title: '其他会话已保存的文稿', version: 2 });
  });
});
