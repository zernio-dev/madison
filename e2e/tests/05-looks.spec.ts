import { expect, test } from '@playwright/test';

import { usual } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, step } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// The two looks that every screen must have: a phone, and dark mode. `shot` saves every other screen in all four looks.
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await freshMadison(usual());
});

const luminance = (rgb: string) => {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('dark mode: the login page follows the system, and the text stays readable', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible();
  const [background, text] = await page.evaluate(() => [
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.querySelector('h1')!).color,
  ]);
  expect(luminance(background)).toBeLessThan(80);
  expect(luminance(text)).toBeGreaterThan(160);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g) ?? []).map(Number);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }),
      { timeout: 5_000 },
    )
    .toBeGreaterThan(160);
});

test('a phone: the login page, the set-up page, Ad accounts and Settings do not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expectNoSideScroll(page);
  await signedIn(page);
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  seedSetupDone();
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads')).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts-phone-check');
  await page.goto('/settings');
  await expect(step(page, 1)).toBeVisible({ timeout: 60_000 });
  await expectNoSideScroll(page);
  await shot(page, 'settings-phone-check');
});
