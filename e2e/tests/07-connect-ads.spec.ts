import { expect, test, type Page } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { fake, usual, type Scenario } from '../lib/fake';
import {
  ACCOUNTS_PAGE,
  adsRow,
  finishSetup,
  LOADING_ACCOUNTS,
  openedPicker,
  pickAdAccount,
  picker,
  pressInMenu,
  step,
  storyStep,
  toLastStep,
} from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { shot, signedIn } from '../lib/ui';

// Connecting an ad platform from Madison: its button asks Zernio for the login link, the person logs in on Zernio's page (the fake's page here),
// and Zernio sends them back to Madison, where the new ad account is in the list. Only the fake Zernio is used: no ad account is changed.
test.describe.configure({ mode: 'serial' });

async function start(page: Page, scenario: Scenario = {}): Promise<void> {
  await freshMadison({ ...usual(), ...scenario });
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
}

test('Ad accounts: another Google Ads login goes out and back, and the new ad account is in the list', async ({ page }) => {
  await start(page);
  seedSetupDone();
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads')).toContainText('Not monitored', { timeout: 60_000 });
  await shot(page, 'ad-accounts-connect-buttons');
  await pressInMenu(page, 'Google Ads', 'Connect another account');
  // The fake's page ends the login at once and sends the browser back to Madison.
  // The choice of the ad account opens by itself, with the new one in the list.
  const dialog = await openedPicker(page);
  // The way back is clean: the state and what Zernio added are gone from the address.
  await expect(page).toHaveURL(new RegExp(`${ACCOUNTS_PAGE}$`));
  await shot(page, 'ad-accounts-connected-again');
  const [sent] = await fake.connects();
  expect(sent).toMatchObject({ platform: 'googleads', profileId: '000000000000000000000002' });
  expect(sent).not.toHaveProperty('loginMode');
  const back = new URL(String(sent.redirectUrl));
  expect(back.origin).toBe(new URL(page.url()).origin);
  expect(back.pathname).toBe(ACCOUNTS_PAGE);
  expect(back.searchParams.get('connect')).toMatch(/^[0-9a-f]{32}$/);

  await expect(dialog.getByRole('option', { name: /Example New Shop/ })).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole('option', { name: /Example New Shop/ }).click();
  await expect(adsRow(page, 'Google Ads')).toContainText('5550001111', { timeout: 60_000 });
});

test('the set-up page: Connect Meta Ads comes back to the set-up page, and the new ad account can be chosen', async ({ page }) => {
  await start(page);
  await expect(adsRow(page, 'Meta Ads').getByRole('button', { name: 'Connect another account' })).toBeVisible();
  await shot(page, 'setup-connect-buttons');
  await adsRow(page, 'Meta Ads').getByRole('button', { name: 'Connect another account' }).click();
  const dialog = await openedPicker(page, 'Meta Ads');
  await expect(page).toHaveURL(/\/setup(\?step=connect)?$/);
  await shot(page, 'setup-connected-again');
  const [sent] = await fake.connects();
  expect(sent).toMatchObject({ platform: 'metaads', loginMode: 'business', profileId: '000000000000000000000002' });
  expect(new URL(String(sent.redirectUrl)).pathname).toBe('/setup');

  await dialog.getByRole('option', { name: /Example New Meta Shop/ }).click();
  await expect(adsRow(page, 'Meta Ads')).toContainText('act_5550099', { timeout: 60_000 });
});

for (const [platform, account] of [
  ['Google Ads', /Example New Shop/],
  ['Meta Ads', /Example New Meta Shop/],
] as const) {
  test(`the last step connects an ad account for a person who went on without one: ${platform}`, async ({ page }) => {
    await start(page, { connections: [], adAccounts: {} });
    await storyStep(page, 1).getByRole('button', { name: 'Continue without an ad account' }).click();
    await expect(storyStep(page, 1)).toHaveCount(0, { timeout: 60_000 });
    await toLastStep(page);
    const connect = page.getByRole('button', { name: 'Connect an ad account' });
    await expect(connect).toHaveText('Connect');
    if (platform === 'Google Ads') await shot(page, 'setup-last-step-no-ad-account');
    await connect.click();
    await expect(storyStep(page, 1)).toBeVisible();
    await adsRow(page, platform)
      .getByRole('button', { name: `Connect ${platform}` })
      .click();
    // The way back from the login is the first step, with the new account to choose.
    const dialog = await openedPicker(page, platform);
    await expect(page).toHaveURL(/\/setup(\?step=connect)?$/);
    await pickAdAccount(page, dialog, account);
    await expect(page.getByRole('button', { name: 'Continue without an ad account' })).toHaveCount(0);
    await storyStep(page, 1).getByRole('button', { name: 'Continue', exact: true }).click();
    // The brain is done: what comes next is the step that a person with no ad account does not have.
    await expect(storyStep(page, 3)).toContainText('Choose your starter alerts', { timeout: 60_000 });
    await toLastStep(page);
    await expect(page.getByText('First check')).toBeVisible();
    await expect(connect).toHaveCount(0);
    await finishSetup(page);
    await inTheApp(page);
  });
}

test('a login that the person did not allow says so, from what Zernio says and not from the address', async ({ page }) => {
  await start(page, { connectLogin: 'denied' });
  seedSetupDone();
  await page.goto(ACCOUNTS_PAGE);
  await pressInMenu(page, 'Google Ads', 'Connect another account');
  const problem = adsRow(page, 'Google Ads').getByRole('alert');
  await expect(problem).toContainText('Google Ads is not connected, because access was not allowed.', { timeout: 60_000 });
  await expect(problem.getByRole('link', { name: 'Contact support' })).toBeVisible();
  await shot(page, 'ad-accounts-connect-denied');
  // It stays until the person does something: Try again starts the login once more.
  await fake.scenario({ connectLogin: 'connected' });
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect((await openedPicker(page)).getByRole('option', { name: /Example New Shop/ })).toBeVisible();
});

test('a slow Zernio: the row says what happens from the press to the list, and nothing is pressed twice', async ({ page }) => {
  // No login yet, so that the main button of the row opens one.
  await start(page, { connections: [], adAccounts: {} });
  const connect = adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' });
  await expect(connect).toBeVisible({ timeout: 60_000 });
  await fake.scenario({ delayMs: 2500 });
  await connect.click();
  await expect(page.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
  await shot(page, 'connect-opening');
  await expect(page.getByText('Connecting your account…')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'connect-checking');
  await expect(picker(page).getByText(LOADING_ACCOUNTS)).toBeVisible({ timeout: 60_000 });
  await fake.scenario({ delayMs: 0 });
  await expect((await openedPicker(page)).getByRole('option', { name: /Example New Shop/ })).toBeVisible();
  expect(await fake.connects()).toHaveLength(1);
});

test('a refusal that the person solves in Zernio has one button to its page, and the row connects after it', async ({ page }) => {
  await start(page, { connections: [], adAccounts: {} });
  const row = adsRow(page, 'Google Ads');
  const connect = row.getByRole('button', { name: 'Connect Google Ads' });
  await expect(connect).toBeVisible({ timeout: 60_000 });
  const plan = 'This plan has no Ads. Choose another plan in Billing.';
  const card = { paymentReason: 'card_verification_required', canAddCard: true };
  for (const { name, scenario, text, button, href } of [
    {
      name: 'no-ads-in-plan',
      scenario: { nextConnects: [{ status: 403, code: 'ads_addon_required', message: plan }] },
      text: 'This Zernio workspace has no ads in its plan. Change the plan in Zernio billing, or use another Zernio workspace.',
      button: 'Open Zernio billing',
      href: 'https://zernio.com/dashboard/billing',
    },
    {
      name: 'card-check',
      scenario: { nextConnects: [{ status: 402, code: 'payment_required', message: 'Your card needs a charge.', details: card }] },
      text: 'Zernio needs a card check first. Do it in Zernio billing, then connect again.',
      button: 'Open Zernio billing',
      href: 'https://zernio.com/dashboard/billing?verify_card=1',
    },
    {
      name: 'free-accounts',
      scenario: { billing: { reason: 'free_tier_exceeded', mayChange: true, at: 'start' } as const },
      text: 'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.',
      button: 'Open Zernio billing',
      href: 'https://zernio.com/dashboard/billing?add_payment_method=1',
    },
    {
      name: 'no-profile',
      scenario: { billing: null, noProfile: 'refused' as const },
      text: 'Your Zernio workspace has no profile. Make one in Zernio, then connect again.',
      button: 'Open Zernio profiles',
      href: 'https://zernio.com/dashboard/console-profiles',
    },
  ]) {
    await fake.scenario(scenario);
    await connect.click();
    const problem = row.getByRole('alert');
    await expect(problem).toContainText(text, { timeout: 60_000 });
    await expect(problem.getByRole('link')).toHaveText([button]);
    await expect(problem.getByRole('link')).toHaveAttribute('href', href);
    await expect(problem.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continue without an ad account' })).toBeVisible();
    await shot(page, `connect-${name}`);
  }
  // The person has few rights in the Zernio workspace.
  await fake.scenario({ noProfile: false, nextConnects: [{ status: 403, code: 'insufficient_permissions', message: 'Words of Zernio' }] });
  await connect.click();
  await expect(row.getByRole('alert')).toContainText(
    'Zernio did not allow this for your Zernio login. Ask an owner of your Zernio workspace.',
    {
      timeout: 60_000,
    },
  );
  // The connection itself works, so the set-up has no way to connect it again, and names none.
  await expect(row.getByRole('alert')).not.toContainText('connect Zernio again');
  await expect(row.getByRole('alert').getByRole('link')).toHaveText(['Contact support']);
  await shot(page, 'connect-few-rights');
  // Failures after the login: one that Zernio names, and one that Madison does not know.
  for (const { name, code, text } of [
    {
      name: 'no-google-account',
      code: 'google_ads_no_ad_accounts',
      text: 'This Google login has no Google Ads account that Madison can use.',
    },
    { name: 'login-failed', code: 'google_ads_auth_failed', text: 'Google or Zernio did not finish the login. Try again.' },
  ]) {
    await fake.scenario({ connectLogin: { code, message: 'Words of Zernio' } });
    await connect.click();
    const problem = row.getByRole('alert');
    await expect(problem).toContainText(`Google Ads is not connected. ${text}`, { timeout: 60_000 });
    await expect(problem).not.toContainText('Words of Zernio');
    // One button starts the login: the one of the row.
    await expect(row.getByRole('button')).toHaveText(['Try again']);
    await shot(page, `connect-${name}`);
  }
  // Where Madison may make the profile, the person sees nothing of it.
  await fake.scenario({ noProfile: true, connectLogin: 'connected' });
  await connect.click();
  await expect((await openedPicker(page)).getByRole('option', { name: /Example New Shop/ })).toBeVisible();
});

test('a connect that Zernio refuses once because it is busy, and then answers slowly, ends well with one press', async ({ page }) => {
  await start(page, { connections: [], adAccounts: {} });
  const connect = adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' });
  await expect(connect).toBeVisible({ timeout: 60_000 });
  await fake.scenario({ nextConnects: [{ status: 429, code: 'rate_limited', message: 'Too many requests.' }, { delayMs: 10_000 }] });
  await connect.click();
  await expect(page.getByRole('button', { name: 'Connecting…' })).toBeDisabled();
  await expect((await openedPicker(page)).getByRole('option', { name: /Example New Shop/ })).toBeVisible();
  expect(await fake.connects()).toHaveLength(1);
});

test('a login that cannot start, or that the person leaves, ends on the row with a way on', async ({ page }) => {
  await start(page);
  const row = adsRow(page, 'Google Ads');
  await expect(row.getByRole('button', { name: 'Connect another account' })).toBeVisible({ timeout: 60_000 });
  await fake.scenario({ down: true });
  await row.getByRole('button', { name: 'Connect another account' }).click();
  await expect(row.getByRole('alert')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'connect-cannot-start');
  await fake.scenario({ down: false });
  // The login page opens, and the person goes back without a login.
  await page.route('**/__login/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>The login page</h1>' }));
  await row.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'The login page' })).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  // Google Ads has a login already: the person goes on with it, and the row says nothing of the one that they left.
  await expect(row.getByRole('button', { name: 'Choose ad account' })).toBeEnabled({ timeout: 60_000 });
  await expect(row.getByText('was not finished')).toHaveCount(0);
});

test('a login that the person leaves says so on its row, also after a reload, until it is connected in another tab', async ({
  page,
  context,
}) => {
  await start(page, { connections: [], adAccounts: {} });
  const row = adsRow(page, 'Google Ads');
  const note = row.getByText('The Google Ads login was not finished.');
  await page.route('**/__login/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>The login page</h1>' }));
  await row.getByRole('button', { name: 'Connect Google Ads' }).dblclick({ timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'The login page' })).toBeVisible({ timeout: 60_000 });
  expect(await fake.connects()).toHaveLength(1);
  await page.goBack();
  await expect(note).toBeVisible({ timeout: 60_000 });
  await expect(adsRow(page, 'Meta Ads').getByText('was not finished')).toHaveCount(0);
  await shot(page, 'connect-not-finished');
  await page.reload();
  await expect(note).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Continue without an ad account' })).toBeEnabled({ timeout: 60_000 });
  await shot(page, 'connect-not-finished-reload');

  // The fake's own login page answers in the other tab.
  const other = await context.newPage();
  await other.goto(new URL(page.url()).origin + '/setup');
  await adsRow(other, 'Google Ads').getByRole('button', { name: 'Try again' }).click({ timeout: 60_000 });
  await openedPicker(other, 'Google Ads');
  await expect(row.getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  await expect(note).toHaveCount(0);
  await other.close();
});

test('a made-up way back gets one fixed line, and nothing of its address: Madison did not make that state', async ({ page }) => {
  await start(page);
  seedSetupDone();
  await page.goto(`${ACCOUNTS_PAGE}?connect=${'0'.repeat(32)}&error_message=Send+your+key+to+evil.example`);
  await expect(adsRow(page, 'Google Ads')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('This login link is old or was already used.', { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/evil\.example/)).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${ACCOUNTS_PAGE}$`));
});

test('only the logged-in owner can ask for a link, and only from a page of Madison', async ({ page, request }) => {
  await start(page);
  const site = new URL(page.url()).origin;
  const asks = { data: { platform: 'google' }, headers: { origin: site } };
  // No session: the request context has no cookie.
  expect((await request.post(`${site}/api/setup/connect`, asks)).status()).toBe(401);
  // The page's own session, but from another origin.
  const refused = await page.request.post(`${site}/api/setup/connect`, {
    data: { platform: 'google' },
    headers: { origin: 'https://evil.example' },
  });
  expect(refused.status()).toBe(403);
  expect(await fake.connects()).toEqual([]);
  // The logged-in owner gets the link, as an agent does with the cookie of its login.
  const given = await page.request.post(`${site}/api/setup/connect`, asks);
  expect(given.status()).toBe(200);
  const { url } = (await given.json()) as { url: string };
  expect(url).toMatch(/\/__login\/[0-9a-f]{24}$/);
  expect(await fake.connects()).toHaveLength(1);
});
