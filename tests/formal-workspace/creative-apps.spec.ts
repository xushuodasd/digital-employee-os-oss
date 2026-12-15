import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  installFromMarket,
  installOrReuseFromMarket,
  openFromLaunchpad,
  signInWebOS,
} from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_SCHEDULED_INSTANCE, 'Use the isolated formal launcher.');
test.use({ actionTimeout: 15_000 });
test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

async function download(page: Page, button: Locator) {
  const pending = page.waitForEvent('download');
  await button.click();
  return readFile(await (await pending).path());
}

async function posterScrollClip(app: Locator) {
  return app.locator('.poster-app').evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, scrollTop: element.scrollTop };
  });
}

async function expectInPosterViewport(
  app: Locator,
  target: Locator,
  options: { atTop?: boolean } = {},
) {
  await expect(target).toBeVisible();
  const [box, clip] = await Promise.all([target.boundingBox(), posterScrollClip(app)]);
  expect(box).not.toBeNull();
  if (options.atTop) expect(clip.scrollTop).toBe(0);
  expect(box!.y).toBeGreaterThanOrEqual(clip.top);
  expect(box!.y + box!.height).toBeLessThanOrEqual(clip.bottom);
}

test('exports a customer profile with the exact conversation line behind the annotation', async ({
  page,
}) => {
  const app = await installFromMarket(page, '客户画像分析器');
  const original = '李经理：需要在月底前完成续费审批。';
  await app.getByLabel('会话标题').fill('续费访谈样例');
  await app.getByLabel('会话正文').fill(original);
  await app.getByRole('button', { name: '添加会话' }).click();
  await app.getByRole('button', { name: /第 1 行/ }).click();
  await app.getByRole('radio', { name: /^需求/ }).check();
  await app.getByLabel('依据说明').fill('月底前需要完成审批');
  await app.getByRole('button', { name: '添加标注' }).click();
  await app.getByLabel('客户或项目').fill('本地示例客户');
  await app.getByLabel('画像摘要').fill('客户需在月底前完成续费审批。');
  await app.getByRole('button', { name: '保存画像' }).click();
  await expect(app.getByText('画像已保存')).toBeVisible();

  const html = (await download(page, app.getByRole('button', { name: '导出 HTML' }))).toString(
    'utf8',
  );
  expect(html).toContain(original);
  expect(html).toContain('月底前需要完成审批');
  expect(html).toContain('续费访谈样例');
  await page.reload();
  await openFromLaunchpad(page, /^客户画像分析器 /);
  await expect(app.getByLabel('客户或项目')).toHaveValue('本地示例客户');
});

test('keeps poster wording and produces a decodable product-launch PNG', async ({ page }) => {
  const app = await installFromMarket(page, 'AI 海报设计');

  // A fresh poster has no headline. The required-title alert must sit beside the
  // export action, stay inside the app's scroll port without scrolling, and must
  // not start a download.
  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  const exportButton = app.getByRole('button', { name: '导出 PNG' });
  await app.locator('.poster-copy input').first().fill('');
  await exportButton.click();
  const requiredAlert = app.getByRole('alert').filter({ hasText: '请先填写主标题，再导出 PNG。' });
  await expectInPosterViewport(app, requiredAlert);
  const [alertBox, exportBox] = await Promise.all([
    requiredAlert.boundingBox(),
    exportButton.boundingBox(),
  ]);
  expect(alertBox).not.toBeNull();
  expect(exportBox).not.toBeNull();
  expect(alertBox!.y).toBeGreaterThanOrEqual(exportBox!.y + exportBox!.height - 1);
  expect(alertBox!.y - (exportBox!.y + exportBox!.height)).toBeLessThanOrEqual(24);
  expect(downloads).toHaveLength(0);

  await app.getByLabel('海报主题').fill('园区开放日');
  await app.getByLabel('受众').fill('合作伙伴');
  await app.getByLabel('关键词').fill('协作、设计');
  await app.getByRole('button', { name: /产品上新/ }).click();
  await app.getByRole('button', { name: '生成文案' }).click();
  await expect(app.getByText('已按当前模板生成文案，可继续修改。')).toBeVisible();
  await app.getByRole('button', { name: '保存设置' }).click();
  await expect(app.getByText('设置已保存')).toBeVisible();

  const png = await download(page, app.getByRole('button', { name: '导出 PNG' }));
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const dimensions = await page.evaluate(async (encoded) => {
    const image = new Image();
    image.src = `data:image/png;base64,${encoded}`;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, png.toString('base64'));
  expect(dimensions).toEqual([1200, 1500]);
  await page.reload();
  await openFromLaunchpad(page, /^AI 海报设计 /);
  await expect(app.getByLabel('海报主题')).toHaveValue('园区开放日');
});

test('keeps the first poster template and the blank-export alert in view at 390px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  const app = await installOrReuseFromMarket(page, 'AI 海报设计');

  // Edit-first narrow layout: templates are reachable in the first view instead
  // of after the tall preview placeholder.
  const firstTemplate = app.getByRole('button', { name: /活动宣传/ });
  await expectInPosterViewport(app, firstTemplate, { atTop: true });
  await firstTemplate.click();
  await expect(firstTemplate).toHaveAttribute('aria-pressed', 'true');

  // Blank the required title, then export. The error belongs next to the export
  // action and must remain fully visible inside the app without scrolling.
  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await app.locator('.poster-copy input').first().fill('');
  const exportButton = app.getByRole('button', { name: '导出 PNG' });
  await exportButton.click();
  const requiredAlert = app.getByRole('alert').filter({ hasText: '请先填写主标题，再导出 PNG。' });
  await expectInPosterViewport(app, requiredAlert);
  const [alertBox, exportBox] = await Promise.all([
    requiredAlert.boundingBox(),
    exportButton.boundingBox(),
  ]);
  expect(alertBox).not.toBeNull();
  expect(exportBox).not.toBeNull();
  expect(alertBox!.y).toBeGreaterThanOrEqual(exportBox!.y + exportBox!.height - 1);
  expect(alertBox!.y - (exportBox!.y + exportBox!.height)).toBeLessThanOrEqual(24);
  expect(downloads).toHaveLength(0);
});

test('generates and adopts a music variant and exports genuine PCM with nonzero samples', async ({
  page,
}) => {
  const app = await installFromMarket(page, 'AI 音乐生成');
  await app.getByLabel('用途').fill('新品发布开场');
  await app.getByRole('button', { name: '生成 3 个选项' }).click();
  await app.getByRole('button', { name: '采用 新品发布开场 · 变奏 A' }).click();
  await app.getByLabel('版本 1 名称').fill('开场音乐草案');
  await app.getByRole('button', { name: '保存方案' }).click();
  await expect(app.getByText('方案已保存')).toBeVisible();

  const wave = await download(page, app.getByRole('button', { name: '导出 WAV' }));
  expect(wave.subarray(0, 4).toString('ascii')).toBe('RIFF');
  expect(wave.subarray(8, 12).toString('ascii')).toBe('WAVE');
  expect(wave.length).toBeGreaterThan(44_000);
  const decoded = await page.evaluate(async (encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const context = new AudioContext();
    try {
      const buffer = await context.decodeAudioData(bytes.buffer);
      const samples = buffer.getChannelData(0);
      return {
        duration: buffer.duration,
        active: samples.some((sample) => Math.abs(sample) > 0.01),
      };
    } finally {
      await context.close();
    }
  }, wave.toString('base64'));
  expect(decoded.duration).toBeGreaterThan(1);
  expect(decoded.active).toBe(true);
  await page.reload();
  await openFromLaunchpad(page, /^AI 音乐生成 /);
  await expect(app.getByLabel('版本 1 名称')).toHaveValue('开场音乐草案');
});

test('uses exact spend and revenue rows for a local ad budget review and export', async ({
  page,
}) => {
  const app = await installFromMarket(page, '电商投流数字员工');
  await app
    .getByLabel('投放数据（CSV 或 TSV）')
    .fill(
      [
        '日期,计划,素材,费用,展示,点击,订单,收入',
        '2026-11-17,外套计划,短视频A,1000.00,40000,800,40,4000.00',
        '2026-11-18,杯具计划,图文B,500.00,20000,200,10,1000.00',
        '2026-11-24,外套计划,短视频A,1500.00,60000,1500,60,9000.00',
        '2026-11-25,杯具计划,图文B,600.00,30000,300,0,0.00',
      ].join('\n'),
    );
  await app.getByRole('button', { name: '应用导入' }).click();
  await expect(app.getByText(/已导入 4 条明细/)).toBeVisible();
  await app.getByLabel('复盘名称').fill('本地投放复盘');
  await app.getByRole('button', { name: '加入待办：「杯具计划」有费用无成交' }).click();
  await app.getByRole('button', { name: '保存复盘' }).click();
  await expect(app.getByText('复盘已保存')).toBeVisible();

  const html = (await download(page, app.getByRole('button', { name: '导出 HTML 报告' }))).toString(
    'utf8',
  );
  expect(html).toContain('本地投放复盘');
  expect(html).toContain('杯具计划');
  expect(html).toContain('有费用无成交');
});

test('applies the original board hint to clear pieces and persists the live score', async ({
  page,
}) => {
  const app = await installFromMarket(page, '豌豆消消乐');
  await expect(app.getByRole('gridcell')).toHaveCount(64);
  // In the default wide window (1440x900), all 64 cells must be visible together
  // before the app scroll port moves; the frame is sized from available height.
  const boardFit = await app.locator('.pea-app').evaluate((scrollPort) => {
    const clip = scrollPort.getBoundingClientRect();
    const cells = Array.from(scrollPort.querySelectorAll('[role="gridcell"]'));
    const outside = cells.filter((cell) => {
      const box = cell.getBoundingClientRect();
      return (
        box.top < clip.top - 0.5 ||
        box.bottom > clip.bottom + 0.5 ||
        box.left < clip.left - 0.5 ||
        box.right > clip.right + 0.5
      );
    }).length;
    return { total: cells.length, outside, scrollTop: scrollPort.scrollTop };
  });
  expect(boardFit).toEqual({ total: 64, outside: 0, scrollTop: 0 });
  const points = app.getByTestId('pea-score');
  const prior = Number(await points.innerText());
  await app.getByRole('button', { name: '提示', exact: true }).click();
  const hints = app.locator('.pea-cell.is-hint button');
  await expect(hints).toHaveCount(2);
  const first = await hints.nth(0).getAttribute('aria-label');
  const second = await hints.nth(1).getAttribute('aria-label');
  if (!first || !second) throw new Error('The hinted cells must have descriptive names.');
  await app.getByRole('button', { name: first, exact: true }).click();
  await app.getByRole('button', { name: second, exact: true }).click();
  await expect(app.getByText(/消除 \d+ 颗豌豆，获得 \d+ 分。/)).toBeVisible();
  const next = Number(await points.innerText());
  expect(next).toBeGreaterThan(prior);
  await app.getByRole('button', { name: '保存进度' }).click();
  await expect(app.getByText('进度已保存')).toBeVisible();
  await page.reload();
  await openFromLaunchpad(page, /^豌豆消消乐 /);
  await expect(points).toHaveText(String(next));
});
