import { defineConfig } from '@playwright/test';

import { PARTS } from './parts.mjs';

// E2E_PART: the part of the suite to run (./parts.mjs, the matrix of .github/workflows/e2e.yml). Not set: every spec.
const part = process.env.E2E_PART;
if (part && !PARTS[part]) throw new Error(`E2E_PART is ${part}. The parts of e2e/parts.mjs: ${Object.keys(PARTS).join(', ')}`);

/**
 * One worker, in the order of the file names: the specs share one running compose stack, and each says what state it needs
 * (`lib/stack.ts`). `MADISON_URL` is where Madison answers.
 */
export default defineConfig({
  testDir: './tests',
  ...(part ? { testMatch: PARTS[part].map((file) => `**/${file}`) } : {}),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // The providers part walks the login, then the whole set-up eight times, each on a stack started again, and then the errors.
  globalTimeout: (part === 'providers' ? 60 : 40) * 60_000,
  timeout: 3 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.MADISON_URL ?? 'http://127.0.0.1:3000',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
