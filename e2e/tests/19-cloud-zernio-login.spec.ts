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
import { adsRow, chooseAdAccount } from '../lib/flow';
import { seedMonitoring, seedSetupDone } from '../lib/seed';
import { json } from '../lib/seed-rows';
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
/** The row of Zernio at the top of Settings. */
const topRow = () => page.getByRole('group', { name: 'Zernio', exact: true });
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
  await expect(card()).toContainText('Example workspace', { timeout: 60_000 });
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
  await expect(card()).toContainText('Example workspace', { timeout: 60_000 });
  await expect(card().getByRole('button', { name: 'Allow changes' })).toHaveCount(0);
});

test('both: the address of a login that ended, opened again: the app opens, and the session is the same', async () => {
  await sessionEnds();
  // What the browser opens on the way: Zernio's page, and Madison's address after it.
  const opened: string[] = [];
  const note = (request: { url(): string }) => opened.push(request.url());
  page.on('request', note);
  await continueWithZernio(page, GINA_AT_ZERNIO);
  await inTheApp(page);
  page.off('request', note);
  const atZernio = opened.find((url) => new URL(url).pathname === '/oauth/authorize')!;
  const callback = opened.find((url) => new URL(url).pathname === '/api/auth/callback/zernio')!;
  const sessions = count('madison_auth_sessions');
  const refused: string[] = [];
  page.on('response', (response) => {
    if (response.status() === 302) refused.push(response.headers().location ?? '');
  });
  // A tab that opens again, and Back to Zernio's page, which leads to Madison once more: that way begins at another site.
  for (const again of [
    () => page.goto(callback),
    async () => {
      await page.goto('http://fake-zernio:4010/health');
      await page.evaluate((url) => window.location.assign(url), atZernio);
      await page.waitForURL((url) => url.origin === CLOUD_URL, { timeout: 30_000 });
    },
  ]) {
    refused.length = 0;
    await again();
    await inTheApp(page);
    // The login itself stays refused.
    expect(refused.some((to) => to.endsWith('/?error=state_mismatch'))).toBe(true);
    await expect(page).not.toHaveURL(/error=/);
    expect(count('madison_auth_sessions')).toBe(sessions);
  }
  // With no session the page says why, as before.
  await sessionEnds();
  await page.goto(callback);
  await expect(page.getByText('This login cannot be used any more, or it began in another browser.', { exact: false })).toBeVisible();
  await continueWithZernio(page, GINA_AT_ZERNIO);
  await inTheApp(page);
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
  // Said at once after the way back, before an ad account is chosen, and one time.
  const why =
    'Madison can see your ads, but can’t create alerts or change anything. To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio. Madison changes your ads only when you approve it, or by a rule that you set to automatic.';
  await expect(page.getByText(why)).toHaveCount(1);
  await expect(page.getByText(/can’t create alerts/)).toHaveCount(1);
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' })).toBeEnabled();
  await expectNoSideScroll(page);
  await shot(page, 'came-back-read-only-nothing-chosen');
  await fake.scenario({ login: { person: LENA } });
  await allow.click();
  await page.waitForURL('**/setup?**zernio=now-may-write**', { timeout: 60_000 });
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
  // The same workspace with no login of an ad platform.
  await fake.scenario({ connections: [], adAccounts: {} });
  await page.goto('/setup');
  await expect(picked).toContainText('has no ad account in Zernio yet. Connect one below, or change the workspace.', { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' })).toBeVisible();
  await shot(page, 'workspace-no-ad-account');
  await fake.scenario(usual());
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
  await expect(card()).toContainText('Connected', { timeout: 60_000 });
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
  // With no connection yet, the set-up and Settings say what to choose on Zernio's page.
  await page.goto('/setup');
  await expect(page.getByText('For alerts, “Ads” and “Accounts and profiles” need “Read and write” in Zernio.')).toBeVisible({
    timeout: 60_000,
  });
  await expectNoSideScroll(page);
  await shot(page, 'set-up-first-connect');
  // Zernio had said yes, and Madison could not store it: the page says whose side it is on.
  const ours = page.getByText('This is on our side.');
  await page.goto('/setup?zernio=not-saved');
  await expect(ours).toBeVisible({ timeout: 60_000 });
  await shot(page, 'set-up-not-saved');
  // There she connects that same Zernio account in Settings.
  finished(IDA.email);
  await page.goto('/settings');
  await expect(card()).toContainText('“Ads” and “Accounts and profiles” need “Read and write” in Zernio', { timeout: 60_000 });
  await shot(page, 'settings-first-connect');
  await page.goto('/settings?zernio=not-saved');
  await expect(ours).toBeVisible({ timeout: 60_000 });
  await shot(page, 'settings-not-saved');
  await card().getByRole('button', { name: 'Connect Zernio' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Example workspace');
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
  await page.goto('/?error=sign_in_ours');
  await expect(page.getByText('The login worked, but Madison could not finish it. This is on our side.')).toBeVisible({ timeout: 30_000 });
  await expect(zernioButton(page)).toBeEnabled({ timeout: 30_000 });
  await shot(page, 'login-ours');
  await page.goto('/?error=sign_in_cut');
  await expect(page.getByText('Madison could not finish the login.', { exact: false })).toBeVisible({ timeout: 30_000 });
  await shot(page, 'login-cut');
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
  // Every page says it, with the button: nobody looks for it in Settings.
  const ended = page.getByText('Your Zernio connection has ended. Madison can’t see your ads.');
  await page.goto('/chat');
  await expect(ended).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Connect again' })).toHaveCount(1);
  await expectNoSideScroll(page);
  await shot(page, 'login-ended-bar');
  await page.goto('/settings');
  await expect(card()).toContainText('Connection ended', { timeout: 60_000 });
  await shot(page, 'login-ended');
  await fake.scenario({ login: { person: HUGO, readOnly: true } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  // The login of before could change ads.
  await expect(page.getByText('Madison can now only view your ads.')).toBeVisible({ timeout: 60_000 });
  await expect(ended).toHaveCount(0);
  await expect(card()).toContainText('View only', { timeout: 60_000 });
  await expect(card().getByRole('button', { name: 'Allow changes' })).toBeVisible();
  await expectNoSideScroll(page);
  await shot(page, 'read-only');
});

test('zernio: with a login that may only read, the set-up asks for the right, Monitoring says that nothing is watched, and one press changes it', async () => {
  // The Rules page reads its list again once a minute.
  test.setTimeout(5 * 60_000);
  const workspace = workspaceOf(HUGO_EMAIL);
  const allow = page.getByRole('button', { name: 'Allow changes' });
  const title = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
  await page.goto('/setup?step=connect');
  for (const [platform, name, id] of [
    ['Google Ads', /Example Shop/, '1234567890'],
    ['Meta Ads', /Example Meta Shop/, '5550001'],
  ] as const) {
    await chooseAdAccount(page, platform, name);
    await expect(adsRow(page, platform)).toContainText(id, { timeout: 60_000 });
  }
  await expect(allow).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Continue without alerts' })).toBeEnabled();
  await expectNoSideScroll(page);
  await shot(page, 'set-up-allow-changes');
  // Without the right, the set-up goes on, and its end says what is missing.
  await page.getByRole('button', { name: 'Continue without alerts' }).click();
  const rules = page.getByRole('region', { name: /: Choose your starter alerts$/ });
  await expect(rules).toBeVisible({ timeout: 60_000 });
  await rules.getByRole('button', { name: /^Continue/ }).click();
  const last = page.getByRole('region', { name: /: Your alerts are missing$/ });
  await expect(last).toBeVisible({ timeout: 60_000 });
  await expect(last.getByText('Madison can see your ads, but can’t create alerts or change anything.')).toBeVisible();
  await expect(allow).toHaveCount(1);
  await expect(last.getByRole('button', { name: 'Open Madison' })).toBeEnabled();
  await expect(page.getByText(/^(Madison is ready|First check)$/)).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'set-up-end-without-alerts');
  finished(HUGO_EMAIL);
  // The Rules page says the same, before the first hourly check of the workspace and after it has looked for Madison's rules.
  const notWatched = page.getByText('Madison does not watch your ads yet', { exact: true });
  await page.goto('/rules');
  await expect(notWatched).toBeVisible({ timeout: 60_000 });
  await expect(allow).toHaveCount(1);
  // Next has an empty alert on each page, for screen readers.
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'rules-nothing-watched');
  cloudSql(
    `INSERT INTO madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at)
     SELECT workspace_id, customer_id, '{}'::jsonb, now(), now() FROM madison_rules_setup WHERE workspace_id = '${workspace}'`,
  );
  await page.goto('/rules');
  await expect(notWatched).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('No rules yet')).toHaveCount(0);
  // No scheduler runs here: the rows of the hourly checks, as it writes them when nothing is made in Zernio, or only on one ad account.
  const checked = (where: string, statusFlip: 'ran' | 'skipped') => {
    // On an ad account with Madison's alerts, the check judges each of them.
    const alerts = statusFlip === 'ran' ? { 'zero-delivery': 'ran', 'cpc-blowout': 'ran', 'spend-pace': 'ran' } : {};
    const summary = {
      checks: { 'status-flip': statusFlip, ...alerts },
      counts: {},
      sources: {},
      skipReasons: { 'status-flip': 'rule-missing' },
    };
    cloudSql(`UPDATE madison_sweeps SET summary = ${json(summary)} WHERE workspace_id = '${workspace}' AND ${where}`);
  };
  cloudSql(
    `INSERT INTO madison_sweeps (id, kind, trigger, customer_id, started_at, finished_at, status, created_at, updated_at, workspace_id)
     SELECT substr(md5('unwatched-' || customer_id), 1, 24), 'hourly', 'cron', customer_id, now() - interval '20 minutes', now() - interval '19 minutes', 'ok', now(), now(), workspace_id
     FROM madison_rules_setup WHERE workspace_id = '${workspace}'`,
  );
  expect(count(`madison_sweeps WHERE workspace_id = '${workspace}'`)).toBe(2);

  checked('true', 'skipped');
  await page.goto('/');
  await expect(title('Madison does not watch your ads yet')).toBeVisible({ timeout: 60_000 });
  await expect(allow).toBeVisible();
  await expect(page.getByText(/^Nothing to fix (right now|so far)\.$/)).toHaveCount(0);
  await expect(page.getByTestId('ring-middle')).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'nothing-watched');

  checked("customer_id = '1234567890'", 'ran');
  await page.goto('/');
  await expect(title('Madison does not watch your Meta Ads yet')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Nothing to fix on Google Ads right now.')).toBeVisible();
  await shot(page, 'one-platform-not-watched');

  seedMonitoring({ run: cloudSql, workspace });
  checked('true', 'skipped');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /^You have \d+ open problems$/ })).toBeVisible({ timeout: 60_000 });
  await expect(allow).toBeVisible();
  await shot(page, 'nothing-watched-with-problems');
  await page.getByRole('tab', { name: 'Runs', exact: true }).click();
  const lastRow = page.getByRole('button', { name: 'Run the weekly checks now' });
  await expect(lastRow).toBeVisible();
  await shot(page, 'runs', { show: lastRow });
  await page.goto('/');
  await expect(allow).toBeVisible({ timeout: 60_000 });
  cloudSql(`DELETE FROM madison_findings WHERE workspace_id = '${workspace}'`);

  await fake.scenario({ login: { person: HUGO } });
  await allow.click();
  await page.waitForURL('**/?zernio=now-may-write', { timeout: 60_000 });
  // The alerts are made after the answer, and the page reads that by itself.
  await expect(title("Madison's checks are set up")).toBeVisible({ timeout: 60_000 });
  await expect(allow).toHaveCount(0);
  await expect(page.getByText(/^(No open problems( so far)?\.?|Nothing to fix (right now|so far)\.)$/)).toHaveCount(0);
  await shot(page, 'checks-set-up');

  // An ad account whose rules Madison has not found yet: the page says how many wait, and shows them by itself.
  cloudSql(`UPDATE madison_own_rules SET customer_id = 'later-' || customer_id WHERE workspace_id = '${workspace}'`);
  await page.goto('/rules');
  await expect(page.getByText('Madison is setting up its checks', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^\d+ rules in Zernio show here when that is done\.$/)).toBeVisible();
  await expect(allow).toHaveCount(0);
  await shot(page, 'rules-setting-up');
  // The last try to make the alerts failed: the page says it as Monitoring does, with the reason.
  const BUSY = 'Zernio was busy, so Madison could not finish the alerts. Madison tries again by itself.';
  const lastTry = (end: string) => cloudSql(`UPDATE madison_rules_setup SET ${end} WHERE workspace_id = '${workspace}'`);
  lastTry(`state = 'failed', problem = '${BUSY}'`);
  await page.goto('/rules');
  await expect(notWatched).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(BUSY, { exact: true })).toBeVisible();
  await expect(page.getByText(/^\d+ rules in Zernio show here after Madison's next check\.$/)).toBeVisible();
  await expect(page.getByText('Madison is setting up its checks')).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'rules-first-try-failed');
  lastTry(`state = 'ready', problem = NULL`);
  cloudSql(`UPDATE madison_own_rules SET customer_id = replace(customer_id, 'later-', '') WHERE workspace_id = '${workspace}'`);
  await expect(page.getByRole('tab', { name: /Madison's checks/ })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Madison is setting up its checks')).toHaveCount(0);
  await page.goto('/settings');
  await expect(card()).toContainText('Connected', { timeout: 60_000 });
  await expect(card()).toContainText('View and change');
  await expect(card()).not.toContainText('View only');
});

test('zernio: an owner changes Madison to view only in Settings and back; each page says it, and a closed bar stays closed', async () => {
  const says = page.getByText('Madison can see your ads, but can’t create alerts or change anything.', { exact: true });
  await shot(page, 'card-view-and-change', { show: card() });
  await card().getByRole('button', { name: 'Change to view only' }).click();
  const question = page.getByRole('group', { name: 'Change to view only?' });
  await expect(question).toContainText('Madison can then only view your ads, and can’t create, change or stop alerts and rules.');
  await expectNoSideScroll(page);
  await shot(page, 'read-only-question', { show: card() });
  await question.getByRole('button', { name: 'Change to view only' }).click();
  await expect(page.getByText('Madison can now only view your ads.')).toBeVisible({ timeout: 60_000 });
  // Zernio is asked only for reading.
  expect(askedRights.at(-1)!.filter((right) => right.endsWith(':write'))).toEqual([]);
  await expect(card()).toContainText('View only', { timeout: 60_000 });
  await expect(topRow().getByRole('button', { name: 'Allow changes' })).toBeVisible();
  await expectNoSideScroll(page);
  await shot(page, 'read-only-chosen');
  await shot(page, 'card-view-only', { show: card() });
  await page.goto('/chat');
  await expect(says).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'no-right-bar');
  await page.goto('/brain');
  await expect(says).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'no-right-bar-on-a-page');
  // The same for a person who is no owner: whom to ask, and no button.
  const role = (is: string) =>
    cloudSql(`UPDATE madison_members SET role = '${is}' WHERE user_id = (SELECT id FROM madison_auth_users WHERE email = '${HUGO_EMAIL}')`);
  role('member');
  await page.goto('/brain');
  await expect(page.getByText('Ask the owner of the workspace to allow it.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Allow changes' })).toHaveCount(0);
  await expectNoSideScroll(page);
  await shot(page, 'no-right-bar-of-a-member');
  await page.goto('/settings');
  await expect(card()).toContainText('View only', { timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Allow changes' })).toHaveCount(0);
  await shot(page, 'view-only-of-a-member');
  role('owner');
  // Back from Zernio without it: what to choose there, on a page and in Settings.
  for (const at of ['/brain', '/settings']) {
    await page.goto(`${at}?zernio=still-read-only`);
    await expect(page.getByText('Nothing changed. Madison can still only view your ads.')).toBeVisible({ timeout: 60_000 });
    // The bar has the button on each page. In Settings the row at the top and the card have it too.
    await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow changes' })).toHaveCount(at === '/settings' ? 3 : 1, { timeout: 60_000 });
    await expectNoSideScroll(page);
    await shot(page, `came-back-without-it-${at.slice(1)}`);
  }
  await page.goto('/chat');
  await expect(says).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(says).toHaveCount(0);
  await page.goto('/settings');
  await expect(card()).toContainText('View only', { timeout: 60_000 });
  // A connect again keeps the choice, and the bar stays closed.
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  expect(askedRights.at(-1)!.filter((right) => right.endsWith(':write'))).toEqual([]);
  await page.goto('/chat');
  await expect(page.getByRole('textbox').first()).toBeVisible({ timeout: 60_000 });
  await expect(says).toHaveCount(0);
  await page.goto('/settings');
  await topRow().getByRole('button', { name: 'Allow changes' }).click();
  await expect(
    page.getByText('Madison can now create alerts, and change your ads when you approve it or by a rule that you set to automatic.'),
  ).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('View and change', { timeout: 60_000 });
  await shot(page, 'may-change-again');
  // The connection of an ad platform ends: the bar names it, with its logo and the way on.
  const [google, meta] = usual().connections!;
  await fake.scenario({ connections: [{ ...google!, needsReconnect: true }, meta!] });
  await page.goto('/brain');
  await expect(page.getByText('Your Google Ads connection has ended. Madison can’t check these ads.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Connect again' })).toHaveCount(1);
  await expectNoSideScroll(page);
  await shot(page, 'google-ads-ended-bar');
  await fake.scenario({ connections: usual().connections });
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
  await expect(card()).toContainText('Example workspace', { timeout: 60_000 });
  await fake.scenario({ login: { person: GINA_AT_ZERNIO } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('Zernio is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Example workspace');
  // Once Madison made a rule there, another Zernio workspace is refused, and the connection of now works on.
  cloudSql(
    `INSERT INTO madison_own_rules (workspace_id, customer_id, rule_checks, created_at, updated_at) VALUES ('${ginasWorkspace}', '1234567890', '{"rule-1": "cpc-drift"}', now(), now())`,
  );
  await fake.scenario({ login: { person: GINA_AT_ZERNIO, workspace: 'Another shop' } });
  await card().getByRole('button', { name: 'Connect again' }).click();
  await expect(page.getByText('contact support to change the workspace', { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(card()).toContainText('Example workspace');
  await shot(page, 'other-workspace');
  await card().getByRole('button', { name: 'Disconnect' }).click();
  await shot(page, 'disconnect-question');
  await card().getByRole('button', { name: 'Disconnect' }).click();
  // With no login, a workspace of a Google Madison has its field for the API key again.
  await expect(card()).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Zernio API key' })).toBeVisible();
  expect(loginsOf(GINA.email)).toBe(0);
});
