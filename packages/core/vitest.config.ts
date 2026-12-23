import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { TEST_ENV } from './test-company';

export default defineConfig({
  resolve: {
    // `@madison/core/<path>` is this folder, as tsconfig.json's `paths` says.
    alias: [{ find: /^@madison\/core\//, replacement: fileURLToPath(new URL('./', import.meta.url)) }],
  },
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**'],
    environment: 'node',
    env: TEST_ENV,
    setupFiles: ['./test-temp.ts'],
    // A few workers on a person's machine, all of them in CI.
    maxWorkers: process.env.CI ? undefined : 2,
  },
});
