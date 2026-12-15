import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page } from '@playwright/test';
import type { ApiXunxingConversation, ApiXunxingSendResult } from '../../apps/shell/src/api/client';

export async function signInWebOS(page: Page) {
  await page.goto('/console/os');
  await page.getByLabel('邮箱').fill('demo@deos.local');
  await page.getByLabel('密码').fill('demo1234');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.locator('.dock-launchpad')).toBeVisible();
}

export async function openFromLaunchpad(page: Page, name: RegExp) {
  await page.locator('.dock-launchpad').click({ force: true });
  await page.getByRole('region', { name: '启动台' }).getByRole('button', { name }).click();
}

// Prepare a real tool receipt via the scheduled stack's local model before taking
// billing and mutation baselines. Opening the receipt later only reads the panel.
export async function preparePlanLookup(baseURL: string, token: string, workspacePath: string) {
  const headers = { Authorization: `Bearer ${token}` };
  const orgPath = workspacePath.split('/workspaces/')[0];
  const origin = new URL(baseURL);
  expect(['localhost', '127.0.0.1']).toContain(origin.hostname);
  const catalog = await fetch(new URL(`${orgPath}/qiyao/models`, origin), {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  expect(catalog.status).toBe(200);
  expect((await catalog.json()).models).toContainEqual(
    expect.objectContaining({ id: 'formal-brief', enabled: true, default: true }),
  );

  const key = randomUUID();
  const message = `查看我的计划与运行 ${key.slice(0, 8)}`;
  const endpoint = new URL(`${workspacePath}/agent/conversations`, origin);
  const accepted = await fetch(endpoint, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ message }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  expect(accepted.status).toBe(202);
  const { conversationId, runId } = (await accepted.json()) as ApiXunxingSendResult;
  await expect(async () => {
    const result = await fetch(`${endpoint}/${conversationId}`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    expect(result.status).toBe(200);
    const chat = (await result.json()) as ApiXunxingConversation;
    expect(chat.latestRun).toMatchObject({ id: runId, status: 'succeeded' });
    expect(chat.messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        tool: 'list_plans_and_runs',
        content: '已读取当前工作区的计划与运行。',
      }),
    );
  }).toPass({ timeout: 45_000 });
  return message;
}

export async function openPlanLookup(app: Locator, title: string) {
  await app.getByRole('button', { name: new RegExp(title) }).click();
  await app.getByRole('button', { name: '查看计划详情', exact: true }).click();
}

export async function installFromMarket(page: Page, name: string) {
  await openFromLaunchpad(page, /^应用市场 /);
  const market = page.getByRole('dialog', { name: '应用市场' });
  await market.getByRole('button', { name }).click();
  await market.getByRole('button', { name: '安装', exact: true }).click();
  await market.getByRole('button', { name: '打开', exact: true }).click();
  return page.getByRole('dialog', { name, exact: true });
}

// Opt-in for apps that a prior test in the same suite may have installed: open the
// pre-installed app instead of failing on a missing 安装 button.
export async function installOrReuseFromMarket(page: Page, name: string) {
  await openFromLaunchpad(page, /^应用市场 /);
  const market = page.getByRole('dialog', { name: '应用市场' });
  await market.getByRole('button', { name }).click();
  const install = market.getByRole('button', { name: '安装', exact: true });
  const open = market.getByRole('button', { name: '打开', exact: true });
  await expect(install.or(open)).toBeVisible();
  if (await install.isVisible()) await install.click();
  await open.click();
  return page.getByRole('dialog', { name, exact: true });
}
