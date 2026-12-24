import { defineConfig } from '@playwright/test';

import { CHAT_PARTS } from '../parts.mjs';

// E2E_CHAT_PART: the part to run (../parts.mjs, the matrix of the job `cloud-chat`). Not set: every spec.
const part = process.env.E2E_CHAT_PART;
if (part && !CHAT_PARTS[part])
  throw new Error(`E2E_CHAT_PART is ${part}. The parts of e2e/parts.mjs: ${Object.keys(CHAT_PARTS).join(', ')}`);

/**
 * The suite of cloud chats (the job `cloud-chat` of .github/workflows/e2e.yml): one browser, the checks in order, on the Workers that
 * start.sh runs. A chat's turn starts a sandbox container, so its answer takes longer than on the compose stack.
 */
export default defineConfig({
  testDir: '.',
  testMatch: part ? CHAT_PARTS[part] : '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  globalTimeout: 27 * 60_000,
  timeout: 4 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: '../playwright-report' }],
    ...(part ? [['../lib/ran.mjs', { files: CHAT_PARTS[part] }] as const] : []),
  ],
  outputDir: '../test-results',
  use: {
    baseURL: 'http://127.0.0.1:3100',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
