import { expect, test, type Page } from '@playwright/test';

import { adAccounts, fake, GOOGLE_CONNECTION, META_CONNECTION, usual, type Scenario } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, openPicker, step } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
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
  await expect(adsRow(page, 'Google Ads')).toContainText('Login ended', { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads').getByRole('button', { name: 'Reconnect Google Ads' })).toBeVisible();
  await shot(page, 'ad-accounts-reconnect');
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
