import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.DEOS_WORKSPACE_E2E_URL ?? 'http://127.0.0.1:15375';
const nodeURL = process.env.DEOS_WORKSPACE_E2E_NODE_URL ?? 'http://127.0.0.1:15383';
const executablePath = process.env.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE;

for (const url of [baseURL, nodeURL]) {
  const { hostname, protocol } = new URL(url);
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
    throw new Error('Formal workspace acceptance requires an isolated loopback stack.');
  }
}

if (!process.env.DEOS_WORKSPACE_E2E_EMAIL || !process.env.DEOS_WORKSPACE_E2E_PASSWORD) {
  throw new Error(
    'Set DEOS_WORKSPACE_E2E_EMAIL and DEOS_WORKSPACE_E2E_PASSWORD for the local fixture.',
  );
}

export default defineConfig({
  testDir: './tests/formal-workspace',
  // The *.test.mjs files are node:test suites with their own env gating and
  // invocation; keep Playwright from importing them as browser specs.
  testIgnore: ['**/xunxing-ledger.spec.ts', '**/*.test.mjs'],
  outputDir: './test-results/formal-workspace',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 25_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    launchOptions: { executablePath },
    baseURL,
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
