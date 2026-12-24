import { expect, test, type Page } from '@playwright/test';

import { adAccounts, fake, GOOGLE_CONNECTION, META_CONNECTION, usual, type Scenario } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, chooseAdAccount, openPicker, step, toastWith } from '../lib/flow';
import { seedNoAlertsHere, seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// What the ad account step does with the worlds that Zernio can have. Each test starts a new Madison: the owner is made by the login.
test.describe.configure({ mode: 'serial' });

async function start(page: Page, scenario: Scenario): Promise<void> {
  await freshMadison({ ...usual(), ...scenario });
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
}

test('a login with no ad account: the picker says so in its list, with another account and Look again', async ({ page }) => {
  await start(page, { adAccounts: { [GOOGLE_CONNECTION]: [], [META_CONNECTION]: [] } });
  const dialog = await openPicker(page);
  await expect(dialog.getByText('Your Google Ads login has no ad account.')).toBeVisible();
  await shot(page, 'setup-no-ad-accounts');
  await expect(dialog.getByRole('button', { name: 'Connect another account' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Look again' })).toBeVisible();
});

test('no connection at all: each row has one button to connect', async ({ page }) => {
  await start(page, { connections: [], adAccounts: {} });
  await expect(adsRow(page, 'Google Ads').getByRole('button')).toHaveText(['Connect']);
  await expect(adsRow(page, 'Meta Ads').getByRole('button')).toHaveText(['Connect']);
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' })).toBeVisible();
  await shot(page, 'setup-no-connection');
});

test('only one platform: the other one waits, and the one is enough', async ({ page }) => {
  await start(page, { connections: usual().connections!.slice(0, 1) });
  await expect(adsRow(page, 'Meta Ads').getByRole('button', { name: 'Connect Meta Ads' })).toBeVisible();
  const dialog = await openPicker(page);
  await dialog.getByRole('option', { name: /Example Shop/ }).click();
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await shot(page, 'setup-one-platform');
});

test('a connection that the ad platform ended asks to connect again', async ({ page }) => {
  await start(page, {});
  const dialog = await openPicker(page);
  await dialog.getByRole('option', { name: /Example Shop/ }).click();
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await fake.scenario({
    connections: [
      { id: GOOGLE_CONNECTION, platform: 'googleads', displayName: 'Example Google login', needsReconnect: true },
      usual().connections![1],
    ],
  });
  seedSetupDone();
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads')).toContainText('Connection ended', { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Reconnect Google Ads' })).toBeVisible();
  await shot(page, 'ad-accounts-reconnect');
});

test('a login that ended, connected again: the page says how it went, on a phone without scrolling', async ({ page }) => {
  await start(page, {});
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await chooseAdAccount(page, 'Meta Ads', /Example Meta Shop/);
  await expect(adsRow(page, 'Meta Ads')).toContainText('act_5550001', { timeout: 60_000 });
  const [google, meta] = usual().connections!;
  seedSetupDone();
  await page.setViewportSize({ width: 390, height: 844 });

  // The second row is the one that a phone can have below the screen.
  await fake.scenario({ connections: [google!, { ...meta!, needsReconnect: true }], connectLogin: 'denied' });
  await page.goto(ACCOUNTS_PAGE);
  await adsRow(page, 'Meta Ads').getByRole('button', { name: 'Reconnect Meta Ads' }).click({ timeout: 60_000 });
  const told = adsRow(page, 'Meta Ads').getByRole('alert');
  await expect(told).toContainText('The new Meta Ads login is not connected, because access was not allowed.', { timeout: 60_000 });
  await expect(told).toBeInViewport({ ratio: 1 });
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-again-denied', { show: told });

  await fake.scenario({
    connections: [{ ...google!, needsReconnect: true }, meta!],
    connectLogin: { code: 'google_ads_no_ad_accounts', message: 'google_ads_no_ad_accounts' },
  });
  await page.goto(ACCOUNTS_PAGE);
  const row = adsRow(page, 'Google Ads');
  await row.getByRole('button', { name: 'Reconnect Google Ads' }).click({ timeout: 60_000 });
  await expect(row.getByRole('alert')).toContainText('This Google login has no Google Ads account that Madison can use.', {
    timeout: 60_000,
  });
  await expect(row.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await shot(page, 'ad-accounts-again-refused');

  await fake.scenario({ connectLogin: 'connected' });
  await row.getByRole('button', { name: 'Try again: connect Google Ads' }).click();
  await expect(row.getByRole('alert')).toContainText(
    'The new login is connected, but ad account 1234567890 still uses the one that ended. Try again with the login of this ad account.',
    { timeout: 60_000 },
  );
  await expect(row).toContainText('Connection ended');
  await expect(row.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-again-another-login');

  await fake.scenario({ connectLogin: 'same' });
  await row.getByRole('button', { name: 'Try again: connect Google Ads' }).click();
  const back = toastWith(page, 'Google Ads is connected again.');
  await expect(back).toBeInViewport({ timeout: 60_000 });
  await expect(row).toContainText('Connected');
  await expect(row).not.toContainText('Connection ended');
  // It is on the screen for some seconds only, so each picture is made after a login of its own.
  await shot(page, 'ad-accounts-again-connected', { only: 'mobile' });
  await fake.scenario({ connections: [{ ...google!, needsReconnect: true }, meta!] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(ACCOUNTS_PAGE);
  await row.getByRole('button', { name: 'Reconnect Google Ads' }).click({ timeout: 60_000 });
  await expect(back).toBeVisible({ timeout: 60_000 });
  await shot(page, 'ad-accounts-again-connected', { only: 'desktop' });
});

test('the same login connected again on another profile: the row offers its connection, and the alerts come along', async ({ page }) => {
  await start(page, { keep: true });
  const made = async () => (await fake.log()).filter((line) => line.startsWith('201 POST /api/v1/ads/rules')).length;
  const dialog = await openPicker(page);
  await dialog.getByRole('option', { name: /Example Shop/ }).click();
  await expect(step(page, 2)).toContainText('Alert rules ready.', { timeout: 120_000 });
  const before = await made();
  expect(before).toBeGreaterThan(0);

  const again = '0000000000000000000000a2';
  const { connections, adAccounts: known } = usual();
  await fake.scenario({
    connections: [
      { id: GOOGLE_CONNECTION, platform: 'googleads', displayName: 'Example Google login', needsReconnect: true },
      { id: again, platform: 'googleads', displayName: 'Example Google login' },
      connections![1],
    ],
    adAccounts: { ...known, [again]: known![GOOGLE_CONNECTION] },
  });
  seedSetupDone();
  await page.goto(ACCOUNTS_PAGE);
  const row = adsRow(page, 'Google Ads');
  await expect(row).toContainText('Old connection', { timeout: 60_000 });
  await expect(row).toContainText('Another one in Zernio reaches this ad account.');
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-old-connection');

  await row.getByRole('button', { name: 'Switch connection of Google Ads' }).click();
  // The fake Zernio has no hourly numbers, so the page names the alerts that need them.
  await expect(row).toContainText('Alert rules ready. Not on this login: “1 - (Google) No impressions', { timeout: 120_000 });
  await expect(row).toContainText('Some of Madison’s alerts are also on at another login in Zernio.');
  await expect(row).not.toContainText('Old connection');
  expect(await made()).toBe(2 * before);
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-switched');

  // A third connection, while alerts are on at the two others: Madison asks before it makes more.
  const third = '0000000000000000000000a3';
  await fake.scenario({
    connections: [
      { id: again, platform: 'googleads', displayName: 'Example Google login', needsReconnect: true },
      { id: third, platform: 'googleads', displayName: 'Example Google login' },
      connections![1],
    ],
    adAccounts: { ...known, [again]: known![GOOGLE_CONNECTION], [third]: known![GOOGLE_CONNECTION] },
  });
  await page.goto(ACCOUNTS_PAGE);
  await row.getByRole('button', { name: 'Switch connection of Google Ads' }).click({ timeout: 60_000 });
  await expect(row).toContainText('Madison has no alerts on this login yet. The alerts on your other login stay as they are.', {
    timeout: 120_000,
  });
  expect(await made()).toBe(2 * before);
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-no-alerts-here');
  await row.getByRole('button', { name: 'Make the usual alerts' }).click();
  await expect(row).toContainText('Alert rules ready.', { timeout: 120_000 });
  expect(await made()).toBe(3 * before);

  // The hourly checks find no alert of Madison, and no choice says why.
  seedNoAlertsHere(third);
  await page.goto(ACCOUNTS_PAGE);
  await expect(row).toContainText('This login has no alerts from Madison.', { timeout: 60_000 });
  await expect(row.getByRole('button', { name: 'Make the usual alerts' })).toBeVisible();
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-no-alerts-found');
});

test('500 and more ad accounts: the picker lists them, and the search finds one', async ({ page }) => {
  await start(page, { adAccounts: { [GOOGLE_CONNECTION]: adAccounts(520), [META_CONNECTION]: [] } });
  const dialog = await openPicker(page);
  await expect(dialog.getByRole('option', { name: /^Example account 1 / })).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByRole('option')).toHaveCount(520);
  await shot(page, 'setup-picker-500');
  await dialog.getByRole('combobox').fill('account 417');
  // The id of another account holds 417 too.
  await expect(dialog.getByRole('option', { name: /^Example account 417 / })).toBeVisible();
  expect(await dialog.getByRole('option').count()).toBeLessThan(5);
  // Nothing matches: a plain line.
  await dialog.getByRole('combobox').fill('zzzzz');
  await expect(dialog.getByText('No ad account matches your search.')).toBeVisible();
  await dialog.getByRole('combobox').fill('account 417');
  await dialog.getByRole('combobox').press('Enter');
  await expect(adsRow(page, 'Google Ads')).toContainText(/Example account 417|2000000416/, { timeout: 60_000 });
});

test('long names are shown whole, with no sideways scroll on a phone', async ({ page }) => {
  const long = 'Example Wholesale Garden and Outdoor Furniture Distribution Company of the Greater Example Region 2026';
  const joined = 'Example_' + 'Averyveryveryverylongnamewithoutanyspace'.repeat(4);
  await start(page, {
    adAccounts: {
      [GOOGLE_CONNECTION]: [
        { id: '111-111-1111', name: long, businessName: long, currency: 'USD', timezone: 'America/New_York' },
        { id: '222-222-2222', name: joined, businessName: 'Example Co', currency: 'USD', timezone: 'America/New_York' },
      ],
      [META_CONNECTION]: [],
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openPicker(page);
  await expect(dialog.getByRole('option', { name: new RegExp(long.slice(0, 40)) })).toBeVisible();
  const cut = await dialog
    .getByRole('option')
    .evaluateAll((options) =>
      options.flatMap((option) =>
        [...option.querySelectorAll('p')]
          .filter((p) => p.scrollWidth > p.clientWidth + 1 || getComputedStyle(p).textOverflow === 'ellipsis')
          .map((p) => p.textContent),
      ),
    );
  expect(cut, 'a name is cut').toEqual([]);
  await expectNoSideScroll(page);
  await shot(page, 'setup-picker-long-names');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole('option', { name: new RegExp(long.slice(0, 40)) }).click();
  await expect(step(page, 2)).toContainText(long, { timeout: 60_000 });
});

test('an ad account with no currency cannot be picked, and says why', async ({ page }) => {
  await start(page, {
    adAccounts: {
      [GOOGLE_CONNECTION]: [{ id: '333-333-3333', name: 'Example New Account', businessName: null, currency: null, timezone: null }],
      [META_CONNECTION]: [],
    },
  });
  const dialog = await openPicker(page);
  const choice = dialog.getByRole('option', { name: /Example New Account/ });
  await expect(choice).toHaveAttribute('aria-disabled', 'true');
  await expect(choice).toContainText('currency or time zone is not known yet');
  // `force` does not wait until the panel has slid in.
  await expect(choice).toBeInViewport({ ratio: 1 });
  await choice.click({ force: true });
  await expect(dialog).toBeVisible();
  await shot(page, 'setup-picker-not-usable');
});

test('Zernio does not answer the list: a plain error', async ({ page }) => {
  await start(page, {});
  await fake.scenario({ down: true });
  await adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' }).click();
  await expect(page.getByText(/did not answer|try again|cannot reach|no answer/i).first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'setup-picker-zernio-down');
  await fake.scenario({ down: false });
});
