import { defineConfig, devices } from '@playwright/test';

// Playwright 1.65 captures the page's ARIA tree on failure even with tracing
// off. Disable that snapshot as this test displays real account and model data.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

const baseURL = process.env.DEOS_WORKSPACE_E2E_URL ?? 'http://127.0.0.1:5173';
const { protocol, hostname, username, password } = new URL(baseURL);
if (
  protocol !== 'http:' ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(hostname) ||
  username ||
  password
) {
  throw new Error('The ledger acceptance requires a local HTTP WebOS.');
}

export default defineConfig({
  testDir: './tests/formal-workspace',
  testMatch: '**/xunxing-ledger.spec.ts',
  outputDir: './test-results/xunxing-ledger',
  preserveOutput: 'never',
  workers: 1,
  retries: 0,
  timeout: 900_000,
  expect: { timeout: 25_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
