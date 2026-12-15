import { chromium } from 'playwright-core';

const snapshotOrigin = 'https://snapshot.invalid/';
const viewCSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'";

function boundedText(value, maxBytes) {
  const normalized = value
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/[^\P{Cc}\n]/gu, '')
    .trim();
  return new TextDecoder().decode(Buffer.from(normalized).subarray(0, maxBytes - 3));
}

// Render an already verified response in Chromium. The only fulfilled request
// is an in-memory document. Even same-origin assets and navigation are blocked.
export async function renderPage(html) {
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: true,
    timeout: 7500,
    args: [
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-dev-shm-usage',
    ],
  });
  try {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    let initial = true;
    await page.route('**/*', async (route) => {
      const request = route.request();
      if (
        !initial ||
        request.url() !== snapshotOrigin ||
        !request.isNavigationRequest() ||
        request.method() !== 'GET'
      ) {
        await route.abort();
        return;
      }
      initial = false;
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': viewCSP },
        body: html,
      });
    });
    await page.goto(snapshotOrigin, { waitUntil: 'domcontentloaded' });
    if (page.url() !== snapshotOrigin) throw new Error('snapshot page redirected');
    return {
      title: boundedText(await page.title(), 512),
      text: boundedText(await page.locator('body').innerText(), 12 * 1024),
    };
  } finally {
    await browser.close();
  }
}
