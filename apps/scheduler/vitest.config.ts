import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { TEST_ENV } from '../../packages/core/test-company';

export default defineConfig({
  resolve: {
    // `@madison/core/<path>` is packages/core, as tsconfig.json's `paths` says.
    alias: [{ find: /^@madison\/core\//, replacement: fileURLToPath(new URL('../../packages/core/', import.meta.url)) }],
  },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**'],
    environment: 'node',
    env: TEST_ENV,
    setupFiles: ['../../packages/core/test-temp.ts'],
    // A few workers on a person's machine, all of them in CI.
    maxWorkers: process.env.CI ? undefined : 2,
  },
});
