import { defineConfig, devices } from '@playwright/test';

// Real-stack browser coverage: no API mocks. scripts/real-stack-e2e.mjs owns the
// disposable Postgres and control-plane; this config only builds/previews the
// shell with /v1 proxied to that server.
const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;
const apiTarget = 'http://127.0.0.1:8081';

export default defineConfig({
  testDir: './tests/e2e-real-stack',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: [['list']],
  expect: { timeout: 20_000 },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    command: `npm run build && npm run preview --workspace @deos/shell -- --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: false,
    env: {
      DEOS_API_TARGET: apiTarget,
    },
  },
});
