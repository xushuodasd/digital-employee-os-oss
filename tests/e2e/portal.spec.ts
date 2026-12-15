import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { demoUser, mockControlPlane, seedSession, viewerUser } from './api-mock';

async function mockWallet(page: Page, orgId: string, loseFirstResponse = false) {
  let balanceMicros = 100_000_000;
  const posts: { key?: string; amountMicros: number }[] = [];
  const entries: {
    id: number;
    requestId: string;
    entryType: string;
    amountMicros: number;
    balanceAfterMicros: number;
    currency: string;
    createdAt: string;
  }[] = [];
  const wallet = () => ({
    orgId,
    currency: 'CNY',
    balanceMicros,
    availableMicros: balanceMicros,
    reservedMicros: 0,
    updatedAt: '2026-11-27T00:00:00Z',
  });
  await page.route(`**/v1/orgs/${orgId}/qiyao/pilot`, (route) =>
    route.fulfill({
      json: {
        status: 'uninvited',
        enforced: false,
        managed: false,
        canOperate: false,
        canRequestCredit: false,
        canViewCreditRequests: false,
      },
    }),
  );
  await page.route(`**/v1/orgs/${orgId}/billing/wallet`, (route) =>
    route.fulfill({ json: wallet() }),
  );
  await page.route(`**/v1/orgs/${orgId}/billing/ledger?*`, (route) =>
    route.fulfill({ json: { items: entries, limit: 20, offset: 0 } }),
  );
  await page.route(`**/v1/orgs/${orgId}/billing/topup`, async (route) => {
    const { amountMicros } = route.request().postDataJSON() as { amountMicros: number };
    const key = route.request().headers()['idempotency-key'];
    posts.push({ key, amountMicros });
    const recorded = entries.find((entry) => entry.requestId === key);
    if (!recorded) {
      balanceMicros += amountMicros;
      entries.unshift({
        id: entries.length + 1,
        requestId: key ?? '',
        entryType: 'recharge',
        amountMicros,
        balanceAfterMicros: balanceMicros,
        currency: 'CNY',
        createdAt: '2026-11-27T00:00:00Z',
      });
    }
    if (loseFirstResponse && posts.length === 1) {
      await route.abort('failed');
      return;
    }
    const snapshot = wallet();
    if (recorded) {
      snapshot.balanceMicros = recorded.balanceAfterMicros;
      snapshot.availableMicros = recorded.balanceAfterMicros;
    }
    await route.fulfill({ json: snapshot });
  });
  return {
    posts,
    charge: (amountMicros: number) => {
      balanceMicros -= amountMicros;
      entries.unshift({
        id: entries.length + 1,
        requestId: 'concurrent-model-charge',
        entryType: 'charge',
        amountMicros: -amountMicros,
        balanceAfterMicros: balanceMicros,
        currency: 'CNY',
        createdAt: '2026-11-27T01:00:00Z',
      });
    },
  };
}

test('public portal routes open while the previous session is still checking', async ({ page }) => {
  await mockControlPlane(page);
  let resumeRestore = () => {};
  const restoreMayFinish = new Promise<void>((resolve) => {
    resumeRestore = resolve;
  });
  await page.route('**/v1/auth/browser/restore', async (route) => {
    await restoreMayFinish;
    await route.fulfill({ status: 401, json: { message: 'No session' } });
  });
  try {
    await page.goto('/');
    await expect(page.locator('.public-site')).toBeVisible();
    await expect(page.getByRole('heading', { name: '登录工作台' })).toHaveCount(0);
  } finally {
    resumeRestore();
  }

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const path of ['/dlc', '/news']) {
    await page.goto(path);
    await expect(page.locator('.public-site')).toBeVisible();
    await expect(
      page.getByRole('heading', {
        name: path === '/dlc' ? 'DLC' : /^七曜最近\s*有哪些更新$/,
        level: 1,
      }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: '登录工作台' })).toHaveCount(0);
    await expect(page.locator('.white-dwarf-scene')).toHaveCount(0);
    await expect(page.locator('.public-starfield-twinkle').first()).toHaveCSS(
      'animation-name',
      path === '/dlc' ? 'public-star-glimmer' : 'none',
    );
  }
  await page.setViewportSize({ width: 320, height: 360 });
  const timeline = page.getByRole('list', { name: '更新记录' });
  await page.getByRole('link', { name: '查看更新' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/news#changelog-entries$/);
  await expect(timeline).toBeFocused();
  const firstUpdate = page.getByRole('heading', { name: '七曜接入组织账号' });
  await expect(firstUpdate).toBeInViewport();
  await page.reload();
  await expect(firstUpdate).toBeInViewport();

  for (const path of ['/news#web-workspace', '/announcements#web-workspace']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/news#web-workspace$/);
    await expect(page.getByRole('heading', { name: 'Web 工作台更新' })).toBeInViewport();
  }
});

test('default login opens personal information for the current account', async ({ page }) => {
  await mockControlPlane(page);
  await page.goto('/');
  await page.getByRole('link', { name: '登录', exact: true }).click();
  await page.getByLabel('邮箱').fill(demoUser.email);
  await page.getByLabel('密码').fill('demo1234');
  await page.getByRole('button', { name: '登录', exact: true }).click();

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole('heading', { name: '个人信息' })).toBeVisible();
  await expect(page.getByText(demoUser.email, { exact: true })).toBeVisible();
  await expect(page.getByText('所有者', { exact: true })).toBeVisible();
  await expect(page.getByText('总部', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto(`/account?userId=${demoUser.id}`);
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(page.getByText(demoUser.email, { exact: true })).toHaveCount(0);
  await page.getByLabel('邮箱').fill(viewerUser.email);
  await page.getByLabel('密码').fill('viewer1234');
  await page.getByRole('button', { name: '登录', exact: true }).click();

  await expect(page.getByRole('heading', { name: '个人信息' })).toBeVisible();
  await expect(page.getByText(viewerUser.email, { exact: true })).toBeVisible();
  await expect(page.getByText(demoUser.email, { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '进入控制台' }).click();
  await expect(page).toHaveURL(/\/console\/os-system$/);
  await expect(page.getByRole('heading', { name: '七曜 OS 系统' })).toBeVisible();
});

test('desktop authorization uses the default login and asks for approval in the account page', async ({
  page,
}) => {
  await mockControlPlane(page);
  let callbacks = 0;
  const loopback = createServer((request, response) => {
    if (request.url?.startsWith('/qiyao/callback?')) callbacks++;
    response.end('Desktop callback');
  });
  await new Promise<void>((resolve, reject) => {
    loopback.once('error', reject);
    loopback.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = loopback.address();
    if (!address || typeof address === 'string') throw new Error('Loopback socket did not open');
    const callback = `http://127.0.0.1:${address.port}/qiyao/callback`;
    const authorizationPath = '/v1/auth/desktop/authorize';
    const requestFields = {
      client_id: 'qiyao-desktop',
      response_type: 'code',
      code_challenge_method: 'S256',
      redirect_uri: callback,
      code_challenge: 'a'.repeat(43),
      state: 'b'.repeat(43),
      device_name: '七曜 Windows',
    };
    const query = new URLSearchParams(requestFields).toString();
    const callbackURL = `${callback}?${new URLSearchParams({ code: 'e2e-code', state: requestFields.state })}`;
    const browserEntry = `${authorizationPath}?${query}`;
    const dialog = page.getByRole('dialog', { name: '是否授权七曜桌面版？' });
    let getCount = 0;
    let approvals = 0;
    let expired = false;

    await page.route(`**${authorizationPath}*`, async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        expect(Object.fromEntries(new URLSearchParams(request.postData() ?? ''))).toEqual({
          ...requestFields,
          csrf: 'demo-grant',
          action: 'continue',
        });
        expect(request.isNavigationRequest()).toBe(true);
        approvals++;
        await route.fulfill({ status: 303, headers: { location: callbackURL } });
        return;
      }
      expect(Object.fromEntries(new URL(request.url()).searchParams)).toEqual(requestFields);
      if (request.isNavigationRequest()) {
        await route.fulfill({
          status: 303,
          headers: { location: `/login#desktop-authorize?${query}` },
        });
        return;
      }
      expect(request.headers().accept).toBe('application/json');
      expect(request.headers().authorization).toBeUndefined();
      getCount++;
      if (expired) {
        await route.fulfill({ status: 401 });
        return;
      }
      await route.fulfill({
        json: {
          csrf: 'demo-grant',
          displayName: demoUser.displayName,
          orgName: '联调组织',
          deviceName: requestFields.device_name,
        },
      });
    });
    await page.goto(browserEntry);
    await expect(page).toHaveURL(/\/login#desktop-authorize\?/);
    await expect(page.getByRole('heading', { name: '登录工作台' })).toBeVisible();
    await expect(page.locator('.login-mark img')).toBeVisible();
    await expect(dialog).toHaveCount(0);

    // A protected account reload carries the grant in the fragment, not "next".
    await page.goto(`/account#desktop-authorize?${query}`);
    await expect(page).toHaveURL(/\/login#desktop-authorize\?/);
    expect(getCount).toBe(0);
    expect(approvals).toBe(0);

    await page.getByLabel('邮箱').fill(demoUser.email);
    await page.getByLabel('密码').fill('demo1234');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/\/account#desktop-authorize\?/);
    await expect(page.locator('#portal-console-main h1')).toHaveText('个人信息');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(demoUser.displayName)).toBeVisible();
    await expect(dialog.getByText('联调组织')).toBeVisible();
    await expect(dialog.getByText(requestFields.device_name)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
    expect(approvals).toBe(0);

    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(page).toHaveURL(/\/account$/);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#portal-console-main')).toBeFocused();
    await page.reload();
    await expect(page.getByRole('heading', { name: '个人信息' })).toBeVisible();
    await expect(dialog).toHaveCount(0);

    await page.goto(browserEntry);
    await expect(page).toHaveURL(/\/account#desktop-authorize\?/);
    await expect(dialog.getByText(demoUser.displayName)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/account$/);
    await expect(dialog).toHaveCount(0);
    expect(approvals).toBe(0);
    expect(callbacks).toBe(0);

    expired = true;
    await page.goto(browserEntry);
    await expect(dialog.getByRole('alert')).toContainText('网页会话已过期');
    await dialog.getByRole('button', { name: '重新登录' }).click();
    await expect(page).toHaveURL(/\/login#desktop-authorize\?/);
    await expect(dialog).toHaveCount(0);
    expired = false;
    await page.getByLabel('邮箱').fill(demoUser.email);
    await page.getByLabel('密码').fill('demo1234');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await expect(page).toHaveURL(/\/account#desktop-authorize\?/);
    await dialog.getByRole('button', { name: '授权并返回七曜' }).click();
    await expect(page).toHaveURL(callbackURL);
    await expect(page.getByText('Desktop callback')).toBeVisible();
    expect(approvals).toBe(1);
    expect(callbacks).toBe(1);

    await page.goBack();
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole('heading', { name: '个人信息' })).toBeVisible();
    await expect(dialog).toHaveCount(0);
  } finally {
    await new Promise<void>((resolve) => loopback.close(() => resolve()));
  }
});

test('DLC loads and downloads only through the signed-in organization', async ({ page }) => {
  await mockControlPlane(page);
  const releasesUrl = `/v1/orgs/${demoUser.orgId}/qiyao/releases`;
  const requested: string[] = [];
  await page.route(/\/v1\/orgs\/[^/]+\/qiyao\/releases(?:\/|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    requested.push(path);
    expect(request.headers().authorization).toBe('Bearer e2e-token');
    if (path === releasesUrl) {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'workbench',
              name: '工作台 DLC',
              description: '工作台工具',
              version: '1.0.0',
              kind: 'dlc',
            },
            {
              id: 'extension',
              name: '单独扩展',
              description: '',
              version: '1.0.0',
              kind: 'extension',
            },
            {
              id: 'qiyao-demo.meeting-actions',
              name: '会议行动项',
              description: '',
              version: '0.1.0',
              kind: 'dlc',
            },
            {
              id: 'qiyao-demo.weekly-outline',
              name: '周报提纲新版',
              description: '',
              version: '0.2.0',
              kind: 'dlc',
            },
          ],
        },
      });
    }
    expect(path).toBe(`${releasesUrl}/workbench/1.0.0`);
    return route.fulfill({ contentType: 'application/vnd.qiyao.dlc+json', body: '{}' });
  });

  await page.goto('/dlc');
  await expect(page.getByRole('link', { name: '登录查看 DLC' })).toBeVisible();
  expect(requested).toEqual([]);
  await page.getByRole('link', { name: '登录查看 DLC' }).click();
  await page.getByLabel('邮箱').fill(demoUser.email);
  await page.getByLabel('密码').fill('demo1234');
  await page.getByRole('button', { name: '登录', exact: true }).click();

  await expect(page).toHaveURL(/\/dlc$/);
  await expect(page.getByRole('heading', { name: '工作台 DLC' })).toBeVisible();
  expect(requested).toEqual([releasesUrl]);

  await page.goto('/dlc?orgId=another-organization');
  await expect(page.getByRole('heading', { name: '工作台 DLC' })).toBeVisible();
  await expect(page.getByText('单独扩展')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '会议行动项', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: '周报提纲新版', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载 工作台 DLC' }).click();
  expect((await download).suggestedFilename()).toBe('workbench-1.0.0.qydlc');
  expect(requested).toEqual([releasesUrl, releasesUrl, `${releasesUrl}/workbench/1.0.0`]);
});

test('omits playback controls when the white dwarf uses the static fallback', async ({ page }) => {
  await mockControlPlane(page);
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto('/');
  await expect(page.locator('.white-dwarf-scene')).toHaveAttribute('data-renderer', 'fallback');
  await expect(page.getByRole('button', { name: /(暂停|播放)动画/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '浏览 DLC' })).toBeVisible();
});

test('keeps the detailed image visible under a bounded transparent effects canvas', async ({
  playwright,
  baseURL,
}) => {
  const browser = await playwright.chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1920, height: 1080 },
      reducedMotion: 'reduce',
    });
    await mockControlPlane(page);
    await page.addInitScript(() => {
      const drawArrays = WebGLRenderingContext.prototype.drawArrays;
      WebGLRenderingContext.prototype.drawArrays = function (...args) {
        drawArrays.apply(this, args);
        const canvas = this.canvas;
        if (!(canvas instanceof HTMLCanvasElement) || !canvas.closest('.white-dwarf-scene')) return;
        const corner = new Uint8Array(4);
        this.readPixels(0, 0, 1, 1, this.RGBA, this.UNSIGNED_BYTE, corner);
        canvas.dataset.effectsCornerAlpha = String(corner[3]);
      };
    });
    await page.goto('/');

    const scene = page.locator('.white-dwarf-scene');
    await expect(scene).toHaveAttribute('data-renderer', 'webgl');
    const plate = scene.locator('img');
    await expect(plate).toBeVisible();
    expect(await plate.evaluate((image: HTMLImageElement) => image.currentSrc)).toMatch(
      /\/white-dwarf-desktop-detail(?:-[^/]+)?\.webp$/,
    );

    const canvas = scene.locator('canvas');
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-effects-corner-alpha', '0');
    const drawing = await canvas.evaluate((element: HTMLCanvasElement) => ({
      alpha: element.getContext('webgl')?.getContextAttributes()?.alpha,
      pixels: element.width * element.height,
    }));
    expect(drawing.alpha).toBe(true);
    expect(drawing.pixels).toBeLessThan(1_252_000);
  } finally {
    await browser.close();
  }
});

test('initializes the white dwarf after a visibility change before the first frame', async ({
  page,
}) => {
  await mockControlPlane(page);
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      this.dataset.startupRequested = 'true';
      return null;
    };
    if (!window.WebGLRenderingContext) Reflect.set(window, 'WebGLRenderingContext', class {});

    const observe = IntersectionObserver.prototype.observe;
    IntersectionObserver.prototype.observe = function (target: Element) {
      observe.call(this, target);
      if (!(target instanceof HTMLElement) || !target.classList.contains('white-dwarf-scene'))
        return;
      queueMicrotask(() => {
        target.dataset.visibilityBeforeStartup = String(
          !target.querySelector('[data-startup-requested]'),
        );
        let hidden = true;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
        Reflect.deleteProperty(document, 'hidden');
      });
    };
  });
  await page.goto('/');
  const scene = page.locator('.white-dwarf-scene');
  await expect(scene).toHaveAttribute('data-visibility-before-startup', 'true');
  await expect(scene.locator('canvas')).toHaveAttribute('data-startup-requested', 'true');
});

test('one confirmed top-up is posted once and retry after reload keeps the same intent', async ({
  page,
}) => {
  await mockControlPlane(page);
  await seedSession(page);
  const { posts, charge } = await mockWallet(page, demoUser.orgId, true);
  await page.goto('/console/credits');
  const form = page.getByRole('region', { name: '人工加款' });
  const balance = page.getByRole('region', { name: '个人额度' });
  await expect(balance).toContainText(/100\.00/);
  await form.getByLabel('加款金额（元）').fill('73.811');
  await form.getByRole('button', { name: '核对金额' }).click();
  await expect(form.getByRole('alert')).toContainText('最多保留两位小数');
  expect(posts).toHaveLength(0);

  await form.getByLabel('加款金额（元）').fill('73.81');
  await form.getByRole('button', { name: '核对金额' }).click();
  await expect(form).toContainText(/确认加款金额.*73\.81/);
  await form.getByRole('button', { name: '确认加款', exact: true }).evaluate((button) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('Expected confirmation button');
    button.click();
    button.click();
  });
  await expect(form.getByRole('alert')).toContainText('请重试同一笔操作');
  expect(posts).toEqual([{ key: expect.any(String), amountMicros: 73_810_000 }]);

  await page.reload();
  await expect(form).toContainText(/待确认结果的加款.*73\.81/);
  await expect(balance).toContainText(/173\.81/);
  charge(1_000_000);
  await form.getByRole('button', { name: '重试这笔加款' }).click();
  await expect(form.getByRole('status')).toContainText(/已加款.*73\.81/);
  await expect(balance).toContainText(/172\.81/);
  const ledger = page.getByRole('region', { name: '最近账单', exact: true });
  await expect(ledger.getByRole('row')).toHaveCount(3);
  await expect(ledger.getByRole('cell', { name: '充值' })).toHaveCount(1);
  expect(posts).toEqual([posts[0], posts[0]]);
});

test('member with only billing.read can see their own organization wallet without a top-up form', async ({
  page,
}) => {
  const user = { ...viewerUser, orgId: 'other-test-organization', permissions: ['billing.read'] };
  await mockControlPlane(page, { user });
  await seedSession(page, user);
  await mockWallet(page, user.orgId);
  await page.goto('/console/credits');
  await expect(page.getByRole('region', { name: '个人额度' })).toContainText(/100\.00/);
  await expect(page.getByRole('heading', { name: '人工加款' })).toHaveCount(0);
  await expect(page.getByText('暂无账单记录。')).toBeVisible();
});

test('account and quota share the mobile settings navigation and expose only permitted pilot balance', async ({
  page,
}) => {
  const user = { ...viewerUser, orgName: '北辰试用组', permissions: [] };
  await mockControlPlane(page, { user });
  await seedSession(page, user);
  await page.setViewportSize({ width: 390, height: 844 });
  let balanceMicros = 20_000_000;
  let availableMicros = 15_000_000;
  let billingCalls = 0;
  await page.route(`**/v1/orgs/${user.orgId}/billing/**`, (route) => {
    billingCalls += 1;
    return route.fulfill({ status: 403 });
  });
  await page.route(`**/v1/orgs/${user.orgId}/qiyao/pilot`, (route) =>
    route.fulfill({
      json: {
        status: 'active',
        tier: 'team',
        enforced: true,
        managed: true,
        canOperate: false,
        canRequestCredit: false,
        canViewCreditRequests: false,
        wallet: {
          currency: 'CNY',
          balanceMicros,
          availableMicros,
          reservedMicros: balanceMicros - availableMicros,
        },
      },
    }),
  );
  await page.goto('/account');
  const settings = page.getByRole('navigation', { name: '控制台导航' });
  await expect(settings.getByRole('link', { name: '个人资料' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('region', { name: '组织与权限' })).toContainText(user.orgName);
  await settings.getByRole('link', { name: '使用与额度' }).press('Enter');
  const meter = page.getByRole('meter', { name: '可用额度占个人额度的比例' });
  await expect(meter).toHaveAttribute('aria-valuenow', '75');
  const balance = page.getByRole('region', { name: '个人额度' });
  await expect(balance.getByRole('heading', { name: '当前通行证' })).toBeVisible();
  await expect(balance).toContainText('可用测试额度');
  await expect(balance).toContainText('15.00');
  await expect(balance.getByText('可用 75%')).toBeVisible();
  await expect(balance.getByRole('link', { name: '查看通行证' })).toHaveAttribute(
    'href',
    '/console/pilot',
  );
  await expect(settings.getByRole('link', { name: '使用与额度' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('region', { name: '最近账单', exact: true })).toContainText(
    '没有查看账单的权限',
  );
  expect(billingCalls).toBe(0);
  expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBe(390);

  balanceMicros = 0;
  availableMicros = 0;
  await page.reload();
  await expect(balance).toContainText('0.00');
  await expect(meter).toHaveCount(0);
});

test('credits keeps a forbidden wallet and a retryable ledger failure distinct', async ({
  page,
}) => {
  await mockControlPlane(page, { user: viewerUser });
  await seedSession(page, viewerUser);
  const billing = `**/v1/orgs/${viewerUser.orgId}/billing`;
  await page.route(`${billing}/wallet`, (route) => route.fulfill({ status: 403 }));
  let ledgerRequests = 0;
  await page.route(`${billing}/ledger?*`, (route) => {
    ledgerRequests += 1;
    return ledgerRequests === 1
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: { items: [], limit: 20, offset: 0 } });
  });
  await page.goto('/console/credits');
  await expect(page.getByRole('region', { name: '个人额度' })).toContainText(
    '没有查看个人额度的权限',
  );
  const ledger = page.getByRole('region', { name: '最近账单', exact: true });
  await expect(ledger.getByRole('alert')).toContainText('账单暂时无法加载');
  await ledger.getByRole('button', { name: '重新加载' }).click();
  await expect(ledger).toContainText('暂无账单记录。');
});
