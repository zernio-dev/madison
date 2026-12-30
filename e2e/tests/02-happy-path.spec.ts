import { expect, test, type Page } from '@playwright/test';

import { inTheApp, inTheAppWithItsMenu, onTheLoginPage, openAccountMenu } from '../lib/account-menu';
import { both, fake, usual, KEY, PERSON, PERSON_EMAIL, SECOND_KEY, SECOND_PERSON } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, chooseAdAccount, finishSetup, openPicker, step, storyStep } from '../lib/flow';
import { freshMadison, restartStack, sql } from '../lib/stack';
import { expectNoSideScroll, expectProfilePicture, shot, signInWith, signOut, textOf } from '../lib/ui';

/** The flow of a new person, from the first login to a restart of the stack. One step after the other, in one browser. */
test.describe.configure({ mode: 'serial' });

let page: Page;
/** Continue of the story's first step: the Zernio key and the ad accounts. */
const next = (p: Page) => storyStep(p, 1).getByRole('button', { name: 'Continue', exact: true });

test.beforeAll(async ({ browser }) => {
  await freshMadison();
  await fake.scenario(both());
  page = await (await browser.newContext()).newPage();
});
test.afterAll(async () => {
  await page.context().close();
});

test('log in with the key: the name and email are the ones from Zernio', async () => {
  await page.goto('/');
  await signInWith(page);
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

test('the set-up page asks for an ad account, and Continue waits for it', async () => {
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toBeVisible();
  await expect(storyStep(page, 1)).toContainText('Connect your ads');
  await expect(step(page, 2)).toContainText('Google Ads');
  await expect(step(page, 2)).toContainText('Meta Ads');
  await expect(next(page)).toBeDisabled();
  await expect(next(page)).toHaveAccessibleDescription('Choose an ad account first.');
  await shot(page, 'setup-start');
  await expectNoSideScroll(page);
});

test('choose a Google ad account; the server makes its rules, and the row says when they are ready', async () => {
  const dialog = await openPicker(page, 'Google Ads');
  await shot(page, 'setup-picker-google');
  await dialog.getByRole('option', { name: /Example Shop/ }).click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await expect
    .poll(async () => (await fake.log()).some((line) => line.startsWith('201 POST /api/v1/ads/rules')), { timeout: 120_000 })
    .toBe(true);
  await expect(adsRow(page, 'Google Ads').getByRole('status', { name: 'Alert rules of Google Ads' })).toHaveText('Alert rules ready.', {
    timeout: 120_000,
  });
  // One line, and no screen for the rules.
  await expect(page.getByText(/Madison.s rules|Update rules|Differs/)).toHaveCount(0);
  await expect(page.getByRole('group', { name: /^Rules of/ })).toHaveCount(0);
  await shot(page, 'setup-google-chosen');
});

test('Meta is a quiet choice after that, and can be skipped', async () => {
  await expect(adsRow(page, 'Meta Ads').getByRole('button', { name: 'Choose ad account' })).toHaveAttribute('data-variant', 'outline');
  await expect(next(page)).toBeEnabled({ timeout: 60_000 });
});

test('a Meta ad account chosen too gets its rules with no screen for them', async () => {
  const made = async () => (await fake.log()).filter((line) => line.startsWith('201 POST /api/v1/ads/rules')).length;
  // Google's rules are all made: its row said so above.
  await expect(next(page)).toBeEnabled({ timeout: 120_000 });
  const before = await made();
  await chooseAdAccount(page, 'Meta Ads', /Example Meta Shop/);
  await expect(adsRow(page, 'Meta Ads')).toContainText('5550001', { timeout: 60_000 });
  await expect.poll(made, { timeout: 120_000 }).toBeGreaterThan(before);
  await expect(page.getByText(/Madison.s rules|Update rules|Differs/)).toHaveCount(0);
});

test('the rest of the story, then Open Madison: the app opens', async () => {
  await finishSetup(page);
  await inTheAppWithItsMenu(page);
  // The side bar of the app has the picture; the set-up has none.
  await expectProfilePicture(page);
  await shot(page, 'dashboard');
  // The set-up is over for good: a new load of the page opens the app too.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0);
});

test('the rules page opens', async () => {
  await page.goto('/rules');
  await expect(page.getByText(/Madison.s rules|No rules yet/).first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await shot(page, 'rules');
});

test('Brain > Files: the company folder opens as a tree, and a file is read', async () => {
  await page.goto('/brain');
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  const tree = page.getByRole('navigation', { name: 'Company folder' });
  await expect(tree.getByRole('button', { name: 'knowledge' })).toBeVisible({ timeout: 60_000 });
  // The git folder is not listed.
  await expect(tree.getByRole('button', { name: '.git' })).toHaveCount(0);
  await tree.getByRole('button', { name: 'README.md' }).click();
  await expect(page.getByRole('article', { name: 'README.md' })).toContainText('company', { ignoreCase: true });
  await expect(page.getByRole('button', { name: 'Open folder' })).toHaveCount(0);
  await expect(page.getByText('./company in your Madison folder')).toBeVisible();
  await shot(page, 'brain-files');
});

test('a check by hand works', async () => {
  await page.goto('/');
  const before = Number(sql("select count(*) from madison_sweeps where trigger = 'manual'"));
  await page.getByRole('tab', { name: 'Runs', exact: true }).click();
  await page
    .getByRole('button', { name: /Run the hourly checks now|Run check/i })
    .first()
    .click();
  await expect
    .poll(() => Number(sql("select count(*) from madison_sweeps where trigger = 'manual'")), { timeout: 120_000 })
    .toBeGreaterThan(before);
  await expect(page.getByText(/ad account to check\.|Choose an ad account first/)).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await shot(page, 'dashboard-after-run');
});

test('Ad accounts: a tab of the navigation, with each account, its state and what Madison knows of it', async () => {
  // The check of the test before has ended, so what the page reads does not change under it.
  await expect.poll(() => sql("select count(*) from madison_sweeps where status = 'running'"), { timeout: 120_000 }).toBe('0');
  const checked = sql("select count(*) from madison_sweeps where status = 'ok' and customer_id = '1234567890'") !== '0';
  await page.getByRole('link', { name: 'Ad accounts' }).first().click();
  await expect(page).toHaveURL(new RegExp(`${ACCOUNTS_PAGE}$`));
  for (const [platform, id] of [
    ['Google Ads', '1234567890'],
    ['Meta Ads', '5550001'],
  ] as const) {
    const row = adsRow(page, platform);
    await expect(row).toContainText(id, { timeout: 60_000 });
    await expect(row.getByText('Connected', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Change ad account' })).toBeVisible();
  }
  for (const text of ['Monitored', 'USD', 'America/New_York', 'Last check']) await expect(page.getByText(text).first()).toBeVisible();
  await expect(adsRow(page, 'Google Ads').getByText('None yet')).toHaveCount(checked ? 0 : 1);
  await expectNoSideScroll(page);
  await shot(page, 'ad-accounts');
});

test('Settings: the Claude section, no rules section, the theme in the account menu, and a new Zernio key', async () => {
  await page.goto('/settings');
  await expect(page.getByText('Logged in').first()).toBeVisible({ timeout: 60_000 });
  // The rules are on the Rules page, not here.
  await expect(page.getByRole('group', { name: /^Rules of/ })).toHaveCount(0);
  await expect(page.getByText(/Madison.s rules/)).toHaveCount(0);
  await expect(page.getByText(/Madison.s checks/)).toHaveCount(0);
  // The ad accounts have their own page.
  await expect(adsRow(page, 'Google Ads')).toHaveCount(0);
  // Claude has a working login: the row of its login says so. No field, no setting names, no line of what it uses.
  const claude = page.getByRole('group', { name: 'Claude login', exact: true });
  await expect(claude).toHaveCount(1);
  await expect(claude.getByText('Logged in')).toBeVisible({ timeout: 60_000 });
  await expect(claude.locator('input')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Replace token' })).toHaveCount(0);
  expect(await claude.innerText()).not.toMatch(/CLAUDE_CODE_OAUTH_TOKEN|restart|set in|\btoken\b/i);
  // The theme is a row of the account menu, beside Log out; Settings has no theme section of its own.
  await expect(page.locator('#app-content').getByRole('heading', { name: 'Theme' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Account of/ }).click();
  await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible();
  const theme = page.getByRole('menu').getByRole('group', { name: 'Theme' });
  await expect(theme.getByRole('menuitemradio')).toHaveCount(3);
  await expect(theme.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await shot(page, 'settings');
  await expectNoSideScroll(page);
  await step(page, 1).getByRole('button', { name: 'Change', exact: true }).click();
  await shot(page, 'settings-replace-key');
  await step(page, 1).getByLabel('Zernio API key').fill(SECOND_KEY);
  await step(page, 1).getByRole('button', { name: 'Add API key' }).click();
  // Saved: the field is gone, and the page shows nothing of the key.
  await expect(step(page, 1).getByLabel('Zernio API key')).toHaveCount(0, { timeout: 60_000 });
  await expect(step(page, 1)).toContainText('Connected', { timeout: 60_000 });
  // The new key belongs to another person: the menu says so.
  await expect(page.getByRole('button', { name: new RegExp(`Account of ${SECOND_PERSON}`) })).toBeVisible({ timeout: 30_000 });
  expect(await textOf(page)).not.toContain(SECOND_KEY);
});

test('log out, and log back in with the new key only', async () => {
  await signOut(page);
  await onTheLoginPage(page);
  await shot(page, 'logged-out');
  await signInWith(page, KEY);
  await expect(page.locator('#sign-in-problem')).toContainText('not accepted');
  await page.getByLabel('Zernio API key').fill(SECOND_KEY);
  await page.getByRole('button', { name: 'Open Madison' }).click();
  await inTheApp(page);
});

test('after a restart of the stack the data is still there', async () => {
  restartStack();
  // The fake Zernio is part of the stack and forgets its state: it is Zernio's data, not Madison's, so it is put back as it was.
  await fake.scenario({ ...usual(), ...both() });
  await page.context().clearCookies();
  await signInWith(page, SECOND_KEY);
  await inTheApp(page);
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await expect(adsRow(page, 'Meta Ads')).toContainText('5550001');
  await page.goto('/settings');
  await expect(step(page, 1)).toContainText('Connected', { timeout: 60_000 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0);
});
