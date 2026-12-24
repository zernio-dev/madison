import { readFileSync, statSync } from 'node:fs';

import { expect, type Page, test } from '@playwright/test';

import { onTheLoginPage } from '../lib/account-menu';
import { fake, usual } from '../lib/fake';
import { fakeTurnstile, type Person } from '../lib/google';
import { ask, callTool, startChat, TURN_FAILED } from './chat';
import { KEY_MISSING, newOwner, openApp, skipSetup, storeKeyThatDoesNotOpen } from './people';

// The seconds after a deploy: the page is new, and the place that answers does not have a new file of it yet (404). The page repairs
// itself (apps/web/libs/missing-file.ts). On the built app of the cloud, because each build loads its files in its own way.

const CLIENT = new URL('../../apps/web/dist/client/', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, CLIENT), 'utf8'));
/** The first script of the app: without it the page shows, and no button works. */
const FIRST_SCRIPT = `/${read('vinext-client-entry-manifest.json').appBrowserEntry}`;
/** Madison's page for an error of the whole app, which loads with every page: without it the page breaks. */
const ERROR_PAGE = `/${Object.entries<{ file: string }>(read('.vite/manifest.json')).find(([name]) => name.endsWith('/global-error'))![1].file}`;
/** The look of the whole app: without it the page works, with no style. */
const STYLE = `/${Object.values<{ css?: string[] }>(read('.vite/manifest.json'))
  .flatMap(({ css = [] }) => css)
  .reduce((a, b) => (statSync(new URL(a, CLIENT)).size > statSync(new URL(b, CLIENT)).size ? a : b))}`;
const BROKEN = 'This page couldn’t load';

/** The file answers 404 the first `times` times. Returns how often the browser loaded the page. */
async function without(page: Page, file: string, times: number): Promise<() => number> {
  let left = times;
  let loads = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads += 1;
  });
  await page.route(
    (url) => url.pathname === file,
    (route) => (left-- > 0 ? route.fulfill({ status: 404, body: 'Not Found' }) : route.continue()),
  );
  return () => loads;
}

/** The scripts of the page run: only they load Turnstile. */
const alive = (page: Page) => expect.poll(() => page.evaluate(() => 'turnstile' in window), { timeout: 30_000 }).toBe(true);

test.beforeEach(({ page }) => fakeTurnstile(page));

for (const [name, file] of [
  ['the page for errors', ERROR_PAGE],
  ['the first script', FIRST_SCRIPT],
] as const) {
  test(`${name} is missing once: the page loads again by itself, and works`, async ({ page }) => {
    const loads = await without(page, file, 1);
    await page.goto('/');
    await expect.poll(loads, { timeout: 15_000 }).toBe(2);
    await onTheLoginPage(page);
    await alive(page);
    await expect(page.getByText(BROKEN)).toHaveCount(0);
  });
}

test('a file that stays missing: three tries, then the error page, and no loop', async ({ page }) => {
  const loads = await without(page, ERROR_PAGE, Number.POSITIVE_INFINITY);
  await page.goto('/');
  await expect.poll(loads, { timeout: 60_000 }).toBe(4);
  await expect(page.getByText(BROKEN)).toBeVisible();
  // Longer than the longest wait.
  await page.waitForTimeout(15_000);
  expect(loads()).toBe(4);
});

test('after a click the page stays as it is', async ({ page }) => {
  const loads = await without(page, ERROR_PAGE, 1);
  // The page asks for the file once more before it loads again: the answer comes after the click.
  let clicked = () => {};
  const click = new Promise<void>((resolve) => (clicked = resolve));
  await page.route(
    (url) => url.pathname === ERROR_PAGE,
    async (route) => {
      if (route.request().resourceType() === 'fetch') await click;
      await route.fallback();
    },
  );
  await page.goto('/');
  await page.getByText(BROKEN).click();
  clicked();
  await page.waitForTimeout(5_000);
  expect(loads()).toBe(1);
});

test('a click after the new load began stops it', async ({ page }) => {
  const loads = await without(page, ERROR_PAGE, 1);
  await page.goto('/');
  // The new page is slow: the old one is in view until its answer comes.
  await page.route(
    (url) => url.pathname === '/',
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await route.continue().catch(() => {});
    },
  );
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  // The new load has not begun: the slow answer and the mark are of the first page.
  expect(loads()).toBe(1);
  await expect.poll(loads, { timeout: 15_000 }).toBe(2);
  await page.mouse.click(5, 5);
  await page.waitForTimeout(5_000);
  expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
  expect(loads()).toBe(2);
});

test('a style file that is missing once comes back in the open page, with no new load', async ({ page }) => {
  const styled = () => page.evaluate((path) => [...document.styleSheets].some(({ href }) => href?.endsWith(path)), STYLE);
  const loads = await without(page, STYLE, 1);
  await page.goto('/');
  await alive(page);
  await expect.poll(styled, { timeout: 15_000 }).toBe(true);
  await onTheLoginPage(page);
  expect(loads()).toBe(1);
});

test('a page that is open, and a missing file of another host, load nothing again', async ({ page }) => {
  const loads = await without(page, '/_next/static/chunks/gone.js', Number.POSITIVE_INFINITY);
  await page.route('https://challenges.cloudflare.com/**', (route) => route.fulfill({ status: 404, body: 'Not Found' }));
  await page.goto('/');
  await onTheLoginPage(page);
  await page.waitForTimeout(3_000);
  expect(loads()).toBe(1);
  await page.evaluate(() => {
    const link = Object.assign(document.createElement('link'), { rel: 'modulepreload', href: '/_next/static/chunks/gone.js' });
    document.head.append(link);
  });
  await page.waitForTimeout(3_000);
  expect(loads()).toBe(1);
});

// A deploy while a signed-in person works. The page is open and well, and the files of its version are gone from now on.
test.describe('a deploy while a person works', () => {
  const WREN: Person = { sub: 'g-wren', email: 'wren@example.org', email_verified: true, name: 'Wren Example' };
  const OLAF: Person = { sub: 'g-olaf', email: 'olaf@example.org', email_verified: true, name: 'Olaf Example' };
  const YARA: Person = { sub: 'g-yara', email: 'yara@example.org', email_verified: true, name: 'Yara Example' };
  const PETRA: Person = { sub: 'g-petra', email: 'petra@example.org', email_verified: true, name: 'Petra Example' };
  const box = (page: Page) => page.getByRole('textbox', { name: 'Message Madison' });
  const GONE = 'Failed to fetch dynamically imported module: http://127.0.0.1:3100/_next/static/chunks/gone.js';

  function countLoads(page: Page): () => number {
    let loads = 0;
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) loads += 1;
    });
    return () => loads;
  }

  /** Every way in which a page hears of a missing script, also the one of an error page. */
  async function deploy(page: Page): Promise<void> {
    await page.route('**/_next/static/chunks/gone.js', (route) => route.fulfill({ status: 404, body: 'Not Found' }));
    await page.evaluate((message) => {
      const file = '/_next/static/chunks/gone.js';
      document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href: file }));
      document.head.append(Object.assign(document.createElement('script'), { type: 'module', src: file }));
      window.dispatchEvent(new ErrorEvent('error', { message }));
      window.dispatchEvent(new CustomEvent('madison:page-broke', { detail: message }));
    }, GONE);
  }

  /** Longer than the longest wait before a new load, and the answer of the app after it. */
  const LONG = 15_000;

  test.beforeAll(async () => {
    await fake.reset();
    await fake.scenario(usual());
  });

  test('a message that is half written stays', async ({ page }) => {
    await openApp(page, WREN);
    skipSetup(WREN);
    await page.goto('/chat');
    await box(page).click({ timeout: 60_000 });
    await page.keyboard.type('How did Summer Sale do since');
    const loads = countLoads(page);
    await deploy(page);
    await page.waitForTimeout(LONG);
    await expect(box(page)).toContainText('How did Summer Sale do since');
    // And the person goes on.
    await page.keyboard.type(' Monday?');
    await expect(box(page)).toContainText('How did Summer Sale do since Monday?');
    expect(loads()).toBe(0);
  });

  test('a message that is typed before the scripts of the page run stays', async ({ page }) => {
    await openApp(page, WREN);
    const loads = await without(page, FIRST_SCRIPT, Number.POSITIVE_INFINITY);
    // The page asks for its files once more before it loads again: the answer comes after the first keys.
    let typed = () => {};
    const keys = new Promise<void>((resolve) => (typed = resolve));
    await page.route(
      (url) => url.pathname === FIRST_SCRIPT,
      async (route) => {
        if (route.request().resourceType() === 'fetch') await keys;
        await route.fallback();
      },
    );
    await page.goto('/chat');
    await box(page).click();
    await page.keyboard.type('Pause nothing yet');
    typed();
    await page.waitForTimeout(LONG);
    await expect(box(page)).toContainText('Pause nothing yet');
    expect(loads()).toBe(1);
  });

  test('a form that is open in Settings stays, with what is typed in it', async ({ page }) => {
    await openApp(page, OLAF);
    skipSetup(OLAF);
    await page.goto('/settings');
    const group = page.getByRole('group', { name: 'Anthropic API key' });
    await group.getByRole('button', { name: /^(Add key|Change): / }).click({ timeout: 60_000 });
    const field = group.locator('input[name="key"]');
    await field.click();
    await page.keyboard.type('half-of-a-key');
    const loads = countLoads(page);
    await deploy(page);
    await page.waitForTimeout(LONG);
    await expect(field).toHaveValue('half-of-a-key');
    expect(loads()).toBe(0);
  });

  test('a message that is sent after a click stopped the new load goes out once, also with clicks and keys meanwhile', async ({
    page,
    context,
  }) => {
    await openApp(page, PETRA);
    skipSetup(PETRA);
    // Each message is answered at once, with no sandbox.
    storeKeyThatDoesNotOpen(PETRA);
    await ask(page, 'How did last week go?', KEY_MISSING);
    // The chat in a tab that nobody touched, with an error page: it loads again, and the answer to that is slow.
    const tab = await context.newPage();
    await tab.goto(page.url());
    const thread = tab.getByRole('region', { name: 'Chat with Madison' });
    await expect(thread.getByText(KEY_MISSING)).toHaveCount(1, { timeout: 60_000 });
    const loads = countLoads(tab);
    const slowly = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    await tab.route(
      (url) => url.pathname === '/chat',
      async (route) => {
        if (route.request().isNavigationRequest()) await slowly(5);
        await route.continue().catch(() => {});
      },
    );
    const isMessageUrl = (url: URL) => url.pathname.endsWith('/messages');
    const isMessage = (address: string) => isMessageUrl(new URL(address));
    const sent: string[] = [];
    const cut: string[] = [];
    tab.on('request', (request) => void (request.method() === 'POST' && isMessage(request.url()) && sent.push(request.url())));
    tab.on('requestfailed', (request) => void (request.method() === 'POST' && isMessage(request.url()) && cut.push(request.url())));
    await tab.route(isMessageUrl, async (route) => {
      if (route.request().method() === 'POST') await slowly(4);
      await route.continue().catch(() => {});
    });
    await deploy(tab);
    await expect.poll(loads, { timeout: 15_000 }).toBe(1);
    await box(tab).click();
    await tab.keyboard.type('Send this only once');
    await tab.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => sent.length).toBe(1);
    // The message is on its way: the person goes on.
    await box(tab).click();
    await tab.keyboard.type('and this is the next one', { delay: 50 });
    await expect(thread.getByText(KEY_MISSING)).toHaveCount(2, { timeout: 60_000 });
    await expect(thread.getByText('Send this only once')).toHaveCount(1);
    await expect(box(tab)).toContainText('and this is the next one');
    expect({ sent: sent.length, cut: cut.length, loads: loads() }).toEqual({ sent: 1, cut: 0, loads: 1 });
  });

  test('an answer that is on its way comes, in the page that asked and in one that loads again', async ({ page, context }) => {
    await newOwner(page, YARA);
    // One quiet command of 40 seconds. Claude Code refuses a plain `sleep` in front of another command.
    await startChat(page, callTool('Bash', { command: 'timeout 40 tail -f /dev/null; echo The long check is done', timeout: 120_000 }));
    const answer = /The tool said: The long check is done/;
    const working = (one: Page) => one.getByRole('button', { name: 'Interrupt Madison' });
    await expect(working(page)).toBeVisible({ timeout: 60_000 });
    // The same chat in a tab that nobody touched: there an error page may load the page again.
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(working(other)).toBeVisible({ timeout: 60_000 });
    const loads = countLoads(page);
    const loadsOfOther = countLoads(other);
    await deploy(page);
    await deploy(other);
    await expect.poll(loadsOfOther, { timeout: 20_000 }).toBe(1);
    // It still runs after the new load, in both.
    for (const one of [other, page]) {
      await expect(working(one)).toBeVisible();
      await expect(one.locator('#app-content').getByText(answer)).toHaveCount(0);
    }
    for (const one of [page, other]) {
      const chat = one.locator('#app-content');
      await expect(chat.getByText(answer).or(chat.getByText(TURN_FAILED)).first()).toBeVisible({ timeout: 150_000 });
      await expect(chat.getByText(answer).first()).toBeVisible();
      await expect(chat.getByText(TURN_FAILED)).toHaveCount(0);
    }
    expect([loads(), loadsOfOther()]).toEqual([0, 1]);
  });
});

test('two deploys shortly after each other: one new load for each, and no loop', async ({ page }) => {
  // The first deploy: one file is missing. The load that repairs it meets the second deploy: another file is missing.
  const loads = await without(page, ERROR_PAGE, 1);
  let second = 1;
  await page.route(
    (url) => url.pathname === FIRST_SCRIPT,
    (route) => (loads() === 2 && second-- > 0 ? route.fulfill({ status: 404, body: 'Not Found' }) : route.fallback()),
  );
  await page.goto('/');
  await expect.poll(loads, { timeout: 30_000 }).toBe(3);
  await onTheLoginPage(page);
  await alive(page);
  await page.waitForTimeout(15_000);
  expect(loads()).toBe(3);
  await expect(page.getByText(BROKEN)).toHaveCount(0);
});
