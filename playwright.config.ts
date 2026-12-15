import { defineConfig, devices } from '@playwright/test';

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  expect: { timeout: 15_000 },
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
  webServer: [
    {
      command: `npm run build && npm run preview --workspace @deos/shell -- --host 127.0.0.1 --port ${port}`,
      url: baseURL,
      timeout: 120_000,
    },
    {
      command: 'node tests/fixtures/remote-app/server.mjs',
      url: 'http://127.0.0.1:4174/healthz',
      timeout: 30_000,
    },
  ],
});
