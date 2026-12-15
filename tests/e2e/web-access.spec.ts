import { expect, test, type Page } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const orgId = demoUser.orgId;
const workspacesPath = `**/v1/orgs/${orgId}/workspaces`;
const policyPath = `**/v1/orgs/${orgId}/workspaces/ws-personal/runtime-policy`;
const fetchPath = `**/v1/orgs/${orgId}/workspaces/ws-personal/web/fetch`;
const savePath = `**/v1/orgs/${orgId}/workspaces/ws-personal/web/save`;

const personalWorkspace = {
  id: 'ws-personal',
  orgId,
  kind: 'personal',
  observedState: 'stopped',
  desiredState: 'stopped',
  generation: 1,
};

type PolicyOverrides = {
  webAccessEnabled?: boolean;
  webAccessAvailable?: boolean;
};

function runtimePolicy(overrides: PolicyOverrides = {}) {
  return {
    idleTimeoutSeconds: null,
    networkMode: 'deployment',
    revision: 0,
    canManage: true,
    idleAvailable: true,
    webAccessAvailable: true,
    webAccessEnabled: true,
    networkStatus: 'applied',
    networkModes: ['deployment', 'private', 'disabled'],
    ...overrides,
  };
}

async function mockPersonalWorkspace(page: Page, policy: PolicyOverrides = {}) {
  await page.route(workspacesPath, async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ json: personalWorkspace });
      return;
    }
    await route.fulfill({ json: { items: [personalWorkspace] } });
  });
  await page.route(policyPath, async (route) => {
    await route.fulfill({ json: runtimePolicy(policy) });
  });
}

async function openWebApp(page: Page) {
  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .getByRole('region', { name: '启动台' })
    .getByRole('button', { name: /^网页 / })
    .click();
  return page.getByRole('dialog', { name: '网页' });
}

test('reads, follows a link and saves a page in the web reader', async ({ page }) => {
  await mockControlPlane(page);
  await mockPersonalWorkspace(page);

  const fetched: string[] = [];
  const pages: Record<string, unknown> = {
    'https://example.com/news': {
      url: 'https://example.com/news',
      finalUrl: 'https://example.com/news',
      title: '示例新闻列表',
      text: '这是新闻列表的正文内容。',
      links: [{ text: '下一篇', url: 'https://example.com/next' }],
      tables: [{ headers: ['项目', '数值'], rows: [['苹果', '3']] }],
      contentType: 'text/html',
      notice: 'none',
      truncated: false,
      fetchedAt: '2026-12-05T00:00:00Z',
    },
    'https://example.com/next': {
      url: 'https://example.com/next',
      finalUrl: 'https://example.com/next',
      title: '第二篇报道',
      text: '第二篇报道的正文。',
      links: [],
      tables: [],
      contentType: 'text/html',
      notice: 'none',
      truncated: false,
      fetchedAt: '2026-12-05T00:00:01Z',
    },
  };
  await page.route(fetchPath, async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    const url = body.url ?? '';
    fetched.push(url);
    const fixture = pages[url];
    if (!fixture) {
      await route.fulfill({
        status: 404,
        json: { code: 'URL_NOT_FOUND', message: 'not found', traceId: 'e2e' },
      });
      return;
    }
    await route.fulfill({ json: fixture });
  });
  await page.route(savePath, async (route) => {
    await route.fulfill({ json: { path: 'web/示例.md', bytes: 128 } });
  });

  await seedSession(page);
  await page.goto('/console/os');
  const dialog = await openWebApp(page);

  const address = dialog.getByLabel('网址');
  await address.fill('https://example.com/news');
  await address.press('Enter');

  await expect(dialog.getByRole('heading', { name: '示例新闻列表' })).toBeVisible();
  await expect(dialog.getByText('这是新闻列表的正文内容。')).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '苹果' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '3' })).toBeVisible();

  await dialog.getByRole('button', { name: '下一篇' }).click();

  await expect(dialog.getByRole('heading', { name: '第二篇报道' })).toBeVisible();
  expect(fetched).toEqual(['https://example.com/news', 'https://example.com/next']);

  await dialog.getByRole('button', { name: '保存到工作区' }).click();
  await expect(dialog.getByText('已保存到 web/示例.md')).toBeVisible();
});

test('shows the disabled notice and never fetches when web access is off', async ({ page }) => {
  await mockControlPlane(page);
  await mockPersonalWorkspace(page, { webAccessAvailable: true, webAccessEnabled: false });

  let fetches = 0;
  await page.route(fetchPath, async (route) => {
    fetches += 1;
    await route.fulfill({ status: 503, json: { code: 'UNEXPECTED', traceId: 'e2e' } });
  });

  await seedSession(page);
  await page.goto('/console/os');
  const dialog = await openWebApp(page);

  await expect(dialog.getByText('此工作区已停用网页访问。')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '去设置' })).toBeVisible();
  await expect(dialog.getByLabel('网址')).toHaveCount(0);
  expect(fetches).toBe(0);
});

test('maps a forbidden fetch to the authorization error', async ({ page }) => {
  await mockControlPlane(page);
  await mockPersonalWorkspace(page, { webAccessAvailable: true, webAccessEnabled: true });

  await page.route(fetchPath, async (route) => {
    await route.fulfill({
      status: 403,
      json: {
        code: 'WEB_ACCESS_DISABLED',
        message: 'web access disabled',
        traceId: 'e2e',
      },
    });
  });

  await seedSession(page);
  await page.goto('/console/os');
  const dialog = await openWebApp(page);

  const address = dialog.getByLabel('网址');
  await address.fill('https://example.com/news');
  await address.press('Enter');

  await expect(dialog.getByRole('alert')).toHaveText('权限不足或工作区已停用网页访问。');
});

test('maps an unauthorized fetch to the same authorization error', async ({ page }) => {
  await mockControlPlane(page);
  await mockPersonalWorkspace(page, { webAccessAvailable: true, webAccessEnabled: true });

  await page.route(fetchPath, async (route) => {
    await route.fulfill({
      status: 401,
      json: {
        code: 'UNAUTHORIZED',
        message: 'session expired',
        traceId: 'e2e',
      },
    });
  });

  await seedSession(page);
  await page.goto('/console/os');
  const dialog = await openWebApp(page);

  const address = dialog.getByLabel('网址');
  await address.fill('https://example.com/news');
  await address.press('Enter');

  await expect(dialog.getByRole('alert')).toHaveText('权限不足或工作区已停用网页访问。');
});
