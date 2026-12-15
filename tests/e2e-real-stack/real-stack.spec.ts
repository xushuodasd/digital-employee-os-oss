import { expect, test, type Page, type Response } from '@playwright/test';
import { attachResponseContract } from './response-contract';

// Seeded by apps/control-plane/migrations/0002_seed.sql. This suite never mocks
// the API; every response below comes from a real control-plane + Postgres.
const SEEDED_ACCOUNT = {
  email: 'demo@deos.local',
  password: 'demo1234',
  displayName: 'Demo Owner',
  userId: '00000000-0000-0000-0000-000000000002',
  orgId: '00000000-0000-0000-0000-000000000001',
};

const APP_STORE_APP_ID = 'official-presentation';

const pathOf = (response: Response) => new URL(response.url()).pathname;

const isGet = (response: Response) => response.request().method() === 'GET';

const catalogResponse = (page: Page) =>
  page.waitForResponse(
    (response) => isGet(response) && /^\/v1\/orgs\/[^/]+\/apps$/.test(pathOf(response)),
  );

const auditResponse = (page: Page) =>
  page.waitForResponse(
    (response) => isGet(response) && /^\/v1\/orgs\/[^/]+\/audit$/.test(pathOf(response)),
  );

async function signIn(page: Page) {
  await page.goto('/console/os');
  await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();

  const login = page.waitForResponse(
    (response) => response.request().method() === 'POST' && pathOf(response) === '/v1/auth/login',
  );

  await page.getByLabel('邮箱').fill(SEEDED_ACCOUNT.email);
  await page.getByLabel('密码').fill(SEEDED_ACCOUNT.password);
  await page.getByRole('button', { name: '登录' }).click();

  const response = await login;
  expect(response.status()).toBe(200);
  const body = await response.json();
  // The mock fixture returns the literal "e2e-token"; a real server issues a JWT.
  expect(body.token).toMatch(/^[^.]+\.[^.]+\.[^.]+$/);
  expect(body.user).toMatchObject({
    id: SEEDED_ACCOUNT.userId,
    orgId: SEEDED_ACCOUNT.orgId,
    email: SEEDED_ACCOUNT.email,
    displayName: SEEDED_ACCOUNT.displayName,
  });
}

test('signs in and reads catalogue, identity and audit from the real control plane', async ({
  page,
}) => {
  const contract = attachResponseContract(page);
  const catalog = catalogResponse(page);
  await signIn(page);
  await expect(page.locator('.dock-launchpad')).toBeVisible();

  // 1. The desktop catalogue must come from the migrated database, including an
  // official app that the api-mock fixture never defines.
  const catalogBody = await (await catalog).json();
  const catalogIds: string[] = catalogBody.items.map((item: { id: string }) => item.id);
  expect(catalogIds).toEqual(expect.arrayContaining(['app-store', APP_STORE_APP_ID]));

  // 2. Open the real catalogue in the desktop's app store.
  await page.locator('.dock-launchpad').click({ force: true });
  await page
    .getByRole('region', { name: '启动台' })
    .getByRole('button', { name: /^应用市场 / })
    .click();

  const store = page.getByRole('dialog', { name: '应用市场' });
  await expect(store).toBeVisible();
  const catalogCard = store.getByRole('button', { name: /PPT 生成器/ });
  await expect(catalogCard).toBeVisible();

  // 3. A harmless real write against the disposable database: install a free
  // built-in app so the account menu's audit read has genuine content.
  const detail = page.waitForResponse(
    (response) =>
      isGet(response) &&
      pathOf(response) === `/v1/orgs/${SEEDED_ACCOUNT.orgId}/apps/${APP_STORE_APP_ID}`,
  );
  await catalogCard.click();
  expect((await detail).status()).toBe(200);

  const install = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      pathOf(response) === `/v1/orgs/${SEEDED_ACCOUNT.orgId}/apps/${APP_STORE_APP_ID}/install`,
  );
  await store.getByRole('button', { name: '安装', exact: true }).click();
  expect((await install).status()).toBe(201);
  await expect(store.getByText(/PPT 生成器 已安装/)).toBeVisible();

  // 4. Reloading restores the session through GET /v1/me (the login response
  // alone does not exercise that route).
  const me = page.waitForResponse((response) => isGet(response) && pathOf(response) === '/v1/me');
  await page.reload();
  const meResponse = await me;
  expect(meResponse.status()).toBe(200);
  expect(await meResponse.json()).toMatchObject({
    id: SEEDED_ACCOUNT.userId,
    orgId: SEEDED_ACCOUNT.orgId,
    email: SEEDED_ACCOUNT.email,
    displayName: SEEDED_ACCOUNT.displayName,
  });

  // 5. The account menu identity comes from that real response, and its audit
  // list is the real /v1/orgs/:org/audit payload, including the install above.
  const audit = auditResponse(page);
  await page.getByRole('button', { name: '账户菜单' }).click();
  const menu = page.getByRole('region', { name: '账户菜单' });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText(SEEDED_ACCOUNT.displayName);
  await expect(menu).toContainText(SEEDED_ACCOUNT.email);
  await expect(menu).toContainText('最近审计');
  await menu.getByText('最近审计').click();

  const auditPayload = await audit;
  expect(auditPayload.status()).toBe(200);
  const auditBody = await auditPayload.json();
  expect(Array.isArray(auditBody.items)).toBe(true);
  const installEntry = auditBody.items.find(
    (entry: { action: string; resourceType: string; resourceId: string }) =>
      entry.action === 'app.install' &&
      entry.resourceType === 'app' &&
      entry.resourceId === APP_STORE_APP_ID,
  );
  expect(installEntry).toBeTruthy();

  const installRow = menu.locator('.account-audit li').filter({ hasText: APP_STORE_APP_ID });
  await expect(installRow).toContainText('安装应用');

  await contract.assertValid();
});
