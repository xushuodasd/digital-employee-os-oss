import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const pilot = '**/v1/orgs/' + demoUser.orgId + '/qiyao/pilot';
const expiresAt = '2027-01-01T00:00:00Z';
const wallet = {
  orgId: demoUser.orgId,
  currency: 'CNY',
  balanceMicros: 2_000_000,
  availableMicros: 2_000_000,
  reservedMicros: 0,
};

const invited = {
  status: 'invited',
  enforced: true,
  managed: true,
  canOperate: false,
  canRequestCredit: false,
  canViewCreditRequests: false,
};

const active = {
  ...invited,
  status: 'active',
  tier: 'trial',
  expiresAt,
  seatLimit: 1,
  wallet,
  canRequestCredit: true,
  canViewCreditRequests: true,
  requestLimitMicros: 2_000_000,
  remainingCreditMicros: 2_000_000,
};

const pending = {
  id: 'request-1',
  applicantId: demoUser.id,
  requestedMicros: 1_500_000,
  reason: '继续验证桌面云任务',
  status: 'pending',
  createdAt: '2026-11-27T00:00:00Z',
};

test('a pilot invite opens the wallet and an uncertain credit submission reuses its idempotency key', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  let redeemed = false;
  let submitted = false;
  let inviteListRequests = 0;
  const keys: string[] = [];

  await page.route(pilot, (route) => route.fulfill({ json: redeemed ? active : invited }));
  await page.route(pilot + '/invites', (route) => {
    inviteListRequests++;
    return route.fulfill({ status: 403, json: { message: 'Forbidden' } });
  });
  await page.route(pilot + '/redeem', (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: 'example-invite-for-test' });
    redeemed = true;
    return route.fulfill({ json: active });
  });
  await page.route(pilot + '/credit-requests', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { items: submitted ? [pending] : [] } });
    }
    expect(route.request().postDataJSON()).toEqual({
      amountMicros: 1_500_000,
      reason: pending.reason,
    });
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (keys.length === 1) return route.abort('failed');
    submitted = true;
    return route.fulfill({ status: 201, json: pending });
  });

  await page.goto('/console/pilot#request-credit');
  await page.getByLabel('邀请码', { exact: true }).fill('example-invite-for-test');
  await page.getByRole('button', { name: '开通内测' }).click();
  await expect(page.getByRole('region', { name: '内测资格' })).toContainText(/可用测试额度.*2\.00/);
  await expect(page.getByRole('group', { name: '管理', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '内测运营' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '模型配置' })).toHaveCount(0);

  await page.getByLabel('申请额度（元）').fill('1.50');
  await page.getByLabel('用途', { exact: true }).fill(pending.reason);
  const submit = page.getByRole('button', { name: '提交申请' });
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('申请提交失败');
  await submit.click();
  await expect(page.getByRole('region', { name: '加额记录' })).toContainText('待审核');
  await expect(page.getByRole('region', { name: '申请加额' })).toContainText('正在审核');
  expect(keys).toEqual([expect.any(String), keys[0]]);
  expect(keys[0]).not.toBe('');

  await page.goto('/console/pilot/manage');
  await expect(page.getByText('当前账号没有查看内测运营的权限。')).toBeVisible();
  await expect(page.getByRole('button', { name: '签发邀请码' })).toHaveCount(0);
  expect(inviteListRequests).toBe(0);
});

test('an authorized pilot operator issues and revokes an invite and approves part of a request', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  let issued = false;
  let revoked = false;
  let approved = false;
  const invite = {
    id: 'invite-1',
    userId: demoUser.id,
    tier: 'trial',
    expiresAt,
    status: 'issued',
  };

  await page.route(pilot, (route) => route.fulfill({ json: { ...active, canOperate: true } }));
  await page.route(pilot + '/invites', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: { items: issued ? [{ ...invite, status: revoked ? 'revoked' : 'issued' }] : [] },
      });
    }
    expect(route.request().postDataJSON()).toEqual({ userId: demoUser.id, tier: 'trial' });
    issued = true;
    return route.fulfill({ status: 201, json: { ...invite, code: 'issued-test-invite' } });
  });
  await page.route(pilot + '/invites/' + invite.id, (route) => {
    expect(route.request().method()).toBe('DELETE');
    revoked = true;
    return route.fulfill({ status: 204 });
  });
  await page.route(pilot + '/credit-requests', (route) =>
    route.fulfill({
      json: {
        items: approved
          ? []
          : [
              {
                ...pending,
                review: {
                  wallet,
                  spentLast7DaysMicros: 50_000,
                  grantedMicros: 2_000_000,
                  expiresAt,
                },
              },
            ],
      },
    }),
  );
  await page.route(pilot + '/credit-requests/' + pending.id + '/decision', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      decision: 'approve',
      amountMicros: 1_000_000,
    });
    approved = true;
    return route.fulfill({ json: { ...pending, status: 'approved', approvedMicros: 1_000_000 } });
  });

  await page.goto('/console/pilot');
  const management = page.getByRole('group', { name: '管理', exact: true });
  await management.getByRole('link', { name: '内测运营' }).click();
  await expect(page).toHaveURL(/\/console\/pilot\/manage$/);
  await page.getByLabel('目标用户 ID').fill(demoUser.id);
  await page.getByRole('button', { name: '签发邀请码' }).click();
  await expect(page.getByLabel('本次签发的邀请码')).toHaveValue('issued-test-invite');
  await page.getByRole('button', { name: '撤销邀请码' }).click();
  await expect(page.getByRole('region', { name: '邀请码记录' })).toContainText('已撤销');
  await expect(page.getByLabel('本次签发的邀请码')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '加额待审' })).toContainText('近 7 天用量');
  await page.getByLabel('批准额度（元）').fill('1.00');
  await page.getByRole('button', { name: '批准并发放' }).click();
  await expect(page.getByRole('region', { name: '加额待审' })).toContainText('暂无待审申请');
  await expect(page.getByText('已批准，测试额度已记入组织钱包。')).toBeVisible();
});

test('model operations save a provider binding, defaults and exact token rates', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  let model: unknown;

  await page.route('**/v1/model-adapters', (route) =>
    route.fulfill({
      json: { providers: [{ id: 'configured-provider' }], models: model ? [model] : [] },
    }),
  );
  await page.route('**/v1/model-adapters/qiyao-custom', (route) => {
    expect(route.request().method()).toBe('PUT');
    const body = route.request().postDataJSON();
    expect(body).toEqual({
      displayName: '内测模型',
      providerId: 'configured-provider',
      upstreamModel: 'upstream-model',
      maxOutputTokens: 1024,
      maxTokensField: 'max_completion_tokens',
      temperatureMode: 'default',
      defaultTemperature: 0,
      inputMicrosPer1K: 2250,
      outputMicrosPer1K: 8375,
      upstreamInputMicrosPer1K: 0,
      upstreamOutputMicrosPer1K: 0,
    });
    model = { id: 'qiyao-custom', ...body };
    return route.fulfill({ json: model });
  });

  await page.goto('/console');
  await page
    .getByRole('group', { name: '管理', exact: true })
    .getByRole('link', { name: '模型配置' })
    .click();
  await page.getByLabel('逻辑模型 ID').fill('qiyao-custom');
  await page.getByLabel('显示名称').fill('内测模型');
  await page.getByLabel('上游模型名称').fill('upstream-model');
  await page.getByLabel('最大输出 Token').fill('1024');
  await page.getByLabel('上游输出长度字段').selectOption('max_completion_tokens');
  await page.getByLabel('temperature 处理').selectOption('default');
  await page.getByLabel('默认 temperature').fill('0');
  await page.getByLabel('用户输入费率').fill('2.25');
  await page.getByLabel('用户输出费率').fill('8.375');
  await page.getByRole('button', { name: '保存模型配置' }).click();

  await expect(page.getByText('模型配置已保存。')).toBeVisible();
  await expect(page.getByRole('combobox', { name: '配置', exact: true })).toHaveValue(
    'qiyao-custom',
  );
  await expect(page.getByLabel('逻辑模型 ID')).toHaveAttribute('readonly', '');
});
