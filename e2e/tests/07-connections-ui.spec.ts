import { expect, test, type Locator, type Page } from '@playwright/test';

import { adAccounts, fake, GOOGLE_CONNECTION, META_CONNECTION, usual, type Scenario } from '../lib/fake';
import { adsRow, chooseAdAccount, LOADING_ACCOUNTS, openPicker, picker, pressInMenu, step, storyStep, toastWith } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// The Connections and set-up screens of a self-hosted Madison: one clear state for each ad account row, toasts for what happened, a picker of one
// fixed height, and no panel for staged changes when there is nothing to show. Only the fake Zernio is used.
test.describe.configure({ mode: 'serial' });

async function start(page: Page, scenario: Scenario = {}): Promise<void> {
  await freshMadison({ ...usual(), ...scenario });
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
}

/** What the buttons of a row say, or their label when they have no text (the small menu). */
const buttonsOf = (page: Page, platform: 'Google Ads' | 'Meta Ads') =>
  adsRow(page, platform)
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => (button.textContent ?? '').trim() || (button.getAttribute('aria-label') ?? '')));

test('no login of the platform in Zernio: one main button', async ({ page }) => {
  await start(page, { connections: [], adAccounts: {} });
  const row = adsRow(page, 'Google Ads');
  // No pill that says what the button says.
  await expect(row).not.toContainText('Not connected');
  expect(await buttonsOf(page, 'Google Ads')).toEqual(['Connect']);
  await expect(row.locator('svg').first()).toBeVisible();
  await shot(page, 'row-not-connected');
});

test('a login and no ad account chosen: "Choose ad account" is the main button, and connecting another is a small link', async ({
  page,
}) => {
  await start(page);
  const row = adsRow(page, 'Google Ads');
  await expect(row).not.toContainText('Not monitored');
  expect(await buttonsOf(page, 'Google Ads')).toEqual(['Choose ad account', 'Connect another account']);
  await expect(row.getByRole('button', { name: 'Choose ad account' })).toHaveAttribute('data-variant', 'default');
  await expect(row.getByRole('button', { name: 'Connect another account' })).toHaveAttribute('data-variant', 'link');
  await shot(page, 'row-choose');
});

test('an ad account chosen: shown with a green state, a toast says so, the menu changes and removes it', async ({ page }) => {
  await start(page);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(toastWith(page, 'Google Ads: Example Shop is chosen.')).toBeVisible({ timeout: 60_000 });
  const row = adsRow(page, 'Google Ads');
  await expect(row).toContainText('Example Shop', { timeout: 60_000 });
  await shot(page, 'toast-success');
  await expect(row).toContainText('1234567890');
  await expect(row).toContainText('Connected');
  // The badge matches: never "Not monitored" next to a chosen account.
  await expect(row).not.toContainText('Not monitored');
  expect(await buttonsOf(page, 'Google Ads')).toEqual(['More for Google Ads']);
  await shot(page, 'row-chosen');

  // The only chosen account cannot be removed: the menu has Change and Connect another account.
  await row.getByRole('button', { name: 'More for Google Ads' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Change ad account', 'Connect another account']);
  await page.keyboard.press('Escape');

  // With the other platform chosen too, Remove shows. The picker marks the account that is chosen now.
  await chooseAdAccount(page, 'Meta Ads', /Example Meta Shop/);
  await expect(adsRow(page, 'Meta Ads')).toContainText('Example Meta Shop', { timeout: 60_000 });
  const dialog = await openPicker(page, 'Google Ads');
  await expect(dialog.getByRole('option', { name: /Example Shop/ }).getByRole('img', { name: 'Chosen now' })).toBeVisible();
  // Another one is saved only after a confirm that names both.
  await dialog.getByRole('option', { name: /Example Outlet/ }).click();
  const change = page.getByRole('dialog', { name: 'Watch Example Outlet instead of Example Shop?' });
  await expect(change).toContainText('Its target, limits and competitors are removed');
  await shot(page, 'row-change-confirm');
  await change.getByRole('button', { name: 'Cancel' }).click();
  await expect(change).toHaveCount(0);
  await expect(row).toContainText('1234567890');
  await row.getByRole('button', { name: 'More for Google Ads' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Change ad account', 'Connect another account', 'Remove']);
  await shot(page, 'row-chosen-menu');
  await page.keyboard.press('Escape');
  await pressInMenu(page, 'Google Ads', 'Remove');
  const confirm = page.getByRole('dialog', { name: /Stop the work on/ });
  await expect(confirm).toBeVisible();
  await shot(page, 'row-remove-confirm');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect(toastWith(page, 'Google Ads: the ad account is removed.')).toBeVisible({ timeout: 60_000 });
  await expect(row.getByRole('button', { name: 'Choose ad account' })).toBeVisible({ timeout: 60_000 });
  // Meta Ads is still chosen, so Google Ads is now a choice, not a thing to do.
  await expect(row.getByRole('button', { name: 'Choose ad account' })).toHaveAttribute('data-variant', 'outline');
  await expect(row).not.toContainText('Not monitored');
});

test('a failed read of the ad accounts shows the message of Zernio in the picker, with Try again', async ({ page }) => {
  await start(page);
  await fake.scenario({ down: true });
  await adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' }).click();
  await expect(picker(page).getByRole('alert')).toContainText(/did not answer|try again|cannot reach|no answer/i, { timeout: 60_000 });
  await expect(picker(page).getByRole('button', { name: 'Try again' })).toBeVisible();
  // No inline banner with an OK button is left.
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toHaveCount(0);
  await shot(page, 'picker-error');
  await fake.scenario({ down: false });
});

/** The height of the dialog as laid out, once its open animation (a scale) has ended: a box in the middle of it is smaller. */
// The height once the dialog is open and still: no finite animation runs in it, and two reads in a row give the same height. Each read is
// short and synchronous; a read that fails (the dialog is re-rendered or not there yet) is tried again. Waiting on `animation.finished`
// failed with AbortError when the open animation was cancelled.
async function settledHeight(dialog: Locator): Promise<number> {
  let height = -1;
  await expect
    .poll(
      async () => {
        const before = height;
        height = await dialog.evaluate((element) => {
          const moving = element
            .getAnimations({ subtree: true })
            .some((animation) => animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity);
          return moving ? -1 : (element as HTMLElement).offsetHeight;
        });
        return height > 0 && height === before;
      },
      { message: 'the height of the picker settles', intervals: [100, 200, 250], timeout: 15_000 },
    )
    .toBe(true);
  return height;
}

test('the picker has one height with 0, 3 and 500 ad accounts, and while it loads', async ({ page }) => {
  await start(page);
  const heights: number[] = [];
  for (const count of [0, 3, 500]) {
    await fake.scenario({ adAccounts: { [GOOGLE_CONNECTION]: adAccounts(count), [META_CONNECTION]: [] } });
    const dialog = await openPicker(page);
    if (count === 0) await expect(dialog.getByText('Your Google Ads login has no ad account.')).toBeVisible();
    else await expect(dialog.getByRole('option')).toHaveCount(count);
    heights.push(await settledHeight(dialog));
    await shot(page, `picker-${count}`);
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
  }
  expect(new Set(heights).size, `the heights are ${heights.join(', ')}`).toBe(1);
  // The search box stays on top while the list scrolls inside.
  await fake.scenario({ adAccounts: { [GOOGLE_CONNECTION]: adAccounts(500), [META_CONNECTION]: [] } });
  const dialog = await openPicker(page);
  const search = dialog.getByRole('combobox');
  await settledHeight(dialog);
  const before = await search.boundingBox();
  await dialog.getByRole('listbox').evaluate((list) => list.scrollTo(0, list.scrollHeight));
  const after = await search.boundingBox();
  expect(after!.y).toBe(before!.y);
  await expect(dialog.getByRole('option', { name: /Example account 500 / })).toBeInViewport();
  // The loading state: Zernio answers slowly, and the dialog is there at once with the same height.
  await page.keyboard.press('Escape');
  await fake.scenario({ delayMs: 3000 });
  await adsRow(page, 'Google Ads').getByRole('button', { name: 'Choose ad account' }).click();
  const loading = picker(page);
  await expect(loading.getByText(LOADING_ACCOUNTS)).toBeVisible();
  expect(await settledHeight(loading)).toBe(heights[0]);
  await shot(page, 'picker-loading');
  await fake.scenario({ delayMs: 0 });
});

test('a Zernio that is slow does not hold the set-up: the page opens, says "Checking…", and brings the state by itself', async ({
  page,
}) => {
  await start(page);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  const [google, meta] = [adsRow(page, 'Google Ads'), adsRow(page, 'Meta Ads')];
  await expect(google).toContainText('Connected', { timeout: 60_000 });
  const goOn = page.getByRole('button', { name: 'Continue', exact: true });

  // No answer in the time of the longest read.
  await fake.scenario({ delayMs: 60_000 });
  await page.reload();
  for (const row of [google, meta]) {
    await expect(row.getByText('Checking…')).toBeVisible({ timeout: 9000 });
    await expect(row.getByRole('button')).toHaveCount(0);
  }
  await expect(page.getByText('Connected', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/does not answer/)).toHaveCount(0);
  await shot(page, 'zernio-checking');
  await expect(page.getByText('Zernio does not answer. Madison tries again.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Checking…')).toHaveCount(0);

  // It answers late: a press on Continue waits for it, and the set-up goes on by itself.
  await fake.scenario({ delayMs: 6000 });
  await page.reload();
  await expect(google.getByText('Checking…')).toBeVisible({ timeout: 9000 });
  await goOn.click();
  await expect(goOn).toBeDisabled();
  await expect(storyStep(page, 2)).toBeVisible({ timeout: 40_000 });

  // The later steps do not ask Zernio at all.
  await fake.scenario({ delayMs: 60_000 });
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 5000 });
  await fake.scenario({ delayMs: 0 });
});

test('the buttons of Settings have icons', async ({ page }) => {
  await start(page);
  seedSetupDone();
  await page.goto('/settings');
  for (const name of ['Check again', 'Change']) {
    await expect(page.getByRole('button', { name, exact: true }).locator('svg').first()).toBeVisible({ timeout: 60_000 });
  }
  await expectNoSideScroll(page);
  await shot(page, 'settings-icons');
});

test('no panel for staged changes when there is nothing to show', async ({ page }) => {
  await start(page);
  seedSetupDone();
  await page.goto('/chat');
  await expect(page.getByRole('region', { name: 'Chat with Madison' })).toBeVisible({ timeout: 60_000 });
  const staged = page.getByRole('complementary', { name: 'Changes', exact: true });
  await expect(staged).toHaveCount(0);
  // A conversation with no change in it has none either, and no space is kept for one.
  const session = await page.evaluate(async () => {
    const response = await fetch('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'An empty chat' }),
    });
    if (!response.ok) throw new Error(`creating the chat failed: ${response.status}`);
    return ((await response.json()) as { session: { id: string } }).session.id;
  });
  await page.goto(`/chat?conversation=${session}`);
  await expect(page.getByRole('region', { name: 'Chat with Madison' })).toBeVisible({ timeout: 60_000 });
  // Long enough for the list of ad changes to be read.
  await page.waitForTimeout(4000);
  await expect(staged).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Changes', exact: true })).toHaveCount(0);
  const chat = await page.getByRole('region', { name: 'Chat with Madison' }).boundingBox();
  const width = page.viewportSize()!.width;
  // The chat reaches the right edge of the window (a scroll bar may take a few pixels).
  expect(Math.round(chat!.x + chat!.width)).toBeGreaterThanOrEqual(width - 20);
  await shot(page, 'chat-no-staged-panel');
});
