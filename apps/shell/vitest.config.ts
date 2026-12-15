import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
      '@deos/ui': path.resolve(rootDir, '../../packages/ui/src/index.tsx'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    css: true,
    // Windows runs the full suite under parallel load; history-heavy UI tests
    // regularly exceed the 5s default without failing. Keep the ceiling well
    // above their worst observed run so load spikes do not turn them red.
    testTimeout: 30_000,
  },
});
