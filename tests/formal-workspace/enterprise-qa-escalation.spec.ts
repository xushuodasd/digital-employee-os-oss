import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { installOrReuseFromMarket, signInWebOS } from './webos-fixture';

test.skip(
  !process.env.DEOS_FORMAL_SCHEDULED_INSTANCE && !process.env.DEOS_FORMAL_INSTANCE,
  'Use an isolated formal workspace stack.',
);
test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ page }) => {
  await signInWebOS(page);
});

test('hands an unanswered question to a selected room without source bodies', async ({
  page,
  request,
  baseURL,
}) => {
  if (!baseURL) throw new Error('Missing formal WebOS URL.');
  const login = await request.post('/v1/auth/login', {
    data: { email: 'demo@deos.local', password: 'demo1234' },
  });
  expect(login.ok()).toBeTruthy();
  const { token, user } = (await login.json()) as {
    token: string;
    user: { id: string; orgId: string };
  };
  const headers = { Authorization: `Bearer ${token}` };
  const roomName = `知识转人工-${randomUUID().slice(0, 8)}`;
  const created = await request.post(`/v1/orgs/${user.orgId}/collaboration-rooms`, {
    headers,
    data: { name: roomName },
  });
  expect(created.status()).toBe(201);
  const { room } = (await created.json()) as { room: { id: string } };

  const app = await installOrReuseFromMarket(page, '企业知识问答助手');
  const marker = `合成机密原文-${randomUUID().slice(0, 8)}`;
  await app.getByLabel('制度标题').fill('合成机密制度');
  await app.getByLabel('制度正文').fill(`${marker}，不得写入转人工消息。`);
  await app.getByRole('button', { name: '添加制度' }).click();
  await app.getByLabel('查找制度依据').fill('玄武七号通行证如何办理？');
  await app.getByRole('button', { name: '查找', exact: true }).click();
  await expect(app.getByText('没有找到直接相关的条款。', { exact: false })).toBeVisible();

  await app.getByRole('button', { name: '转人工', exact: true }).click();
  const handoff = app.getByRole('region', { name: '转人工', exact: true });
  await handoff.getByLabel('目标协作室').selectOption({ label: roomName });
  const preview = handoff.getByRole('region', {
    name: '转人工消息预览',
    exact: true,
  });
  await expect(preview).toContainText('玄武七号通行证如何办理？');
  await expect(preview).toContainText('现有制度中没有找到直接依据');
  await expect(preview).not.toContainText(marker);
  await expect(preview).not.toContainText('合成机密制度');
  await expect(handoff.getByRole('button', { name: '确认发送' })).toBeDisabled();

  await handoff.getByRole('checkbox', { name: /我已核对/ }).check();
  await handoff.getByRole('button', { name: '确认发送' }).click();
  await expect(handoff.getByText(/已转人工：消息已发送到/)).toBeVisible();

  let received = '';
  await expect
    .poll(async () => {
      const response = await request.get(
        `/v1/orgs/${user.orgId}/collaboration-rooms/${room.id}/messages`,
        { headers },
      );
      if (!response.ok()) return '';
      const payload = (await response.json()) as { messages: { body: string }[] };
      received = payload.messages.map((message) => message.body).join('\n');
      return received;
    })
    .toContain('玄武七号通行证如何办理？');
  expect(received).toContain('现有制度中没有找到直接依据');
  expect(received).not.toContain(marker);
  expect(received).not.toContain('合成机密制度');
});
