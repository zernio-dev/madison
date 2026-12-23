import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { KEY, usual } from '../lib/fake';
import { seedSetupDone } from '../lib/seed';
import { freshMadison, ROOT, waitHealthy } from '../lib/stack';
import { shot, signedIn, signInWith } from '../lib/ui';

/**
 * The install in the browser: a second folder of Madison on this computer, next to the data of the running one, as a
 * person who installs again gets it. The one command there is `scripts/setup --web --open` (what `npx @zernio/madison` and
 * install.sh run), in a terminal (MADISON_SETUP_TEST_ANSWERS counts a pipe as one). Setup finds the earlier Madison (this checkout),
 * keeps its data, opens the browser at its address, and waits for the choice of the first page. Keep is the default: the old chat is
 * there. Start fresh asks for the typed word, and then setup deletes the data and starts Madison again, empty.
 * At the end the stack runs from this checkout again, with its own .env and company folder, as the next specs need it.
 */
test.describe.configure({ mode: 'serial' });

const MESSAGE = 'Hello, Madison, from before the install.';
const ANSWER = 'Hello from the fake model.';

let page: Page;
let setup: ChildProcess | null = null;
let said = '';
let ended: Promise<number | null> = Promise.resolve(null);
let opened = '';

async function sessions(p: Page): Promise<string[]> {
  return p.evaluate(async () => {
    const response = await fetch('/api/chat/sessions?limit=50');
    return ((await response.json()) as { items: { id: string }[] }).items.map((item) => item.id);
  });
}
const earlier = (p: Page) => p.getByRole('group', { name: 'Earlier data' });

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
});

test.afterAll(async () => {
  setup?.kill('SIGINT');
  await page?.context().close();
  // The stack of this checkout again: its own .env and company folder. Its volumes are the new ones of the fresh start.
  waitHealthy();
});

test('the first chat answers, in the Madison that is there before', async () => {
  await signedIn(page);
  seedSetupDone();
  await page.goto('/chat');
  const chat = page.getByRole('region', { name: 'Chat with Madison' });
  await expect(chat).toBeVisible({ timeout: 60_000 });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(MESSAGE);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(chat).toContainText(ANSWER, { timeout: 120_000 });
  expect(await sessions(page)).toHaveLength(1);
});

test('the one command in a new folder keeps the earlier data, opens the browser at its address, and waits', async () => {
  const folder = join(mkdtempSync(join(tmpdir(), 'madison-again-')), 'madison');
  execFileSync('git', ['clone', '-q', ROOT, folder]);
  // The browser of this computer: it writes down what it was asked to open.
  const bin = join(folder, '..', 'bin');
  mkdirSync(bin);
  opened = join(folder, '..', 'opened');
  writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$*" >> '${opened}'\n`);
  chmodSync(join(bin, 'xdg-open'), 0o755);
  setup = spawn(join(folder, 'scripts/setup'), ['--web', '--open'], {
    cwd: folder,
    // The suite's compose files (the fake Zernio API and the fake model), as for this checkout.
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DISPLAY: ':99', MADISON_SETUP_TEST_ANSWERS: '1', NO_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  setup.stdout?.on('data', (chunk) => (said += chunk));
  setup.stderr?.on('data', (chunk) => (said += chunk));
  ended = new Promise((resolve) => setup?.on('close', resolve));
  await expect.poll(() => said, { timeout: 15 * 60_000, intervals: [2_000] }).toContain('Waiting for your choice there');
  expect(said).toMatch(/Found the earlier Madison in [^\n]*\. Its data stays/);
  expect(readFileSync(opened, 'utf8')).toBe('http://127.0.0.1:3000\n');
  expect(said).not.toMatch(/MADISON_SETUP_TOKEN=|Bearer/);
});

test('keep is the default: the old chat is there, and the first page offers to start fresh', async () => {
  // Still logged in: the session is in the kept data, and the copied .env has the same secret.
  await page.goto('/');
  await expect(earlier(page)).toContainText('kept it', { timeout: 60_000 });
  await expect(earlier(page).getByRole('button', { name: 'Keep it' })).toBeVisible();
  // (Claude Code's row is on the story's Claude step, which needs an ad account first: 08-web-onboarding checks it.)
  await shot(page, 'earlier-data-kept');
  const kept = await sessions(page);
  expect(kept).toHaveLength(1);
  await page.goto(`/chat?conversation=${kept[0]}`);
  const chat = page.getByRole('region', { name: 'Chat with Madison' });
  await expect(chat).toContainText(MESSAGE, { timeout: 60_000 });
  await expect(chat).toContainText(ANSWER);
});

test('start fresh asks in a modal for the typed word, and then setup deletes the data and starts Madison empty', async () => {
  await page.goto('/');
  // The confirm is a modal: Escape closes it and deletes nothing.
  await earlier(page).getByRole('button', { name: 'Start fresh' }).click();
  const modal = page.getByRole('dialog', { name: 'Delete the earlier data?' });
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(earlier(page)).toContainText('kept it');
  await earlier(page).getByRole('button', { name: 'Start fresh' }).click();
  const go = modal.getByRole('button', { name: 'Delete', exact: true });
  await expect(modal).toContainText('the database (the chats, reports, rules and findings');
  await expect(go).toBeDisabled();
  await modal.getByLabel('Type delete to confirm').fill('yes');
  await expect(go).toBeDisabled();
  await shot(page, 'earlier-data-confirm');
  await modal.getByLabel('Type delete to confirm').fill('delete');
  await go.click();
  await expect(modal).toHaveCount(0);
  await expect(earlier(page)).toContainText('deletes the earlier data now', { timeout: 30_000 });
  await shot(page, 'earlier-data-fresh');
  // Setup took the choice, deleted the volumes by name, and started Madison again.
  const code = await Promise.race([ended, new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), 10 * 60_000))]);
  expect(code, said.slice(-2000)).toBe(0);
  expect(said).toContain('You chose to start fresh, in the browser.');
  expect(said).toMatch(/Deleted the volume madison_postgres\./);
  expect(said).toContain('Madison started fresh, with no data.');
  setup = null;
  // Empty: the old session is gone, so the person logs in again, and there is no chat and no earlier data.
  await signInWith(page, KEY);
  await inTheApp(page);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
  await expect(earlier(page)).toHaveCount(0);
  expect(await sessions(page)).toHaveLength(0);
  expect(existsSync(opened)).toBe(true);
});
