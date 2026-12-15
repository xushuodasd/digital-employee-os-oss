import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { ApiBillingLedgerEntry, LoginResult } from '../../apps/shell/src/api/client';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(!process.env.DEOS_FORMAL_VIDEO_FIXTURE, 'Use the isolated MiniMax video fixture.');
test.use({ actionTimeout: 15_000 });

test('reopens a saved simulated video invocation, decodes MP4, and settles the original request once', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const login = await request.post('/v1/auth/login', {
    data: { email: 'demo@deos.local', password: 'demo1234' },
  });
  expect(login.ok()).toBe(true);
  const { token, user } = (await login.json()) as LoginResult;
  const headers = { Authorization: `Bearer ${token}` };
  const org = `/v1/orgs/${user.orgId}`;
  const ledger = async () => {
    const response = await request.get(`${org}/billing/ledger`, { headers });
    expect(response.ok()).toBe(true);
    const { items } = (await response.json()) as { items: ApiBillingLedgerEntry[] };
    return items.filter((row) => row.entryType === 'charge' && row.model === 'formal-video');
  };
  const previousChargeIds = new Set((await ledger()).map((row) => row.id));
  const submissions: string[] = [];
  page.on('request', (started) => {
    if (
      started.method() === 'POST' &&
      new URL(started.url()).pathname === `${org}/qiyao/model-invocations`
    ) {
      submissions.push(started.headers()['idempotency-key'] ?? '');
    }
  });

  await signInWebOS(page);
  const app = await installFromMarket(page, 'AI 视频生成');
  await app.getByRole('tab', { name: 'AI 生成', exact: true }).click();
  await expect(app.getByRole('combobox', { name: '生成模型' })).toHaveValue('formal-video');
  await app.getByRole('textbox', { name: /画面描述/ }).fill('蓝色球体沿浅色桌面滚向左侧');
  await app.getByRole('spinbutton', { name: /时长/ }).fill('5');
  await app.getByRole('button', { name: '开始生成' }).click();
  await expect(app.getByText('已保存任务编号')).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^AI 视频生成 /);
  await app.getByRole('tab', { name: 'AI 生成', exact: true }).click();
  await app.getByRole('button', { name: '继续获取结果', exact: true }).click();

  const video = app.locator('video[aria-label="生成的视频"]');
  await expect(video).toBeVisible();
  const decoded = await video.evaluate(async (node: HTMLVideoElement) => {
    node.muted = true;
    await node.play();
    return {
      duration: node.duration,
      width: node.videoWidth,
      height: node.videoHeight,
    };
  });
  expect(decoded.duration).toBeGreaterThan(4);
  expect(decoded.width).toBeGreaterThan(0);
  expect(decoded.height).toBeGreaterThan(0);

  const downloading = page.waitForEvent('download');
  await app.getByRole('button', { name: '下载视频' }).click();
  const bytes = await readFile(await (await downloading).path());
  expect(bytes).toEqual(await readFile(new URL('./minimax-local-fixture.mp4', import.meta.url)));
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatch(/^[\w.:-]{8,128}$/);

  const newCharges = (await ledger()).filter((row) => !previousChargeIds.has(row.id));
  expect(newCharges).toHaveLength(1);
  expect(newCharges[0]).toMatchObject({
    model: 'formal-video',
    capability: 'video_generation',
    amountMicros: -50_000,
    usageUnits: { video_768p_second: 5 },
  });
});
