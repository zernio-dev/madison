import { defineConfig } from '@playwright/test';

/**
 * The smoke test of a hosted Madison after each deploy (.github/workflows/cloud-deploy.yml): one browser, the checks in
 * order, against the deployed app at `SMOKE_URL`. No trace and no video: a trace would hold the session cookie. A failed
 * check keeps a screenshot of the page (the test workspace's only).
 */
export default defineConfig({
  testDir: '.',
  testMatch: 'smoke.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Under the test session's 15 min (apps/web/scripts/cloud-smoke-session.ts): a check after that would run logged out. A
  // backstop only: the checks' own limits are for the worst case, and all of them end in a few minutes when all is well.
  globalTimeout: 14 * 60_000,
  timeout: 2 * 60_000,
  expect: { timeout: 30_000 },
  reporter: [['./smoke-reporter.ts']],
  outputDir: './test-results',
  use: {
    baseURL: process.env.SMOKE_URL,
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
