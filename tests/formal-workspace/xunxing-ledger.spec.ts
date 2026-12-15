import { randomUUID } from 'node:crypto';
import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import type {
  ApiPersonalApp,
  ApiPersonalAppRelease,
  ApiPersonalAppVersion,
  ApiWorkspaceWebSession,
  ApiXunxingConversation,
  ApiXunxingPersonalAppBuildResult,
  LoginResult,
} from '../../apps/shell/src/api/client';
import { ledgerBuildDiagnostic } from './xunxing-ledger-diagnostics';
import { readLedgerWorkerModel, restartLedgerWorkload } from './xunxing-ledger-restart';

const title = '松墨账本';
const model = 'deepseek-flash';
const maxOutputTokens = 393_216;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const appOrigin = /^http:\/\/ws-[0-9a-f-]+\.localhost:18981$/;
const amountSign = '[+−＋－-]';
const currency = new RegExp(
  `^(?:(?:${amountSign}\\s*)?(?:[¥￥]\\s*37\\.40|37\\.40\\s*元)|[¥￥]\\s*${amountSign}\\s*37\\.40)$`,
);
const prompt =
  '做一个个人记账应用，叫「松墨账本」。用深青、暖白和少量琥珀色设计清爽账页，一条醒目的本月收支总览和干净的流水列表。桌面双栏、手机单列。支持选择收入或支出、输入元、填写备注、保存并立即更新流水及收入/支出/结余。表单标签用「金额（元）」「备注」「保存」。金额精确到分，空、零、负数或多于两位小数时给出错误提示。长备注要换行。SQLite 持久化，空状态不含演示数据。优先跑通主流程，390px 宽度无横向滚动。';

type App = ApiPersonalApp & { orgId: string; workspaceId: string };
type Program = ApiPersonalAppVersion & {
  definition: { kind: string; title: string; digest: string };
};

async function readJson<T>(baseURL: string, token: string, path: string): Promise<T> {
  // Keep the bearer token out of Playwright diagnostics and refuse redirects.
  const response = await fetch(new URL(path, baseURL), {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  expect(response.status, `read ${path}`).toBe(200);
  return (await response.json()) as T;
}

function browserResponse(page: Page, method: string, path: string | RegExp) {
  return page.waitForResponse((response) => {
    const pathname = new URL(response.url()).pathname;
    return (
      response.request().method() === method &&
      (typeof path === 'string' ? pathname === path : path.test(pathname))
    );
  });
}

async function login(page: Page, email: string, password: string) {
  await page.goto('/console/os');
  try {
    await page.getByLabel('邮箱').fill(email);
    await page.getByLabel('密码').fill(password);
  } catch {
    throw new Error('Could not fill the local WebOS sign-in form.');
  }
  const [response] = await Promise.all([
    browserResponse(page, 'POST', '/v1/auth/login'),
    page.getByRole('button', { name: '登录', exact: true }).click(),
  ]);
  expect(response.status(), 'sign in to local WebOS').toBe(200);
  return (await response.json()) as LoginResult;
}

async function openDesktopApp(page: Page, name: '七曜巡星' | '我的应用') {
  await page.getByRole('button', { name: '启动台', exact: true }).click();
  await page
    .getByRole('region', { name: '启动台', exact: true })
    .getByRole('button', { name: new RegExp(`^${name} `) })
    .click();
  return page.getByRole('dialog', { name, exact: true });
}

async function generateLedger(page: Page, baseURL: string, token: string, org: string) {
  const configuredModel = await readLedgerWorkerModel();
  const { models } = await readJson<{
    models: {
      id: string;
      enabled: boolean;
      default?: boolean;
      capabilities: string[];
      maxOutputTokens: number;
    }[];
  }>(baseURL, token, `${org}/qiyao/models`);
  const selected = models.find(
    (card) =>
      card.enabled &&
      card.capabilities.includes('chat') &&
      (configuredModel ? card.id === configuredModel : card.default),
  );
  expect(selected?.id, 'the worker selects the approved official model').toBe(model);
  expect(selected?.capabilities).toContain('tools');
  expect(selected?.maxOutputTokens).toBeGreaterThan(0);
  expect(selected?.maxOutputTokens).toBeLessThanOrEqual(maxOutputTokens);

  const personalApps = await openDesktopApp(page, '我的应用');
  await personalApps.getByRole('button', { name: /制作新应用/ }).click();
  const xunxing = page.getByRole('dialog', { name: '七曜巡星', exact: true });
  await xunxing.getByRole('textbox', { name: '消息', exact: true }).fill(prompt);
  const [enqueue] = await Promise.all([
    browserResponse(page, 'POST', /\/workspaces\/[^/]+\/personal-app-builds$/),
    xunxing.getByRole('button', { name: '发送消息', exact: true }).click(),
  ]);
  expect(enqueue.status(), 'enqueue one Linux app build').toBe(202);
  const { appId, conversationId, runId } =
    (await enqueue.json()) as ApiXunxingPersonalAppBuildResult;
  for (const id of [appId, conversationId, runId]) expect(id).toMatch(uuid);
  console.log(`${title} app ${appId}, generation run ${runId}`);

  const responsePath = new URL(enqueue.url()).pathname;
  expect(responsePath.startsWith(`${org}/workspaces/`)).toBe(true);
  const workspace = responsePath.replace(/\/personal-app-builds$/, '');
  let conversation: ApiXunxingConversation | undefined;
  try {
    await expect
      .poll(
        async () => {
          conversation = await readJson<ApiXunxingConversation>(
            baseURL,
            token,
            `${workspace}/agent/conversations/${conversationId}`,
          );
          const run = conversation.latestRun;
          return (
            run?.id === runId &&
            (run.status === 'succeeded' || run.status === 'failed' || run.status === 'canceled')
          );
        },
        { timeout: 660_000, intervals: [1_000, 2_000, 5_000] },
      )
      .toBe(true);
  } catch {
    throw new Error(
      `The build result could not be confirmed. ${ledgerBuildDiagnostic(conversation, runId)}`,
    );
  }
  if (conversation?.latestRun?.status !== 'succeeded') {
    throw new Error(`The build did not succeed. ${ledgerBuildDiagnostic(conversation, runId)}`);
  }
  await expect(xunxing.getByRole('button', { name: '打开我的应用', exact: true })).toBeVisible();
  await xunxing.getByRole('button', { name: '关闭', exact: true }).click();
  return { appId, versionId: runId };
}

async function chooseLedger(page: Page, catalog: string, appId: string) {
  // Bind the list index to the same response used to render the cards, including
  // when several generated apps share the same display name.
  const [response, dialog] = await Promise.all([
    browserResponse(page, 'GET', catalog),
    openDesktopApp(page, '我的应用'),
  ]);
  expect(response.status(), 'list personal apps').toBe(200);
  const { items } = (await response.json()) as { items: App[] };
  const index = items.findIndex(({ id }) => id === appId);
  const app = items[index];
  if (!app) throw new Error('The target app is absent from this account’s catalog.');
  expect(app.name).toBe(title);
  const host = dialog.getByRole('region', { name: '我的应用', exact: true });
  const cards = host.getByRole('listitem');
  await expect(cards).toHaveCount(items.length);
  const card = cards.nth(index).getByRole('button');
  await expect(card.getByText(title, { exact: true })).toBeVisible();
  const [versions] = await Promise.all([
    browserResponse(page, 'GET', `${catalog}/${appId}/versions`),
    card.click(),
  ]);
  expect(versions.status(), 'selected the exact app by id').toBe(200);
  return { app, host };
}

async function openProgram(page: Page, host: Locator, version: string, preview = false) {
  const [session] = await Promise.all([
    browserResponse(page, 'POST', `${version}/web-session`),
    host.getByRole('button', { name: preview ? '在窗口预览' : '在窗口打开', exact: true }).click(),
  ]);
  expect(session.status(), 'create an isolated Linux app session').toBe(201);
  expect(session.request().postDataJSON()).toEqual({ preview, mode: 'window' });
  const { origin } = (await session.json()) as ApiWorkspaceWebSession;
  expect(origin).toMatch(appOrigin);
  const program = page.getByRole('dialog', { name: title, exact: true });
  const frame = program.frameLocator(`iframe[title="${title}"]`);
  await expect(frame.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return { frame, program, origin };
}

function ledgerForm(frame: FrameLocator) {
  const amount = frame
    .getByLabel(/金额|amount/i)
    .or(frame.getByRole('spinbutton'))
    .or(frame.locator('input[name="amount"], input#amount'))
    .and(frame.locator('input'));
  const note = frame
    .getByLabel(/备注|note|memo/i)
    .or(frame.locator('input[name="note"], textarea[name="note"], #note, #memo'))
    .and(frame.locator('input, textarea'));
  const save = frame.getByRole('button', { name: /保存|记一笔/ });
  return { amount, note, save };
}

async function assertSaved(frame: FrameLocator, note: string) {
  const savedNote = frame.getByText(note, { exact: true });
  await expect(savedNote).toBeVisible();
  const entry = frame
    .locator('tr, li, [role="row"], [role="listitem"], [data-entry-id], .entry, .entry-row')
    .filter({ has: savedNote })
    .last();
  await expect(entry.getByText(currency).filter({ visible: true }).first()).toBeVisible();
}

const generate = process.env.DEOS_XUNXING_LEDGER_GENERATE;
const existingAppId = process.env.DEOS_XUNXING_LEDGER_APP_ID?.toLowerCase();
test.skip(
  !generate && !existingAppId,
  'Enable one generation with DEOS_XUNXING_LEDGER_GENERATE=1 or select an already published DEOS_XUNXING_LEDGER_APP_ID.',
);

test('松墨账本 runs on Linux and preserves ledger entries across restart', async ({
  page,
  baseURL,
}, testInfo) => {
  if (
    !baseURL ||
    (generate !== undefined && generate !== '1') ||
    (generate === '1' && existingAppId) ||
    (existingAppId && !uuid.test(existingAppId))
  ) {
    throw new Error(
      'Choose exactly one ledger mode: opt in to generation or supply a published app UUID.',
    );
  }
  test.skip(
    generate === '1' && (testInfo.retry > 0 || testInfo.repeatEachIndex > 0),
    'A generation run allows one submission and does not retry.',
  );
  const email = process.env.DEOS_WORKSPACE_E2E_EMAIL;
  const password = process.env.DEOS_WORKSPACE_E2E_PASSWORD;
  if (!email || !password) {
    throw new Error(
      'Set DEOS_WORKSPACE_E2E_EMAIL and DEOS_WORKSPACE_E2E_PASSWORD for the local fixture.',
    );
  }

  const { token, user } = await test.step('sign in through WebOS', () =>
    login(page, email, password));
  const org = `/v1/orgs/${encodeURIComponent(user.orgId)}`;
  const catalog = `${org}/personal-apps`;
  const generationPosts: string[] = [];
  const generationPath = /\/(personal-app-builds|agent\/conversations(?:\/[^/]+\/messages)?)$/;
  const origin = new URL(baseURL).origin;
  await page.route(
    (url) => generationPath.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const url = new URL(route.request().url());
      generationPosts.push(url.pathname);
      if (
        generate === '1' &&
        generationPosts.length === 1 &&
        url.origin === origin &&
        new RegExp(`^${org}/workspaces/[0-9a-f-]+/personal-app-builds$`).test(url.pathname) &&
        route.request().postDataJSON()?.message === prompt
      ) {
        return route.continue();
      }
      return route.abort('blockedbyclient');
    },
  );

  const generated =
    generate === '1'
      ? await test.step('generate one Linux program through 七曜巡星', () =>
          generateLedger(page, baseURL, token, org))
      : undefined;
  const appId = generated?.appId ?? existingAppId!;
  const { app, host } = await test.step('choose the exact app from 我的应用', () =>
    chooseLedger(page, catalog, appId));
  expect(app.orgId).toBe(user.orgId);
  expect(app.workspaceId).toMatch(uuid);
  const releasePath = `${catalog}/${appId}/release`;
  const readRelease = () => readJson<ApiPersonalAppRelease>(baseURL, token, releasePath);
  const versionId = generated?.versionId ?? (await readRelease()).versionId;
  expect(versionId).toMatch(uuid);
  const versionPath = `${catalog}/${appId}/versions/${versionId}`;
  const program = await readJson<Program>(baseURL, token, versionPath);
  expect(program).toMatchObject({
    id: versionId,
    appId,
    definition: { kind: 'linux-web-program', title },
  });
  const { digest } = program.definition;
  expect(digest).toMatch(/^[0-9a-f]{64}$/);

  if (generated) {
    await test.step('preview the generated version and publish from 我的应用', async () => {
      await expect(host.getByLabel('应用版本')).toHaveValue(versionId);
      const { program } = await openProgram(page, host, versionPath, true);
      await program.getByRole('button', { name: '关闭', exact: true }).click();
      const [published] = await Promise.all([
        browserResponse(page, 'PUT', releasePath),
        host.getByRole('button', { name: '添加到我的应用', exact: true }).click(),
      ]);
      expect(published.status(), 'publish the previewed version').toBe(200);
      expect(await readRelease()).toMatchObject({ appId, versionId });
    });
  }

  const note = `账本验收-${randomUUID()}`;
  const invalidAmounts = ['0', '37.401'];
  const desktopViewport = page.viewportSize() ?? { width: 1440, height: 900 };
  const opened = await openProgram(page, host, versionPath);
  const releasedOrigin = opened.origin;
  const { program: programWindow } = opened;
  let { frame } = opened;
  try {
    await test.step('save a valid ¥37.40 entry from the program', async () => {
      const form = ledgerForm(frame);
      await expect(frame.getByText(note, { exact: true })).toHaveCount(0);
      await form.amount.fill('37.40');
      await form.note.fill(note);
      await form.save.click();
      await assertSaved(frame, note);
    });

    for (const value of invalidAmounts) {
      await test.step(`reject invalid amount ${value}`, async () => {
        // Reload the embedded app document so feedback from the previous attempt
        // cannot satisfy this case. Reloading only the frame, as the popup used
        // to, keeps the catalog selection bound to this exact app id.
        const navigated = page.waitForEvent(
          'framenavigated',
          (navigatedFrame) =>
            navigatedFrame !== page.mainFrame() && navigatedFrame.url().startsWith(releasedOrigin),
        );
        await frame.locator('body').evaluate(() => {
          setTimeout(() => location.reload(), 0);
        });
        await navigated;
        frame = programWindow.frameLocator(`iframe[title="${title}"]`);
        await expect(frame.getByRole('heading', { name: title, exact: true })).toBeVisible();
        const form = ledgerForm(frame);
        const invalidNote = `${note}-无效-${value}`;
        await form.note.fill(invalidNote);
        await form.amount.fill(value);
        await form.save.click();
        const feedback = frame
          .getByText(/(?:金额|小数).*(?:无效|有效|错误|大于|必须|正确|最多)|请输入.*金额/)
          .first();
        await expect
          .poll(
            async () =>
              (await form.amount.evaluate(
                (input: HTMLInputElement, attempted) =>
                  input.value === attempted && !input.validity.valid,
                value,
              )) || (await feedback.isVisible()),
            { message: 'the app reports a rejected amount' },
          )
          .toBe(true);
        await expect(frame.getByText(invalidNote, { exact: true })).toHaveCount(0);
      });
    }

    await test.step('fit the ledger into a 390 px viewport', async () => {
      await page.setViewportSize({ width: 390, height: 850 });
      try {
        await assertSaved(frame, note);
        const measure = () =>
          frame.locator('body').evaluate(() => {
            const { clientWidth, scrollWidth } = document.documentElement;
            return { viewport: innerWidth, overflow: Math.max(0, scrollWidth - clientWidth) };
          });
        // The desktop window shrinks on the page resize, leaving margins around the
        // embedding frame, so the ledger is at most the 390 px page viewport wide.
        let measured: { viewport: number; overflow: number } | undefined;
        await expect
          .poll(
            async () => {
              measured = await measure();
              return measured.viewport <= 390 && measured.overflow === 0;
            },
            { message: 'the embedded ledger fits the 390 px viewport without horizontal overflow' },
          )
          .toBe(true);
        const { viewport, overflow } = measured!;
        expect(overflow, 'the embedded ledger has no horizontal overflow').toBe(0);
        expect(viewport, 'the embedded ledger is at most 390 px wide').toBeLessThanOrEqual(390);
        expect(viewport, 'the embedded ledger is at least 300 px wide').toBeGreaterThanOrEqual(300);
      } finally {
        await page.setViewportSize(desktopViewport);
      }
    });
  } finally {
    await programWindow.getByRole('button', { name: '关闭', exact: true }).click();
  }

  await test.step('restart the Linux workload and read persisted data in a new app session', () =>
    restartLedgerWorkload(
      { orgId: user.orgId, workspaceId: app.workspaceId, appId, versionId, digest },
      async () => {
        const reopened = await openProgram(page, host, versionPath);
        try {
          expect(reopened.origin).not.toBe(releasedOrigin);
          await assertSaved(reopened.frame, note);
          for (const value of invalidAmounts) {
            await expect(
              reopened.frame.getByText(`${note}-无效-${value}`, { exact: true }),
            ).toHaveCount(0);
          }
        } finally {
          await reopened.program.getByRole('button', { name: '关闭', exact: true }).click();
        }
      },
    ));
  expect(generationPosts).toEqual(
    generated ? [`${org}/workspaces/${app.workspaceId}/personal-app-builds`] : [],
  );
});
