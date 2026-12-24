import { expect, test, type Page } from '@playwright/test';

import { inTheApp, onTheLoginPage, openAccountMenu } from '../lib/account-menu';
import { fake, KEY, ONLY_FIRST_KEY, BOTH_KEYS, PERSON, PERSON_EMAIL, SECOND_KEY, UNKNOWN_KEY } from '../lib/fake';
import { seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { openKeyForm, shot, signedIn, signInWith, textOf } from '../lib/ui';

// The login page of a Madison that has no owner yet, then of one that has. The order matters: the first good key makes the owner.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await freshMadison();
});
test.beforeEach(async ({ context }) => {
  await context.clearCookies();
});
// A failed test must not leave the fake Zernio down, slow or with other keys for the tests after it.
test.afterEach(async () => {
  await fake.scenario({ down: false, delayMs: 0, keys: ONLY_FIRST_KEY });
});

const field = (page: Page) => page.getByLabel('Zernio API key');
const open = (page: Page) => page.getByRole('button', { name: 'Open Madison' });
/** The reason, inline in the card. */
const reason = (page: Page) => page.locator('#sign-in-problem');

test('the page asks for the key, and says where to make one', async ({ page }) => {
  await openKeyForm(page);
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible();
  await expect(field(page)).toBeVisible();
  await expect(open(page)).toBeEnabled();
  await expect(page.getByRole('link', { name: 'zernio.com/dashboard/api-keys' })).toHaveAttribute(
    'href',
    /zernio\.com\/dashboard\/api-keys/,
  );
  await shot(page, 'sign-in');
});

test('an empty field sends nothing', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/auth/')) sent.push(request.url());
  });
  await openKeyForm(page);
  await open(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(field(page)).toBeFocused();
  expect(await field(page).evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  // Only spaces are no key either.
  await field(page).fill('   ');
  await open(page).click();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/$/);
  expect(sent.filter((url) => url.includes('sign-in'))).toEqual([]);
});

test('a key that Zernio does not know opens nothing, and says so in plain words', async ({ page }) => {
  await signInWith(page, UNKNOWN_KEY);
  await expect(reason(page)).toContainText('This key was not accepted');
  await expect(page).toHaveURL(/\/$/);
  // The refused key stays in the field, so that a typo is easy to fix.
  await expect(field(page)).toHaveValue(UNKNOWN_KEY);
  expect(await textOf(page)).not.toContain(UNKNOWN_KEY);
  await shot(page, 'sign-in-wrong-key');
  await page.goto('/');
  await onTheLoginPage(page);
});

test('something that is no key at all is refused too', async ({ page }) => {
  await signInWith(page, 'abc');
  await expect(reason(page)).toContainText('not accepted');
});

test('with Zernio down, the first login ends with a plain error and no hang', async ({ page }) => {
  await fake.scenario({ down: true });
  const started = Date.now();
  await signInWith(page);
  await expect(reason(page)).toContainText('cannot reach Zernio', { timeout: 40_000 });
  expect(Date.now() - started).toBeLessThan(40_000);
  await expect(open(page)).toBeEnabled();
  await shot(page, 'sign-in-zernio-down');
  await fake.scenario({ down: false });
});

test('with Zernio slow, the first login shows that it works, then says so', async ({ page }) => {
  await fake.scenario({ delayMs: 25_000 });
  await signInWith(page);
  await expect(page.getByRole('button', { name: /Checking/ })).toBeVisible();
  await expect(reason(page)).toBeVisible({ timeout: 60_000 });
  await expect(open(page)).toBeEnabled();
  await fake.scenario({ delayMs: 0 });
});

test('Enter sends the key, and the first good key makes the owner, shown with the name and email of the person of the key', async ({
  page,
}) => {
  await openKeyForm(page);
  await field(page).fill(KEY);
  await field(page).press('Enter');
  await inTheApp(page);
  await expect(page.getByRole('button', { name: new RegExp(`Account of ${PERSON}`) })).toBeVisible();
  // At the foot of the set-up is only the word Account: its menu says whose it is.
  const { menu } = await openAccountMenu(page);
  await expect(menu.getByText(PERSON, { exact: true })).toBeVisible();
  await expect(menu.getByText(PERSON_EMAIL, { exact: true })).toBeVisible();
  const text = await textOf(page);
  expect(text).not.toContain('owner@madison.local');
  expect(text).not.toContain(KEY);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('a pasted key with spaces and a new line around it works', async ({ page }) => {
  await openKeyForm(page);
  await field(page).focus();
  await page.keyboard.insertText(`  ${KEY}\n `);
  await open(page).click();
  await inTheApp(page);
});

test('the key can be shown and hidden', async ({ page }) => {
  await openKeyForm(page);
  await field(page).fill(KEY);
  await expect(field(page)).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show key' }).click();
  await expect(field(page)).toHaveAttribute('type', 'text');
  await expect(field(page)).toHaveValue(KEY);
  await page.getByRole('button', { name: 'Hide key' }).click();
  await expect(field(page)).toHaveAttribute('type', 'password');
});

test('a second, different key does not get in once the owner exists', async ({ page }) => {
  await fake.scenario({ keys: BOTH_KEYS });
  await signInWith(page, SECOND_KEY);
  await expect(reason(page)).toContainText(/not accepted|Not the owner/);
  await shot(page, 'sign-in-second-key');
  await page.goto('/');
  await onTheLoginPage(page);
  // The owner's key still works.
  await signInWith(page, KEY);
  await inTheApp(page);
  await fake.scenario({ keys: ONLY_FIRST_KEY });
});

test('a key that Zernio revoked after the login: the page says so, and the app does not break', async ({ page }) => {
  await signInWith(page);
  await inTheApp(page);
  seedSetupDone();
  await fake.scenario({ keys: { 'some-other-key-that-is-valid-0004': null } });
  await page.goto('/settings');
  await expect(page.getByText('Key refused')).toBeVisible({ timeout: 30_000 });
  await shot(page, 'settings-key-revoked');
  await fake.scenario({ keys: ONLY_FIRST_KEY });
});

test('Zernio down after the login: Settings answers, with no hang', async ({ page }) => {
  await signedIn(page);
  await fake.scenario({ down: true });
  await page.goto('/settings');
  await expect(page.getByText('No answer').first()).toBeVisible({ timeout: 40_000 });
  await shot(page, 'settings-zernio-down');
  await fake.scenario({ down: false });
});

test('the login page on a phone has no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openKeyForm(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(open(page)).toBeVisible();
});

// The seconds after an update: a script of the new page is not there yet. The same on the app of the cloud: cloud-chat/missing-file.spec.ts.
test('a page with a script that is missing once repairs itself, for each script of the page', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  // Not the script for old browsers (`noModule`): this one never asks for it.
  const tags = [...html.matchAll(/<script[^>]* src="(\/_next\/static\/[^"?]+)[^>]*>/g)].filter(([tag]) => !/ nomodule\b/i.test(tag));
  const scripts = [...new Set(tags.map(([, path]) => path!))];
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    await test.step(script, async () => {
      let missing = true;
      await page.route(
        (url) => url.pathname === script,
        (route) => (missing ? ((missing = false), route.fulfill({ status: 404, body: 'Not Found' })) : route.continue()),
      );
      await page.goto('/');
      // React has taken the page over: its buttons work. It can do so before the repair, or without this script: the step then proves only
      // that the page lives.
      const alive = () => page.evaluate(() => Object.keys(document.querySelector('button') ?? {}).some((key) => key.startsWith('__react')));
      await expect.poll(() => alive().catch(() => false), { timeout: 15_000 }).toBe(true);
      expect(missing).toBe(false);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      // Three loads are for one tab: each script starts from zero.
      await page.evaluate(() => sessionStorage.clear());
    });
  }
});
