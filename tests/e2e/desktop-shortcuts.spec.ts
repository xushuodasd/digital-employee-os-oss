import { expect, test, type Page } from '@playwright/test';
import { demoUser, mockControlPlane, seedSession } from './api-mock';

const ACCOUNT_STORAGE_KEY = `deos.desktop.v2:${encodeURIComponent(demoUser.orgId)}:${encodeURIComponent(demoUser.id)}`;
// Vite emits the lazy desktop entry as Desktop-<contenthash>.js.
const DESKTOP_CHUNK_BASENAME = /^Desktop-[A-Za-z0-9_-]+\.js$/;

async function openDesktopWithPausedClock(page: Page) {
  await page.clock.install();
  await mockControlPlane(page);
  await seedSession(page);
  let finishSessionCheck!: () => void;
  const checking = new Promise<void>((resolve) => {
    finishSessionCheck = resolve;
  });
  await page.route('**/v1/me', async (route) => {
    await checking;
    await route.fallback();
  });
  await page.goto('/console/os');
  await expect(page.getByText('正在恢复会话…')).toBeVisible();
  // Freeze before the signed-in state starts the gate's timer.
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  finishSessionCheck();
  await expect(page.getByText('正在打开工作区…')).toBeVisible();
}

async function verifyEntryDuration(page: Page) {
  const entry = page.getByText('正在打开工作区…');
  await page.clock.fastForward(2999);
  await expect(entry).toBeVisible();
  await expect(page.locator('.desktop-surface')).toHaveCount(0);
  await page.clock.fastForward(1);
  await expect(entry).toBeHidden();
  // Lazy loading may commit on a later animation frame.
  await page.clock.resume();
  await expect(page.locator('.desktop-surface')).toBeVisible();
  await expect(page.locator('.boot-screen')).toHaveCount(0);
}

test.describe('desktop entry animation', () => {
  test('plays the boot animation for the full three seconds', async ({ page }) => {
    await openDesktopWithPausedClock(page);
    await expect(page.locator('.boot-logo')).toHaveText('七曜');

    const animatedParts = [
      ['.boot-halo', 'boot-halo'],
      ['.boot-mark', 'boot-float'],
      ['.boot-progress-bar', 'boot-progress'],
    ] as const;
    for (const [selector, animationName] of animatedParts) {
      await expect(page.locator(selector)).toHaveCSS('animation-name', animationName);
    }

    await verifyEntryDuration(page);
  });

  test('loads the desktop bundle during the boot animation without rendering it early', async ({
    page,
  }) => {
    const scriptResponses: { pathname: string; ok: boolean }[] = [];
    page.on('response', (response) => {
      if (response.request().resourceType() === 'script') {
        scriptResponses.push({
          pathname: new URL(response.url()).pathname,
          ok: response.ok(),
        });
      }
    });

    await openDesktopWithPausedClock(page);

    // The gate clock is still paused, so the chunk must arrive before the
    // three-second entry timer can run. Only a successful response for the
    // exact generated Desktop-<hash>.js chunk counts; an entry dependency or
    // preloaded module must not stand in for the desktop bundle.
    await expect
      .poll(
        () =>
          scriptResponses.filter(
            ({ pathname, ok }) =>
              ok && DESKTOP_CHUNK_BASENAME.test(pathname.split('/').pop() ?? ''),
          ).length,
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect(page.locator('.boot-screen')).toBeVisible();
    await expect(page.locator('.desktop-surface')).toHaveCount(0);

    await verifyEntryDuration(page);
  });
});

test.describe('routes outside the OS workspace', () => {
  test('do not wait for the entry gate', async ({ page }) => {
    await mockControlPlane(page);
    // Shorter than the 3s gate, so a regression that applies it here fails.
    const shortTimeout = { timeout: 2_500 };

    await page.goto('/');
    await expect(page.locator('.public-header')).toBeVisible(shortTimeout);
    await expect(page.locator('.boot-screen')).toHaveCount(0);

    await page.goto('/login');
    await expect(page.locator('.login-screen')).toBeVisible(shortTimeout);
    await expect(page.locator('.boot-screen')).toHaveCount(0);

    await seedSession(page);
    await page.goto('/account');
    await expect(page.locator('.portal-console')).toBeVisible(shortTimeout);
    await expect(page.locator('.boot-screen')).toHaveCount(0);
  });
});

test.describe('desktop shortcuts under reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('keeps the boot screen static for three seconds and drags shortcuts on the grid', async ({
    page,
  }) => {
    await openDesktopWithPausedClock(page);
    const boot = page.locator('.boot-screen');
    await expect(page.locator('.boot-logo')).toHaveText('七曜');

    // Normalize the computed background through a canvas so both rgb() and
    // oklch() serializations end up as measurable sRGB channels.
    const background = await boot.evaluate((element) => {
      const value = getComputedStyle(element).backgroundColor;
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext('2d');
      if (!context) {
        return { value, rgb: null };
      }
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const data = context.getImageData(0, 0, 1, 1).data;
      return { value, rgb: [data[0], data[1], data[2]] };
    });
    expect(background.value).not.toBe('');
    expect(background.rgb).not.toBeNull();
    const [red, green, blue] = background.rgb ?? [];
    expect(red).toBeLessThan(40);
    expect(green).toBeLessThan(40);
    expect(blue).toBeLessThan(40);

    for (const selector of ['.boot-screen', '.boot-halo', '.boot-mark', '.boot-progress-bar']) {
      const styles = await page.locator(selector).evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          animationName: computed.animationName,
          transitionDuration: computed.transitionDuration,
          transitionProperty: computed.transitionProperty,
        };
      });
      expect(styles.animationName).toBe('none');
      const durations = styles.transitionDuration.split(',').map((value) => value.trim());
      expect(durations.every((value) => value === '0s')).toBe(true);
    }

    await verifyEntryDuration(page);

    const shortcut = page.locator('button[aria-label="打开系统设置"]');
    const before = await shortcut.boundingBox();
    if (!before) throw new Error('desktop shortcut has no bounding box');
    const startX = before.x + before.width / 2;
    const startY = before.y + before.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 72, startY + 72, { steps: 6 });
    await page.mouse.up();

    // 网格现在铺满左侧信息列右侧到窗口右边缘，不再固定为三列栏，因此位置
    // 断言改为相对位移：拖拽左移一格、下移一格后，图标分别向左 72px、向下 72px。
    await expect
      .poll(
        async () => {
          const after = await shortcut.boundingBox();
          return after
            ? { dx: Math.round(after.x - before.x), dy: Math.round(after.y - before.y) }
            : null;
        },
        { timeout: 5_000 },
      )
      .toEqual({ dx: -72, dy: 72 });

    await expect
      .poll(
        async () =>
          page.evaluate((storageKey) => {
            const raw = window.localStorage.getItem(storageKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
              shortcuts?: Record<string, { col: number; row: number }>;
            };
            return parsed.shortcuts?.['system-settings'] ?? null;
          }, ACCOUNT_STORAGE_KEY),
        { timeout: 5_000 },
      )
      .toEqual({ col: 1, row: 3 });
  });

  test('drags a shortcut to the leftmost column of the desktop grid', async ({ page }) => {
    await openDesktopWithPausedClock(page);
    await verifyEntryDuration(page);

    const shortcut = page.locator('button[aria-label="打开系统设置"]');
    const grid = page.locator('.desktop-shortcuts-grid');
    const gridBox = await grid.boundingBox();
    if (!gridBox) throw new Error('shortcut grid has no bounding box');
    const columns = Math.floor(gridBox.width / 72); // 视口 1440 时约 13

    const box = await shortcut.boundingBox();
    if (!box) throw new Error('desktop shortcut has no bounding box');
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(gridBox.x + 36, gridBox.y + 36, { steps: 6 });
    await page.mouse.up();

    // 拖到网格左上角后，镜像布局把图标吸附到最右侧逻辑列（col = columns - 1），
    // 视觉上位于网格最左侧一行。
    await expect
      .poll(
        async () => {
          const after = await shortcut.boundingBox();
          return after ? Math.round(Math.abs(after.x - gridBox.x)) : null;
        },
        { timeout: 5_000 },
      )
      .toBeLessThanOrEqual(1);

    await expect
      .poll(
        async () =>
          page.evaluate((storageKey) => {
            const raw = window.localStorage.getItem(storageKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
              shortcuts?: Record<string, { col: number; row: number }>;
            };
            return parsed.shortcuts?.['system-settings'] ?? null;
          }, ACCOUNT_STORAGE_KEY),
        { timeout: 5_000 },
      )
      .toEqual({ col: columns - 1, row: 0 });
  });
});
