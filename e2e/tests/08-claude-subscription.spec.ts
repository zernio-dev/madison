import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { KEY, usual } from '../lib/fake';
import { chooseAdAccount, finishSetup, modelBar, modelPanel, storyStep } from '../lib/flow';
import { compose, freshMadison, ROOT, waitHealthy } from '../lib/stack';
import { shot, signInWith } from '../lib/ui';

// "Use your Claude subscription" in the panel of the model, from the bar over Monitoring: the login at Anthropic in a window of its own, with no terminal.
// The container `claude-login` runs a stand-in of Claude Code (.github/fake-model/claude), and the two pages of Anthropic are
// answered here, so nothing leaves this computer. The way back is the real one: the browser opens the port of the login container.
test.describe.configure({ mode: 'serial' });

const ENV = join(ROOT, '.env');
const LOGIN_LINE = /^CLAUDE_CODE_OAUTH_TOKEN=.*\n/m;
const START = 'Use your Claude subscription';

let context: BrowserContext;
let page: Page;
let envBefore = '';
/** The links that Anthropic's page got: each has the state and the port of one login. */
const links: URL[] = [];
const row = (p: Page = page) => p.getByRole('group', { name: 'Claude', exact: true });
const button = (name: string) => row().getByRole('button', { name, exact: true });
const loginLogs = () => compose('logs', '--no-color', 'claude-login', 'web');
const back = (link: URL) => link.searchParams.get('redirect_uri')!;

/** The login page of Anthropic, as this suite plays it: it sends the browser back with a good code, a bad one, or a refusal. */
async function playAnthropic(on: BrowserContext): Promise<void> {
  await on.route('https://claude.com/**', async (route) => {
    const link = new URL(route.request().url());
    links.push(link);
    const to = (query: string) => `${back(link)}?${query}&state=${link.searchParams.get('state')}`;
    await route.fulfill({
      contentType: 'text/html',
      headers: { 'cross-origin-opener-policy': 'same-origin' },
      body: `<h1>Log in to Claude Code</h1><a href="${to('code=good-code')}">Authorize</a> <a href="${to('code=bad-code')}">Bad code</a> <a href="${to('error=access_denied')}">Decline</a>`,
    });
  });
  await on.route('https://platform.claude.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>You are logged in</h1>' }),
  );
}

/** Monitoring with the panel of the model open. */
async function openPanel(p: Page): Promise<void> {
  if (new URL(p.url()).pathname !== '/') await p.goto('/');
  await p.getByRole('button', { name: 'Choose a model' }).click({ timeout: 60_000 });
  await expect(row(p).getByRole('button', { name: START, exact: true })).toBeVisible({ timeout: 60_000 });
}

/** Presses the button, and gives the window with Anthropic's page. */
async function openLogin(name = START): Promise<Page> {
  const opened = context.waitForEvent('page');
  await button(name).click();
  const popup = await opened;
  await expect(popup.getByRole('heading', { name: 'Log in to Claude Code' })).toBeVisible({ timeout: 60_000 });
  await expect(row().getByRole('status')).toHaveText('Log in to Claude Code on Anthropic’s page.');
  return popup;
}

/** Whether something answers at the address where the last login came back to. */
const answers = async () => {
  try {
    await fetch(back(links.at(-1)!), { signal: AbortSignal.timeout(5_000) });
    return true;
  } catch {
    return false;
  }
};

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  envBefore = readFileSync(ENV, 'utf8');
  writeFileSync(ENV, envBefore.replace(LOGIN_LINE, ''));
  waitHealthy();
  context = await browser.newContext();
  await playAnthropic(context);
  page = await context.newPage();
  await signInWith(page, KEY);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  const next = storyStep(page, 1).getByRole('button', { name: 'Continue', exact: true });
  await expect(next).toBeEnabled({ timeout: 120_000 });
  await next.click();
  await finishSetup(page);
  await openPanel(page);
});

test.afterAll(async () => {
  await context?.close();
  if (envBefore) writeFileSync(ENV, envBefore);
  // The made-up login of the stand-in, in the volume of Claude Code.
  compose('exec', '-T', '-u', 'claude', 'agent', 'rm', '-f', '/data/claude/.claude/.credentials.json');
  waitHealthy();
});

test('the API key comes first, and there is no command for a terminal', async () => {
  await expect(row().locator('input#anthropic-key')).toBeVisible();
  await expect(row().locator('code')).toHaveCount(0);
  await expect(row()).not.toContainText('terminal');
  await shot(page, 'button');
});

test('Cancel ends the login: its port closes, and a new login has a new link', async () => {
  const popup = await openLogin();
  await shot(page, 'waiting');
  await button('Cancel').click();
  await expect(button(START)).toBeVisible();
  await expect.poll(answers, { timeout: 15_000 }).toBe(false);
  await popup.close();
  const before = links.at(-1)!.searchParams.get('state');
  const again = await openLogin();
  expect(links.at(-1)!.searchParams.get('state')).not.toBe(before);
  await again.close();
  await button('Cancel').click();
});

test('a refusal, and a code that Anthropic does not take: one line, and Try again', async () => {
  let popup = await openLogin();
  await popup.getByRole('link', { name: 'Decline' }).click();
  await expect(row()).toContainText('The login was refused at Anthropic.', { timeout: 30_000 });
  await shot(page, 'refused');
  await popup.close();

  popup = await openLogin('Try again');
  await popup.getByRole('link', { name: 'Bad code' }).click();
  await expect(row()).toContainText('The login did not finish.', { timeout: 30_000 });
  await expect(row().locator('input#anthropic-key')).toBeVisible();
  await popup.close();
});

test('the time limit: one line, and Try again', async () => {
  const popup = await openLogin('Try again');
  // The service says this after 10 minutes (its own test has the limit); the page gets it here at once.
  await page.route('**/api/claude-login/sign-in', (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { signIn: { state: 'failed', reason: 'expired' } } }) : route.continue(),
  );
  await expect(row()).toContainText('The time for the login is over.', { timeout: 30_000 });
  await page.unroute('**/api/claude-login/sign-in');
  await popup.close();
});

test('a person who leaves the page ends the login', async ({ browser }) => {
  // A context of its own, with no route: Playwright can drop a request that it catches from a page that goes away, and the page
  // ends the login with such a request. The window is blocked, so nothing here goes to Anthropic.
  const own = await browser.newContext({ storageState: await context.storageState() });
  const leaving = await own.newPage();
  await leaving.addInitScript(() => {
    window.open = () => null;
  });
  await leaving.goto('/');
  await openPanel(leaving);
  await row(leaving).getByRole('button', { name: START, exact: true }).click();
  const link = row(leaving).getByRole('link', { name: 'Open Anthropic’s login' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  links.push(new URL((await link.getAttribute('href'))!));
  expect(await answers()).toBe(true);
  await leaving.goto('/settings');
  await expect.poll(answers, { timeout: 15_000 }).toBe(false);
  await own.close();
  await page.reload();
  await openPanel(page);
});

test('with the login container down, Madison runs, and the page says to use the API key', async () => {
  compose('stop', 'claude-login');
  try {
    await button(START).click();
    await expect(row()).toContainText('The Claude login does not run in this Madison now. Use an Anthropic API key.', { timeout: 60_000 });
    await expect(row().locator('input#anthropic-key')).toBeVisible();
    await shot(page, 'not-there');
  } finally {
    waitHealthy();
  }
});

test('a login from a page of another site is refused', async () => {
  for (const method of ['POST', 'DELETE']) {
    const answer = await context.request.fetch('/api/claude-login/sign-in', { method, headers: { origin: 'https://evil.example' } });
    expect(answer.status()).toBe(403);
  }
});

test('a blocked window: a link opens the page, and after the login the panel closes by itself', async () => {
  await page.evaluate(() => {
    window.open = () => null;
  });
  await button('Try again').click();
  await expect(row()).toContainText('Your browser blocked the window.', { timeout: 60_000 });
  await shot(page, 'blocked');
  const opened = context.waitForEvent('page');
  await row().getByRole('link', { name: 'Open Anthropic’s login' }).click();
  const popup = await opened;
  await popup.getByRole('link', { name: 'Authorize' }).click();
  await expect(popup.getByRole('heading', { name: 'You are logged in' })).toBeVisible({ timeout: 30_000 });

  // The agent asked Claude Code and sent one short message with the new login. Nobody pressed anything here.
  await expect(modelPanel(page)).toHaveCount(0, { timeout: 120_000 });
  await expect(modelBar(page)).toHaveCount(0, { timeout: 60_000 });
  // Claude answered with it: the notice of a login that nobody could check stays open when there is one.
  await expect(page.getByText('could not check the login')).toHaveCount(0);
  await shot(page, 'connected');
  await expect.poll(answers, { timeout: 15_000 }).toBe(false);
  await popup.close();

  // Nothing of any login is in a log: no link, no state, no code.
  const logs = loginLogs();
  expect(logs).toContain('claude login: signed_in');
  for (const secret of ['good-code', 'bad-code', 'oauth/authorize', ...links.map((link) => link.searchParams.get('state')!)])
    expect(logs).not.toContain(secret);
});
