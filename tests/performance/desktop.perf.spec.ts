import { expect, test } from '@playwright/test';
import { mockControlPlane, seedSession } from '../e2e/api-mock';

test.describe.configure({ mode: 'serial' });

test('desktop performance budgets', async ({ page }) => {
  test.setTimeout(90_000);

  await mockControlPlane(page);
  await seedSession(page);

  const isCI = Boolean(process.env.CI);
  // Matches OS_ENTRY_MIN_MS in apps/shell/src/App.tsx for production builds.
  const entryDelayMs = 3_000;
  // The original start-up overhead budget still applies, measured after the
  // designed entry delay is removed from the total time to interactive.
  const startupOverheadBudget = isCI ? 3500 : 2500;
  const interactiveBudget = entryDelayMs + startupOverheadBudget;
  const coldOpenBudget = isCI ? 3500 : 2500;
  const warmOpenBudget = isCI ? 1200 : 800;
  // Shared CI runners and Windows dev machines vary by more than the frame
  // budget tolerates during a synthetic drag; open-time and long-frame budgets
  // remain strict, and the floor still catches a genuinely janky desktop.
  const minFps = isCI ? 25 : 40;
  const heapBudgetMB = isCI ? 800 : 600;

  const started = Date.now();
  await page.goto('/console/os');
  await expect(page.locator('.dock-launchpad')).toBeVisible();
  const interactiveMs = Date.now() - started;
  const startupOverheadMs = interactiveMs - entryDelayMs;

  const navigation = await page.evaluate(() => {
    const entry = performance.getEntriesByType('navigation')[0] as
      PerformanceNavigationTiming | undefined;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return {
      domContentLoadedMs: entry?.domContentLoadedEventEnd ?? 0,
      loadMs: entry?.loadEventEnd ?? 0,
      fcpMs: fcp?.startTime ?? 0,
    };
  });

  const dialog = page.getByRole('dialog', { name: '应用市场' });
  const openAppMarket = async () => {
    await page.locator('.dock-launchpad').click({ force: true });
    // Count the real opening animation without Playwright's actionability retry delay.
    await page.locator('.launchpad-inner').evaluate(async (element) => {
      const animations = element
        .getAnimations()
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
      await Promise.all(animations.map((animation) => animation.finished));
    });
    await page
      .getByRole('region', { name: '启动台' })
      .getByRole('button', { name: /^应用市场 / })
      .click();
    await expect(dialog).toBeVisible();
  };

  const coldStart = Date.now();
  await openAppMarket();
  await expect(dialog.getByRole('heading', { name: '应用市场', level: 2 })).toBeVisible();
  const coldOpenMs = Date.now() - coldStart;

  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toHaveCount(0);

  const warmStart = Date.now();
  await openAppMarket();
  const warmOpenMs = Date.now() - warmStart;

  await page.evaluate(() => {
    const target = window as unknown as {
      __deosFrames?: number[];
      __deosMeasure?: boolean;
    };
    target.__deosFrames = [];
    target.__deosMeasure = true;
    let last = performance.now();
    const tick = (now: number) => {
      if (!target.__deosMeasure) {
        return;
      }
      target.__deosFrames?.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const titlebar = dialog.locator('.window-titlebar');
  const box = await titlebar.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 20);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 180, box!.y + 80, { steps: 48 });
  await page.waitForTimeout(120);
  await page.mouse.up();

  const frameStats = await page.evaluate(() => {
    const target = window as unknown as {
      __deosFrames?: number[];
      __deosMeasure?: boolean;
    };
    target.__deosMeasure = false;
    const frames = target.__deosFrames ?? [];
    const total = frames.reduce((sum, value) => sum + value, 0);
    const avgFrameMs = frames.length > 0 ? total / frames.length : 0;
    return {
      frames: frames.length,
      avgFrameMs,
      fps: avgFrameMs > 0 ? 1000 / avgFrameMs : 0,
      longFrames: frames.filter((value) => value > 50).length,
    };
  });

  const otherApps = [
    { name: '文件', pattern: /^文件 / },
    { name: '系统设置', pattern: /^系统设置 / },
  ];
  for (const { name, pattern } of otherApps) {
    await page.locator('.dock-launchpad').click({ force: true });
    await page
      .getByRole('region', { name: '启动台' })
      .getByRole('button', { name: pattern })
      .click();
    await expect(page.getByRole('dialog', { name })).toBeVisible();
  }

  const heapBytes = await page.evaluate(() => {
    const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return memory?.usedJSHeapSize ?? 0;
  });
  const heapMB = heapBytes / (1024 * 1024);

  const report = {
    entryDelayMs,
    interactiveMs,
    startupOverheadMs,
    navigation,
    coldOpenMs,
    warmOpenMs,
    frameStats,
    heapMB: Number(heapMB.toFixed(1)),
    budgets: {
      entryDelayMs,
      startupOverheadBudget,
      interactiveBudget,
      coldOpenBudget,
      warmOpenBudget,
      minFps,
      heapBudgetMB,
    },
  };
  console.log(`PERF_REPORT ${JSON.stringify(report)}`);

  expect(interactiveMs).toBeGreaterThanOrEqual(entryDelayMs);
  expect(startupOverheadMs).toBeLessThan(startupOverheadBudget);
  expect(interactiveMs).toBeLessThan(interactiveBudget);
  expect(coldOpenMs).toBeLessThan(coldOpenBudget);
  expect(warmOpenMs).toBeLessThan(warmOpenBudget);
  expect(frameStats.fps).toBeGreaterThan(minFps);
  expect(frameStats.longFrames).toBeLessThan(6);
  expect(heapMB > 0 ? heapMB : 0).toBeLessThan(heapBudgetMB);
});
