import { execFileSync } from 'node:child_process';

import { chromium, expect, test, type Page } from '@playwright/test';

import { inTheApp, onTheLoginPage, openAccountMenu } from '../lib/account-menu';
import { fake, KEY, PERSON, PERSON_EMAIL, SECOND_KEY, SECOND_PERSON, usual } from '../lib/fake';
import { seedSetupDone } from '../lib/seed';
import { freshMadison, restartStack, ROOT, sql, waitHealthy } from '../lib/stack';
import { expectNoSideScroll, shot, signOut, signedIn, signInWith } from '../lib/ui';

// "Log in with Zernio" of a self-hosted Madison, from a new install to a login that ended. The fake Zernio's page says yes at once
// (.github/fake-zernio/oauth.mjs), as the person that `scenario.login` names.
test.describe.configure({ mode: 'serial' });

let page: Page;
test.beforeAll(async ({ browser }) => {
  // Containers start again here: more than a test's time.
  test.setTimeout(10 * 60_000);
  // In a run of all files, 09-setup-side comes before and ends with `docker compose down -v`: the stack starts again here.
  waitHealthy();
  await freshMadison();
  page = await newBrowser(() => browser.newContext());
});
test.afterAll(async () => {
  await page?.context().close();
  await fake.scenario({ ...usual(), login: null });
});

/** Madison calls the fake by its name in the compose network, which this browser does not know: its page opens at the published address. */
const FAKE_IN_COMPOSE = 'http://fake-zernio:4010';
const FAKE = process.env.FAKE_ZERNIO_URL ?? 'http://127.0.0.1:4010';
async function newBrowser(context: () => Promise<Awaited<ReturnType<Page['context']>>>): Promise<Page> {
  const own = await context();
  await own.route(`${FAKE_IN_COMPOSE}/**`, (route) =>
    route.fulfill({ status: 302, headers: { location: route.request().url().replace(FAKE_IN_COMPOSE, FAKE) } }),
  );
  return own.newPage();
}

const button = (name: string) => page.getByRole('button', { name, exact: true });
const zernio = () => page.getByRole('group', { name: 'Zernio', exact: true });
const calls = async (path: string) => (await fake.log()).filter((line) => line.includes(path)).length;
const secrets = () => sql('select name from madison_secrets order by name').split('\n').filter(Boolean);
async function continueWithZernio(): Promise<void> {
  await page.goto('/');
  await button('Log in with Zernio').click();
}

test('a new install: one main button, and the key as a small second way', async () => {
  await page.goto('/');
  await expect(button('Log in with Zernio')).toBeVisible();
  await expect(button('Use an API key')).toBeVisible();
  await expect(page.getByLabel('Zernio API key')).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'first-screen');
  await button('Use an API key').click();
  await expect(page.getByLabel('Zernio API key')).toBeVisible();
  await shot(page, 'first-screen-key');
  await button('Back').click();
  await expect(button('Log in with Zernio')).toBeVisible();
});

test('a no at Zernio brings the person back, with one sentence', async () => {
  await fake.scenario({ login: { person: PERSON, refuse: true } });
  await continueWithZernio();
  await expect(page.getByRole('alert').filter({ hasText: 'You did not finish at Zernio.' })).toBeVisible();
  await shot(page, 'cancelled');
  expect(secrets()).toEqual(['zernio-install-client']);
});

test('the first person who connects is the owner, and the set-up opens with Zernio connected', async () => {
  await fake.scenario({ login: null });
  await continueWithZernio();
  await inTheApp(page);
  await expect(page.getByRole('button', { name: new RegExp(`Account of ${PERSON}`) })).toBeVisible();
  const { menu } = await openAccountMenu(page);
  await expect(menu.getByText(PERSON_EMAIL, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Choose ad account' }).first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'setup-after-login');
  expect(await calls('POST /api/oauth/register')).toBe(1);
  expect(secrets()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
});

test('Settings says that the login is in use', async () => {
  seedSetupDone();
  await page.goto('/settings');
  await expect(zernio()).toContainText('Connected', { timeout: 60_000 });
  await expect(zernio()).toContainText('Your Zernio login');
  await shot(page, 'settings-login');
});

test('another Zernio account does not get in, with a login or with a key', async ({ browser }) => {
  const first = page;
  page = await newBrowser(() => browser.newContext());
  try {
    await fake.scenario({ login: { person: SECOND_PERSON } });
    await continueWithZernio();
    await expect(page.getByRole('alert').filter({ hasText: 'belongs to another Zernio account' })).toBeVisible();
    await shot(page, 'other-account');
    await fake.scenario({ keys: { ...usual().keys, [SECOND_KEY]: SECOND_PERSON } });
    await signInWith(page, SECOND_KEY);
    await expect(page.locator('#sign-in-problem')).toContainText('belongs to another Zernio account');
    await page.goto('/');
    await onTheLoginPage(page);
  } finally {
    await page.context().close();
    page = first;
    await fake.scenario({ ...usual(), login: null });
  }
});

test('the owner logs out and in again: with the login, or with a key of the same account, and the login stays in use', async () => {
  await page.goto('/');
  await signOut(page);
  await onTheLoginPage(page);
  await continueWithZernio();
  await inTheApp(page);
  await signOut(page);
  await onTheLoginPage(page);
  await signedIn(page, KEY);
  expect(secrets()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
  expect(await calls('POST /api/oauth/register')).toBe(1);
});

test('the switch in Settings goes to the key and back, and Zernio stays connected', async () => {
  await page.goto('/settings');
  await zernio().getByRole('button', { name: 'Use an API key' }).click();
  await zernio().getByLabel('Zernio API key').fill(KEY);
  await zernio().getByRole('button', { name: 'Add API key' }).click();
  await expect(zernio().getByRole('button', { name: 'Use your Zernio login' })).toBeVisible({ timeout: 60_000 });
  await expect(zernio()).toContainText('Connected', { timeout: 60_000 });
  await shot(page, 'settings-key');
  expect(secrets()).toEqual(['zernio-api-key', 'zernio-install-client', 'zernio-owner']);
  // Read only access does not replace a key that the checks run on.
  await fake.scenario({ login: { person: PERSON, readOnly: true } });
  await zernio().getByRole('button', { name: 'Use your Zernio login' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'read only access' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'settings-read-only-login');
  await fake.scenario({ login: null });
  await zernio().getByRole('button', { name: 'Use your Zernio login' }).click();
  await expect(zernio()).toContainText('Your Zernio login', { timeout: 60_000 });
  await expect(page).toHaveURL(/\/settings$/);
  expect(secrets()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
});

test('a token that ends is renewed by itself, and the person sees nothing', async () => {
  await fake.scenario({ login: { person: PERSON, accessSeconds: 90 } });
  await zernio().getByRole('button', { name: 'Use an API key' }).click();
  await zernio().getByLabel('Zernio API key').fill(KEY);
  await zernio().getByRole('button', { name: 'Add API key' }).click();
  await zernio().getByRole('button', { name: 'Use your Zernio login' }).click({ timeout: 60_000 });
  await expect(zernio()).toContainText('Your Zernio login', { timeout: 60_000 });
  const before = await calls('POST /api/oauth/token');
  await page.waitForTimeout(95_000);
  await page.reload();
  await expect(zernio()).toContainText('Connected', { timeout: 60_000 });
  expect(await calls('POST /api/oauth/token')).toBeGreaterThan(before);
});

test('a login that ended at Zernio says Reconnect, and the owner is back with one press', async () => {
  await fake.scenario({ login: null });
  await fake.endLogins();
  await page.reload();
  await expect(zernio().getByRole('button', { name: 'Reconnect Zernio' })).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'settings-reconnect');
  await zernio().getByRole('button', { name: 'Reconnect Zernio' }).click();
  await expect(zernio()).toContainText('Connected', { timeout: 60_000 });
  await expect(zernio()).toContainText('Your Zernio login');
});

test('after a restart the install is the same one: the owner is known, and a client that Zernio forgot is registered again', async () => {
  // The fake Zernio is part of the stack and forgets its clients and logins, as if Zernio had removed them.
  restartStack();
  await fake.scenario(usual());
  await page.context().clearCookies();
  await fake.scenario({ login: { person: SECOND_PERSON } });
  await continueWithZernio();
  await expect(page.getByRole('alert').filter({ hasText: 'belongs to another Zernio account' })).toBeVisible();
  await fake.scenario({ login: null });
  await continueWithZernio();
  await inTheApp(page);
  await page.goto('/settings');
  await zernio().getByRole('button', { name: 'Reconnect Zernio' }).click({ timeout: 60_000 });
  // "Your Zernio login" also stands there before the click, in "Your Zernio login has ended".
  await expect(zernio()).toContainText('Connected', { timeout: 60_000 });
  await expect(zernio()).toContainText('Your Zernio login');
});

test('scripts/new-owner gives Madison to another account, and the data stays', async () => {
  const users = sql('select id from madison_auth_users');
  execFileSync('scripts/new-owner', ['--yes'], { cwd: ROOT, stdio: 'pipe' });
  await page.goto('/');
  await onTheLoginPage(page);
  await fake.scenario({ login: { person: SECOND_PERSON } });
  await continueWithZernio();
  await expect(page.getByRole('button', { name: new RegExp(`Account of ${SECOND_PERSON}`) })).toBeVisible();
  await shot(page, 'new-owner');
  expect(sql('select id from madison_auth_users')).toBe(users);
  expect(secrets()).toEqual(['zernio-install-client', 'zernio-login', 'zernio-owner']);
});

test('at an address that is not this computer: no button and no field, only the address to open', async () => {
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP madison.example.com 127.0.0.1'] });
  try {
    const other = await browser.newPage();
    await other.goto('http://madison.example.com:3000/');
    await expect(other.getByRole('link', { name: 'http://127.0.0.1:3000' })).toBeVisible();
    await expect(other.getByRole('button')).toHaveCount(0);
    await expect(other.getByRole('textbox')).toHaveCount(0);
    await shot(other, 'not-this-computer');
  } finally {
    await browser.close();
  }
});
