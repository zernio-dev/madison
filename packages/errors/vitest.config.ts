import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node', maxWorkers: process.env.CI ? undefined : 2 },
});
