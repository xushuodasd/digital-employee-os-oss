import { expect, test } from '@playwright/test';
import type { ApiBillingLedgerEntry, LoginResult } from '../../apps/shell/src/api/client';
import { installFromMarket, openFromLaunchpad, signInWebOS } from './webos-fixture';

test.skip(
  !process.env.DEOS_FORMAL_TRANSCRIPTION_FIXTURE,
  'Use the isolated transcription model fixture.',
);
test.use({ actionTimeout: 15_000 });

function syntheticWav() {
  const sampleRate = 16_000;
  const sampleCount = sampleRate * 2;
  const wave = Buffer.alloc(44 + sampleCount * 2);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(sampleRate, 24);
  wave.writeUInt32LE(sampleRate * 2, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index++) {
    const sample = Math.round(300 * Math.sin((index * 440 * 2 * Math.PI) / sampleRate));
    wave.writeInt16LE(sample, 44 + index * 2);
  }
  return wave;
}

test('transcribes a WAV through the offline gateway and adopts the two-speaker draft after review', async ({
  page,
  request,
}) => {
  const login = await request.post('/v1/auth/login', {
    data: { email: 'demo@deos.local', password: 'demo1234' },
  });
  expect(login.ok()).toBe(true);
  const { token, user } = (await login.json()) as LoginResult;
  const org = `/v1/orgs/${user.orgId}`;
  const headers = { Authorization: `Bearer ${token}` };
  const charges = async () => {
    const response = await request.get(`${org}/billing/ledger`, { headers });
    expect(response.ok()).toBe(true);
    const { items } = (await response.json()) as { items: ApiBillingLedgerEntry[] };
    return items.filter(
      (row) => row.entryType === 'charge' && row.model === 'formal-transcription',
    );
  };
  const existing = new Set((await charges()).map((row) => row.id));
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
  const app = await installFromMarket(page, 'AI 会议纪要');
  await app.getByRole('button', { name: '载入示例文字稿', exact: true }).click();
  const source = app.getByRole('region', { name: '会议文字稿原文' });
  const previousSource = await source.innerText();
  expect(previousSource).toContain('原文');
  await app.getByLabel('选择本机音频').setInputFiles({
    name: '隔离会议夹具.wav',
    mimeType: 'audio/wav',
    buffer: syntheticWav(),
  });
  await expect(app.getByText('会议转写本地模拟', { exact: false })).toBeVisible();
  await expect(app.getByText(/0\.5 点\/分钟/)).toBeVisible();
  expect(submissions).toHaveLength(0);

  await app.getByRole('button', { name: '提交音频转写' }).click();
  const preview = app.getByRole('region', { name: '转写结果预览' });
  await expect(preview).toContainText('张敏：决定先核对样例合同。');
  await expect(preview).toContainText('陈宇：我会在周五前提交复核记录。');
  expect(await source.innerText()).toBe(previousSource);
  await app.getByRole('button', { name: '采用文字稿并重新整理' }).click();
  await expect(source).toContainText('决定先核对样例合同。');
  await app.getByRole('button', { name: '保存纪要' }).click();
  await expect(app.getByText(/纪要已保存/)).toBeVisible();

  await page.reload();
  await openFromLaunchpad(page, /^AI 会议纪要 /);
  await expect(source).toContainText('我会在周五前提交复核记录。');
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatch(/^[\w.:-]{8,128}$/);
  const settled = (await charges()).filter((row) => !existing.has(row.id));
  expect(settled).toHaveLength(1);
  expect(settled[0].capability).toBe('transcription');
  expect(settled[0].usageUnits?.minute).toBeCloseTo(2 / 60, 6);
  expect(settled[0].amountMicros).toBeLessThan(0);
});
