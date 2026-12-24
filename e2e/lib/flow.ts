import { expect, type Locator, type Page } from '@playwright/test';

export type Platform = 'Google Ads' | 'Meta Ads';

/** The connection card with this number: 1 Zernio (its key, in the cloud; in Settings, and on the set-up page until it works), 2 the ad accounts (only on the set-up page). */
const CARDS: Record<number, RegExp> = { 1: /^Zernio( key)?$/, 2: /^Choose your ad accounts$/ };
export const step = (page: Page, number: number) => page.getByRole('group', { name: CARDS[number] });

/** The step of the set-up story that the page shows, whose name is "Step <n> of <m>: <title>": four steps. A person with no ad account has no starter alerts, and one with no model has no brain. */
export const storyStep = (page: Page, number?: number) =>
  page.getByRole('region', { name: new RegExp(`^Step ${number ?? '\\d'} of \\d: `) });

/** The way on from a step: on the starter alerts it says so when none of them is accepted. */
export const CONTINUE = /^Continue( without these alerts)?$/;

/**
 * Walks the rest of the set-up story with the fewest clicks: Continue on a required step, Skip on an optional one. The first step needs
 * an ad account first. Gives the button of the last step, "Open Madison".
 */
export async function toLastStep(page: Page): Promise<Locator> {
  // The steps, and room for one that a slow look of the page showed again.
  for (let pass = 0; pass < 12; pass++) {
    const shown = storyStep(page);
    await expect(shown).toBeVisible({ timeout: 60_000 });
    const name = (await shown.getAttribute('aria-label')) ?? '';
    const at = Number(/^Step (\d) of/.exec(name)?.[1]);
    // Only the buttons of this step. It can be on its way out, after a press of a moment ago: then the next one has other buttons.
    const step = storyStep(page, at);
    const done = step.getByRole('button', { name: 'Open Madison' });
    const skip = step.getByRole('button', { name: 'Skip', exact: true });
    const on = step.getByRole('button', { name: CONTINUE });
    const gone = async () => (await step.count()) === 0;
    await expect
      .poll(
        async () =>
          (await gone()) ||
          (await done.isVisible()) ||
          (await skip
            .or(on)
            .first()
            .isEnabled({ timeout: 1_000 })
            .catch(() => false)),
        {
          timeout: 120_000,
        },
      )
      .toBe(true);
    if (await gone()) continue;
    if (await done.isVisible()) return done;
    await ((await skip.isVisible()) ? skip : on).click();
    await expect(step).toHaveCount(0, { timeout: 60_000 });
  }
  throw new Error('The set-up story did not end');
}

/** Walks the rest of the story, and opens the app. */
export async function finishSetup(page: Page): Promise<void> {
  const done = await toLastStep(page);
  await expect(done).toBeEnabled({ timeout: 120_000 });
  await done.click();
  await expect(page.getByRole('heading', { name: 'Set up Madison' })).toHaveCount(0, { timeout: 30_000 });
}

/** The side panel that takes the model, wherever a person first needs one. Over another panel it is a step of that one, with its title. */
export const modelPanel = (page: Page) => page.getByRole('dialog').filter({ hasText: 'Choose your model' });

/** The model's API key in a hosted Madison, in the open panel of the model: Anthropic's, the model that is chosen first. */
export async function typeModelKey(page: Page, key: string): Promise<void> {
  const panel = modelPanel(page);
  await panel.getByLabel('Anthropic API key').fill(key);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toHaveCount(0, { timeout: 60_000 });
}

/** The bar over Monitoring of a Madison with no model: its button opens the panel. */
export const modelBar = (page: Page) => page.getByText('Madison’s reviews need a model.');
export async function saveModelKey(page: Page, key: string): Promise<void> {
  await expect(modelBar(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Choose a model' }).click();
  await typeModelKey(page, key);
  await expect(modelBar(page)).toHaveCount(0, { timeout: 60_000 });
}

/** The page with the connected ad accounts, a tab of the main navigation. */
export const ACCOUNTS_PAGE = '/ad-accounts';

/** The row of one ad platform: in the card "Choose your ad accounts" of the set-up, and on the Ad accounts page. */
export const adsRow = (page: Page, platform: Platform) => page.getByRole('group', { name: platform, exact: true });

/** The dialog with the ad accounts of one platform. */
export const picker = (page: Page, platform: Platform = 'Google Ads') => page.getByRole('dialog', { name: `Choose a ${platform} account` });

/** The small menu of a row (its "more" button) with one item pressed. */
export async function pressInMenu(page: Page, platform: Platform, item: string): Promise<void> {
  await adsRow(page, platform)
    .getByRole('button', { name: `More for ${platform}` })
    .click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** What the picker says while its list loads. */
export const LOADING_ACCOUNTS = 'Loading your ad accounts…';

/**
 * Opens the picker: "Choose ad account" for a row with none chosen, "Change ad account" for a row that has one (a button on the Ad
 * accounts page, in the menu of the row in the set-up). The dialog opens at once, with its list loading.
 */
export async function openPicker(page: Page, platform: Platform = 'Google Ads'): Promise<Locator> {
  const row = adsRow(page, platform);
  const button = row.getByRole('button', { name: /^(Choose|Change) ad account$/ });
  // The row has read its state: it has the button, or the menu of a chosen account.
  await expect(button.or(row.getByRole('button', { name: `More for ${platform}` })).first()).toBeVisible({ timeout: 60_000 });
  if (await button.isVisible()) await button.click();
  else await pressInMenu(page, platform, 'Change ad account');
  return openedPicker(page, platform);
}

/** The picker with its list loaded, once it is open: also after a login, which opens it by itself. */
export async function openedPicker(page: Page, platform: Platform = 'Google Ads'): Promise<Locator> {
  const dialog = picker(page, platform);
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  // Loaded: the loading rows are gone.
  await expect(dialog.getByText(LOADING_ACCOUNTS)).toHaveCount(0, { timeout: 60_000 });
  return dialog;
}

/** A toast: the notice in the corner after an action. */
export const toastWith = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text });

/** Opens the picker and picks the ad account with this name. */
export async function chooseAdAccount(page: Page, platform: Platform, name: string | RegExp): Promise<void> {
  await pickAdAccount(page, await openPicker(page, platform), name);
}

/** Picks the ad account with this name in the open picker. */
export async function pickAdAccount(page: Page, dialog: Locator, name: string | RegExp): Promise<void> {
  await dialog.getByRole('option', { name }).first().click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
}

/** The Brain page's map: opens the file with this title in the side sheet, and its text. */
export async function readOnBrainMap(page: Page, title: string): Promise<Locator> {
  await page.getByRole('tab', { name: 'Map' }).click();
  await page.locator('.react-flow__node').getByText(title, { exact: true }).click({ timeout: 60_000 });
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText(title, { exact: true }).first()).toBeVisible();
  await sheet.getByRole('tab', { name: 'Text' }).click();
  return sheet;
}
