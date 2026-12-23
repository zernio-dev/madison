import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Opens the menu of the logged-in person, at the foot of the side bar. The server draws its button, so it shows before the page's
 * own code runs, and a click in that moment is lost: a person clicks again, and so does this. `clicks` says how many it took.
 *
 * Only for this menu. The first text in the chat box has no second try: the page must keep what a person types early.
 */
export async function openAccountMenu(page: Page): Promise<{ menu: Locator; clicks: number }> {
  const menu = page.getByRole('menu');
  const button = page.getByRole('button', { name: /^Account of / });
  let clicks = 0;
  await expect(async () => {
    // A click on an open menu would close it.
    if (!(await menu.isVisible())) {
      await button.click({ timeout: 2_000 });
      clicks += 1;
    }
    await expect(menu).toBeVisible({ timeout: 1_000 });
  }, 'the account menu did not open in 10 s').toPass({ timeout: 10_000 });
  return { menu, clicks };
}

/**
 * Waits for a page of the app, logged in; with `path`, for that one. The address alone does not say it: `/` is Monitoring for a person with a
 * session, and the login page for a visitor.
 */
export async function inTheApp(page: Page, path?: string): Promise<void> {
  await expect(page.locator('#app-content')).toBeVisible({ timeout: 60_000 });
  if (path) await expect(page).toHaveURL((at) => at.pathname === path, { timeout: 60_000 });
}

/**
 * Waits for the frame of the app after the last step of the set-up, on a desktop and on a phone: the menu of pages, and no picture of the
 * set-up. `inTheApp` does not see the difference: both frames have the content. Call it with no `goto` and no reload before it.
 */
export async function inTheAppWithItsMenu(page: Page, path = '/'): Promise<void> {
  await inTheApp(page, path);
  await expect(page.getByTestId('setup-picture')).toHaveCount(0, { timeout: 30_000 });
  const menu = page.locator('[data-sidebar="sidebar"]');
  const expectPages = async () => {
    for (const name of [/^Monitoring/, /^Chat/, /^Rules/, /^Brain/, /^Ad accounts/])
      await expect(menu.getByRole('link', { name })).toBeVisible({ timeout: 5_000 });
  };
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectPages();
  await page.setViewportSize({ width: 390, height: 844 });
  // A click before the page's own code runs is lost.
  await expect(async () => {
    if (!(await menu.isVisible())) await page.getByRole('button', { name: /^Toggle sidebar/ }).click({ timeout: 2_000 });
    await expectPages();
  }, 'the menu of a phone did not open').toPass({ timeout: 30_000 });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.setViewportSize(before);
}

/** Waits for the login page, at `/`. */
export async function onTheLoginPage(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Log in to Madison' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL((at) => at.pathname === '/');
}
