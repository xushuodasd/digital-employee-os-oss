import { expect, test } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

test.use({ screenshot: 'on' });

test('installs the policy analyst from the desktop and reopens a saved brief', async ({ page }) => {
  const appId = 'official-policy-intelligence';
  const appName = '政策、情报员工';
  const workspaceId = '00000000-0000-0000-0000-000000000010';
  const runId = '00000000-0000-0000-0000-000000000012';
  const artifactPath = `agent-runs/${runId}.md`;
  const workspacePath = `/v1/orgs/${demoUser.orgId}/workspaces`;
  const agentPath = `${workspacePath}/${workspaceId}/agent`;
  const timestamp = '2026-12-04T00:00:00Z';
  const planInput = {
    enabled: true,
    time: '08:00',
    timezone: 'Asia/Shanghai',
    weekdays: [],
    spec: { topic: '算力政策' },
  };
  let saved = false;

  await mockControlPlane(page, {
    installed: ['app-store'],
    additionalApps: [
      {
        id: appId,
        name: appName,
        version: '1.0.0',
        type: 'native',
        category: 'ai',
        entry: `apps/${appId}`,
        icon: '/icons/app-store.svg',
        permissions: [],
        distribution: 'builtin',
        plan: 'free',
      },
    ],
  });
  await seedSession(page);
  await page.route(`**${workspacePath}`, async (route) => {
    const workspace = {
      id: workspaceId,
      orgId: demoUser.orgId,
      kind: 'personal',
      desiredState: 'stopped',
      observedState: 'stopped',
      generation: 1,
    };
    await route.fulfill({
      json: route.request().method() === 'POST' ? workspace : { items: [workspace] },
    });
  });
  const savedPlan = {
    ...planInput,
    id: '00000000-0000-0000-0000-000000000011',
    workspaceId,
    orgId: demoUser.orgId,
    ownerId: demoUser.id,
    skill: 'daily-brief',
    nextRunAt: '2026-12-05T00:00:00Z',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await page.route(`**${agentPath}/plans`, async (route) => {
    await route.fulfill({ json: { items: saved ? [savedPlan] : [] } });
  });
  await page.route(`**${agentPath}/plans/daily-brief`, async (route) => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual(planInput);
    saved = true;
    await route.fulfill({ json: { plan: savedPlan } });
  });
  await page.route(`**${agentPath}/runs**`, async (route) => {
    await route.fulfill({
      json: {
        items: saved
          ? [
              {
                id: runId,
                orgId: demoUser.orgId,
                ownerId: demoUser.id,
                workspaceId,
                skill: 'daily-brief',
                trigger: 'schedule',
                status: 'succeeded',
                spec: planInput.spec,
                result: { path: artifactPath },
                attempts: 1,
                scheduledAt: timestamp,
                startedAt: timestamp,
                finishedAt: timestamp,
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ]
          : [],
      },
    });
  });
  await page.route(`**${workspacePath}/${workspaceId}/content?*`, async (route) => {
    expect(new URL(route.request().url()).searchParams.get('path')).toBe(artifactPath);
    await route.fulfill({
      contentType: 'text/markdown; charset=utf-8',
      body: '# 算力政策简报\n\n[公告原文](https://example.com/notices/policy)\n',
    });
  });

  await page.goto('/console/os');
  const launcher = page.locator('.dock-launchpad');
  const launchpad = page.getByRole('region', { name: '启动台' });
  await launcher.click({ force: true });
  await expect(launchpad.getByRole('button', { name: new RegExp(appName) })).toHaveCount(0);
  await launchpad.getByRole('button', { name: /^应用市场 / }).click();

  const market = page.getByRole('dialog', { name: '应用市场' });
  await market.getByRole('button', { name: new RegExp(appName) }).click();
  await market.getByRole('button', { name: '安装', exact: true }).click();
  await market.getByRole('button', { name: '打开', exact: true }).click();

  const app = page.getByRole('dialog', { name: appName });
  await expect(app).toBeVisible();
  await app.getByLabel('关注主题').fill(planInput.spec.topic);
  await app.getByLabel('每天时间').fill(planInput.time);
  await app.getByLabel('时区').fill(planInput.timezone);
  await app.getByRole('checkbox', { name: '启用每日计划' }).check();
  const confirmation = page.waitForResponse((response) => {
    return response.url().endsWith('/agent/plans/daily-brief') && response.ok();
  });
  await app.getByRole('button', { name: /保存计划/ }).click();
  await confirmation;

  await page.reload();
  await launcher.click({ force: true });
  await launchpad.getByRole('button', { name: new RegExp(`^${appName} `) }).click();
  await expect(app).toBeVisible();
  await expect(app.getByLabel('关注主题')).toHaveValue(planInput.spec.topic);
  await app.getByRole('button', { name: '查看最近简报' }).click();
  await expect(app.getByRole('heading', { name: '算力政策简报' })).toBeVisible();
  await expect(app.getByRole('link', { name: '公告原文' })).toHaveAttribute(
    'href',
    'https://example.com/notices/policy',
  );
});
