import { type Browser, expect, type Page, test } from '@playwright/test';

import { inTheApp, onTheLoginPage } from '../lib/account-menu';
import {
  CLOUD_URL,
  cloudSql,
  fakeTurnstile,
  googleButton,
  type Person,
  signInWithGoogle,
  startCloud,
  stopCloud,
  switchSignIn,
  workspaceOf,
} from '../lib/cloud';
import { fake, usual } from '../lib/fake';
import { adsRow } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { expectNoSideScroll, shot, signOut } from '../lib/ui';
import { askedRights, continueWithZernio, FAKE_ZERNIO_BY_NAME, zernioAnswers, zernioButton } from '../lib/zernio-login';

/**
 * "Log in with Zernio" of a hosted Madison (MADISON_MODE=cloud), through the three values of MADISON_SIGN_IN on one cloud and its data,
 * as the live one changes over: Google and Zernio, then Zernio alone, then the way back to Google. The fake Zernio's page says yes at
 * once (.github/fake-zernio/oauth.mjs), as the person that `scenario.login` names.
 */
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: CLOUD_URL, launchOptions: { args: [FAKE_ZERNIO_BY_NAME] } });

/** Gina used Madison with Google, and has the same address at Zernio. */
const GINA: Person = { sub: 'g-gina', email: 'gina.example@example.test', email_verified: true, name: 'Gina Example' };
const GINA_AT_ZERNIO = 'Gina Example';
/** Another account at Zernio with Gina's address: the fake makes the address in small letters, and the id from the name as it is. */
const NOT_GINA = 'GINA Example';
/** Ida used Madison with Google, and stays with that until the others have moved. */
const IDA: Person = { sub: 'g-ida', email: 'ida.example@example.test', email_verified: true, name: 'Ida Example' };
const IDA_AT_ZERNIO = 'Ida Example';
/** Ida's other account at Zernio, with an address that Madison does not know. */
const IDA_ELSEWHERE = 'Ida Elsewhere';
const IDA_ELSEWHERE_EMAIL = 'ida.elsewhere@example.test';
/** A Google account that Madison does not know. */
const KAI: Person = { sub: 'g-kai', email: 'kai.example@example.test', email_verified: true, name: 'Kai Example' };
/** Uses a browser that somebody else used before. */
const LENA = 'Lena Example';
const LENA_EMAIL = 'lena.example@example.test';
const MIRA = 'Mira Example';
const MIRA_EMAIL = 'mira.example@example.test';
const HUGO = 'Hugo Example';
const HUGO_EMAIL = 'hugo.example@example.test';

let page: Page;
/** A browser that was never here. */
async function newBrowser(browser: Browser): Promise<void> {
  await page?.context().close();
  const context = await browser.newContext({ baseURL: CLOUD_URL });
  await fakeTurnstile(context);
  // Madison calls the fake by its name in the compose network.
  await zernioAnswers(context, 'http://fake-zernio:4010');
  page = await context.newPage();
}

test.beforeAll(async ({ browser }) => {
  startCloud({ signIn: 'both', newWorkspaces: 7 });
  await fake.reset();
  await fake.scenario({ ...usual(), login: null });
  await newBrowser(browser);
});
test.afterAll(async () => {
  await page?.context().close();
  await fake.scenario({ ...usual(), login: null });
  stopCloud();
});

const card = () => page.getByRole('group', { name: 'Zernio connection' });
const calls = async (path: string) => (await fake.log()).filter((line) => line.includes(path)).length;
const count = (query: string) => Number(cloudSql(`SELECT count(*) FROM ${query}`));
const loginsOf = (email: string) => count(`madison_secrets WHERE name = 'zernio-login' AND workspace_id = '${workspaceOf(email)}'`);

/** The page after Zernio, when the address uses Madison already. */
const askedForGoogle = async () => {
  await expect(page.getByText('This address already uses Madison.', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(zernioButton(page)).toHaveCount(0);
};

let ginasWorkspace = '';
/** This person's set-up is finished: Settings, where the connection is, opens. */
const finished = (email: string) => seedSetupDone({ run: cloudSql, workspace: workspaceOf(email) });

test('both: the page has the two buttons, Zernio first', async () => {
  await page.goto('/');
  await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
  await expect(googleButton(page)).toBeEnabled();
  const [zernio, google] = await Promise.all([zernioButton(page).boundingBox(), googleButton(page).boundingBox()]);
  expect(zernio!.y).toBeLessThan(google!.y);
  await expectNoSideScroll(page);
  await shot(page, 'both-buttons');
});

test('both: a no at Zernio brings the person back with one sentence, and makes nothing', async () => {
  await continueWithZernio(page, HUGO, { refuse: true });
  await expect(page.getByText('You did not finish the login.', { exact: false })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'cancelled');
  expect(count('madison_auth_users')).toBe(0);
});

test('both: a person who came with Google keeps the user and workspace: Zernio, then Google once, then Zernio alone', async ({
  browser,
}) => {
  await signInWithGoogle(page, GINA);
  await inTheApp(page);
  ginasWorkspace = workspaceOf(GINA.email);
  expect(ginasWorkspace).not.toBe('');
  expect(loginsOf(GINA.email)).toBe(0);

  await newBrowser(browser);
  await continueWithZernio(page, GINA_AT_ZERNIO);
  await askedForGoogle();
  await shot(page, 'address-in-use');
  expect(count('madison_auth_accounts')).toBe(1);
  // Another Google account joins nobody, and makes nobody.
  await signInWithGoogle(page, KAI, page.url());
  await expect(page.getByText('That is another Google account', { exact: false })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'other-google-account');
  expect([count('madison_auth_users'), count('madison_auth_accounts')]).toEqual([1, 1]);
  await signInWithGoogle(page, GINA, page.url());
  await inTheApp(page);
  expect(workspaceOf(GINA.email)).toBe(ginasWorkspace);
  expect(count('madison_auth_accounts')).toBe(2);

  await newBrowser(browser);
  await continueWithZernio(page, GINA_AT_ZERNIO);
  await inTheApp(page);
  expect(askedRights.at(-1)).toContain('ads:write');
  expect(workspaceOf(GINA.email)).toBe(ginasWorkspace);
  expect([count('madison_auth_users'), count('madison_members')]).toEqual([1, 1]);
  await expect(page.getByText('Your team already uses Madison')).toHaveCount(0);
  finished(GINA.email);
  await page.goto('/settings');
  await expect(card()).toContainText('Connected to Zernio: Example workspace', { timeout: 60_000 });
  await shot(page, 'settings-connected');
  // The workspace's audit log keeps that she has a second way to log in.
  expect(count("madison_audit WHERE action = 'member.sign_in_added'")).toBe(1);
  // No token of Zernio lies in the table of the logins, and the workspace's login is sealed.
  expect(count('madison_auth_accounts')).toBe(2);
  expect(count("madison_auth_accounts WHERE provider_id = 'zernio' AND (access_token IS NOT NULL OR refresh_token IS NOT NULL)")).toBe(0);
  expect(count("madison_secrets WHERE sealed LIKE '%fake-refresh%'")).toBe(0);
});

/** The session ends by itself, with no logout: the browser is still known. */
const sessionEnds = () => page.context().clearCookies({ name: /session/ });

test('both: the known browser is asked for less the next time, and the workspace stays connected', async () => {
  await sessionEnds();
  await continueWithZernio(page, GINA_AT_ZERNIO);
  await inTheApp(page);
  expect(askedRights.at(-1)).toEqual(['accounts:read', 'email']);
  await page.goto('/settings');
  await expect(card()).toContainText('Connected to Zernio: Example workspace', { timeout: 60_000 });
  await expect(card().getByRole('button', { name: 'Allow changes' })).toHaveCount(0);
});

test('both: a second person in that browser, after a logout: one login, and the workspace is connected', async () => {
  await signOut(page);
  await onTheLoginPage(page);
  const asked = askedRights.length;
  // She leaves the right to change ads off, as Zernio's page has it.
  await continueWithZernio(page, LENA, { readOnly: true });
  await page.waitForURL('**/setup**', { timeout: 60_000 });
  expect(askedRights.slice(asked).map((rights) => rights.includes('ads:write'))).toEqual([true]);
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Connect Zernio' })).toHaveCount(0);
  await shot(page, 'second-person-connected');
  expect(loginsOf(LENA_EMAIL)).toBe(1);
});

test('both: a login that may only read gets the right to change ads in the set-up, with one button', async () => {
  const picked = page.getByRole('group', { name: 'Zernio workspace' });
  const allow = picked.getByRole('button', { name: 'Allow changes' });
  await expect(allow).toBeVisible({ timeout: 60_000 });
  await shot(page, 'allow-changes');
  await fake.scenario({ login: { person: LENA } });
  await allow.click();
  await page.waitForURL('**/setup?**zernio=renewed**', { timeout: 60_000 });
  await expect(picked).toContainText('Example workspace', { timeout: 60_000 });
  await expect(allow).toHaveCount(0);
});

test('both: a wrong Zernio workspace is changed beside the ad accounts; a no at Zernio keeps the first', async () => {
  const picked = page.getByRole('group', { name: 'Zernio workspace' });
  const change = picked.getByRole('button', { name: 'Change the Zernio workspace' });
  await expect(picked).toContainText('Example workspace');
  await fake.scenario({ login: { person: LENA, refuse: true } });
  await change.click();
  await expect(page.getByText('You did not finish at Zernio. Nothing changed.')).toBeVisible({ timeout: 60_000 });
  await expect(picked).toContainText('Example workspace');
  await fake.scenario({ login: { person: LENA, workspace: 'Second workspace' } });
  await change.click();
  await expect(picked).toContainText('Second workspace', { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Zernio is connected.')).toHaveCount(0);
  await shot(page, 'workspace-changed');
  expect(loginsOf(LENA_EMAIL)).toBe(1);
});

test('both: a new person in a browser that is still known: the login goes on by itself, one press, and is connected', async () => {
  await sessionEnds();
  const asked = askedRights.length;
  await continueWithZernio(page, MIRA);
  await page.waitForURL('**/setup**', { timeout: 60_000 });
  expect(askedRights.slice(asked).map((rights) => rights.includes('ads:write'))).toEqual([false, true]);
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Connect Zernio' })).toHaveCount(0);
  expect(loginsOf(MIRA_EMAIL)).toBe(1);
  // The next login is as for anybody who comes back: who they are, and no more.
  await sessionEnds();
  await continueWithZernio(page, MIRA);
  await inTheApp(page);
  expect(askedRights.slice(asked + 2)).toEqual([['accounts:read', 'email']]);
});

test('both: another Zernio account with the same address gets a way to support, and no workspace', async ({ browser }) => {
  await newBrowser(browser);
  await continueWithZernio(page, NOT_GINA);
  await askedForGoogle();
  await expect(
    page
      .getByRole('link', { name: /contact support/i })
      .or(page.getByRole('button', { name: /contact support/i }))
      .first(),
  ).toBeVisible();
  await shot(page, 'other-account');
  expect([count('madison_auth_users'), count('madison_members')]).toEqual([3, 3]);
});

test('both: a new person gets a workspace that is connected, and reads that the team is here', async ({ browser }) => {
  await newBrowser(browser);
  // A token that ends in a minute: each use after this asks Zernio for the next one.
  await continueWithZernio(page, HUGO, { accessSeconds: 60 });
  await page.waitForURL('**/setup**', { timeout: 60_000 });
  // The same workspace at Zernio as Gina's: that login proves that his team is here.
  await expect(page.getByText('Your team already uses Madison')).toBeVisible({ timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'new-person-set-up');
  // The own workspace: the block closes, also for a reload.
  await expect(page.getByRole('group', { name: 'Your team already uses Madison' }).getByText('Ask for an invite')).toBeVisible();
  await page.getByRole('button', { name: 'Continue with my own workspace' }).click();
  await expect(page.getByText('Your team already uses Madison')).toHaveCount(0);
  await page.reload();
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Your team already uses Madison')).toHaveCount(0);
  await shot(page, 'connected-first-step');
  // Who is logged in stays in the account menu.
  await page.getByRole('button', { name: /^Account of / }).click();
  await expect(page.getByRole('menu').getByText(HUGO_EMAIL)).toBeVisible();
  await page.keyboard.press('Escape');
  expect(workspaceOf(HUGO_EMAIL)).not.toBe(ginasWorkspace);
  expect(loginsOf(HUGO_EMAIL)).toBe(1);
});

test('both: Google goes on as before for a person who does not use Zernio yet', async ({ browser }) => {
  const hugo = page;
  const context = await browser.newContext({ baseURL: CLOUD_URL });
  await fakeTurnstile(context);
  page = await context.newPage();
  await signInWithGoogle(page, IDA);
  await inTheApp(page);
  expect(workspaceOf(IDA.email)).not.toBe('');
  await context.close();
  page = hugo;
});

test('both: a token that ends is renewed, and the ad accounts stay', async () => {
  const before = await calls('POST /api/oauth/token');
  await page.reload();
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => calls('POST /api/oauth/token'), { timeout: 30_000 }).toBeGreaterThan(before);
  finished(HUGO_EMAIL);
  await page.goto('/settings');
  await expect(card()).toContainText('Connected to Zernio', { timeout: 60_000 });
});

test('zernio: one button, and a small line with Google for the last person who has no Zernio login', async ({ browser }) => {
  switchSignIn('zernio');
  // A person who is logged in stays logged in.
  await page.goto('/settings');
  await expect(card()).toBeVisible({ timeout: 60_000 });
  await newBrowser(browser);
  await page.goto('/');
  await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
  // The one word of Google on the page is the small line.
  await expect(
    page.locator('p', { hasText: 'Signed up with Google before?' }).getByRole('button', { name: 'Log in with Google' }),
  ).toBeVisible();
  await expect(googleButton(page)).toHaveCount(1);
  await expectNoSideScroll(page);
  await shot(page, 'zernio-with-google-line');
  const people = [count('madison_auth_users'), count('madison_auth_accounts'), count('madison_workspaces')];
  // A new person who presses Google there: nothing is made, and the page says what to do.
  await signInWithGoogle(page, KAI);
  await expect(page.getByText('This Google account does not use Madison yet. Nothing changed. Log in with Zernio.')).toBeVisible({
    timeout: 30_000,
  });
  await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
  await shot(page, 'zernio-google-not-known');
  await signInWithGoogle(page, GINA);
  await expect(page.getByText('This account uses Zernio now.', { exact: false })).toBeVisible({ timeout: 30_000 });
  expect([count('madison_auth_users'), count('madison_auth_accounts'), count('madison_workspaces')]).toEqual(people);
  await signInWithGoogle(page, IDA);
  await inTheApp(page);
  await expect(page.getByText('Your team already uses Madison')).toHaveCount(0);
});

test('zernio: a person whose address at Zernio is another one gets a new workspace, and still reaches the old one', async ({ browser }) => {
  const idas = workspaceOf(IDA.email);
  await newBrowser(browser);
  await continueWithZernio(page, IDA_ELSEWHERE);
  await page.waitForURL('**/setup**', { timeout: 60_000 });
  const empty = workspaceOf(IDA_ELSEWHERE_EMAIL);
  expect(empty).not.toBe('');
  expect(empty).not.toBe(idas);
  // The way back to the old one: log out, and Google in the small line.
  await signOut(page);
  await onTheLoginPage(page);
  await signInWithGoogle(page, IDA);
  await inTheApp(page);
  await expect(page.getByText('Your team already uses Madison')).toHaveCount(0);
  expect(workspaceOf(IDA.email)).toBe(idas);
  // There she connects that same Zernio account in Settings.
  finished(IDA.email);
  await page.goto('/settings');
  await card().getByRole('button', { name: 'Connect Zernio' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Connected to Zernio: Example workspace');
  await shot(page, 'zernio-old-workspace-connected');
  expect(loginsOf(IDA.email)).toBe(1);
});

test('zernio: a person with Google and the same address at Zernio keeps the user and workspace', async ({ browser }) => {
  const idas = workspaceOf(IDA.email);
  const people = count('madison_auth_users');
  await newBrowser(browser);
  await continueWithZernio(page, IDA_AT_ZERNIO);
  await askedForGoogle();
  await signInWithGoogle(page, IDA, page.url());
  await inTheApp(page);
  expect(workspaceOf(IDA.email)).toBe(idas);
  expect(count('madison_auth_users')).toBe(people);
});

test('zernio: with nobody left, only that button, and the server refuses a start with Google', async ({ browser }) => {
  await newBrowser(browser);
  await page.goto('/');
  await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Google/ })).toHaveCount(0);
  await shot(page, 'zernio-only');
  const answer = await page.request.post('/api/auth/sign-in/social', {
    data: { provider: 'google', callbackURL: '/join' },
    headers: { origin: CLOUD_URL, 'x-captcha-response': 'XXXX.DUMMY.TOKEN.XXXX' },
  });
  expect(answer.ok()).toBe(false);
});

test('zernio: a login that ended says so, and one press connects it again', async () => {
  await continueWithZernio(page, HUGO, { accessSeconds: 60 });
  await inTheApp(page);
  await fake.endLogins();
  await page.goto('/settings');
  await expect(card()).toContainText('The connection has ended.', { timeout: 60_000 });
  await shot(page, 'login-ended');
  await fake.scenario({ login: { person: HUGO, readOnly: true } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Madison can read your ads, and cannot change them.');
  await shot(page, 'read-only');
  await fake.scenario({ login: { person: HUGO } });
  await card().getByRole('button', { name: 'Allow changes' }).click();
  await expect(card()).not.toContainText('cannot change them', { timeout: 60_000 });
  await expect(card()).toContainText('Connected to Zernio');
});

test('google: the way back. The page is as before, the person keeps the workspace, and its connection works', async ({ browser }) => {
  switchSignIn('google');
  await newBrowser(browser);
  await page.goto('/');
  await expect(googleButton(page)).toBeEnabled({ timeout: 30_000 });
  await expect(zernioButton(page)).toHaveCount(0);
  await shot(page, 'google-again');
  await signInWithGoogle(page, GINA);
  await inTheApp(page);
  expect(workspaceOf(GINA.email)).toBe(ginasWorkspace);
  await page.goto('/settings');
  // Her login of before is still there. It ended at Zernio (above), which Madison sees when its token of an hour is due.
  await expect(card()).toContainText('Connected to Zernio: Example workspace', { timeout: 60_000 });
  await fake.scenario({ login: { person: GINA_AT_ZERNIO } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Connected to Zernio: Example workspace');
  // Once Madison made a rule there, another Zernio workspace is refused, and the connection of now works on.
  cloudSql(
    `INSERT INTO madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at) VALUES ('${ginasWorkspace}', '1234567890', '{"rule-1": "cpc-drift"}', now(), now())`,
  );
  await fake.scenario({ login: { person: GINA_AT_ZERNIO, workspace: 'Another shop' } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('contact support to change the workspace', { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Connected to Zernio: Example workspace');
  await shot(page, 'other-workspace');
  await card().getByRole('button', { name: 'Disconnect' }).click();
  await shot(page, 'disconnect-question');
  await card().getByRole('button', { name: 'Disconnect' }).click();
  // With no login, a workspace of a Google Madison has its field for the API key again.
  await expect(card()).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Zernio API key' })).toBeVisible();
  expect(loginsOf(GINA.email)).toBe(0);
});
