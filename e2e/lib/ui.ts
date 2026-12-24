import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { basename } from 'node:path';

import { expect, type Locator, type Page, test } from '@playwright/test';

import { inTheApp, openAccountMenu } from './account-menu';
import { KEY, PERSON_IMAGE } from './fake';

const SCREENS = resolve(import.meta.dirname, '../screens');

/** The four looks of every screen: the two sizes, light and dark. */
const LOOKS = [
  { tag: 'desktop-light', width: 1440, height: 900, scheme: 'light' },
  { tag: 'desktop-dark', width: 1440, height: 900, scheme: 'dark' },
  { tag: 'mobile-light', width: 390, height: 844, scheme: 'light' },
  { tag: 'mobile-dark', width: 390, height: 844, scheme: 'dark' },
] as const;

/** The number of the next screenshot of each spec file. */
const shots = new Map<string, number>();

/**
 * Saves the page as it is in each of the four looks (`screens/<spec>-<number>-<name>--<look>.png`, the whole page), and puts the
 * page back as it was. `whole`: the app scrolls inside its frame, so the window gets as tall as the page. The artifact `screens` of the workflow holds them.
 */
export async function shot(
  page: Page,
  name: string,
  { only, show, whole = false }: { only?: 'desktop' | 'mobile'; show?: Locator; whole?: boolean } = {},
): Promise<void> {
  await expectNoPlaceholderEmail(page);
  mkdirSync(SCREENS, { recursive: true });
  const before = page.viewportSize() ?? { width: 1440, height: 900 };
  const spec = basename(test.info().file).replace(/\.spec\.ts$/, '');
  const count = (shots.get(spec) ?? 0) + 1;
  shots.set(spec, count);
  const number = `${spec}-${String(count).padStart(2, '0')}`;
  // The ring of Monitoring starts to move after 0.4 seconds, and is whole 0.7 seconds later.
  if (await page.getByTestId('ring-middle').count()) await page.waitForTimeout(1_300);
  // `only` keeps the looks of one size, for a screen whose state depends on the size (a panel beside the chat, or in a drawer).
  for (const { tag, width, height, scheme } of LOOKS.filter((look) => !only || look.tag.startsWith(only))) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    // The layout and the theme settle.
    await page.waitForTimeout(400);
    if (whole) {
      const hidden = await page.locator('#app-content').evaluate((content) => content.scrollHeight - content.clientHeight);
      await page.setViewportSize({ width, height: height + hidden });
      await page.waitForTimeout(200);
    }
    // The app scrolls inside the page: `show` is the part that the picture is about.
    await show?.evaluate((part) => part.scrollIntoView({ block: 'end' }));
    await page.screenshot({ path: resolve(SCREENS, `${number}-${name}--${tag}.png`), fullPage: true });
  }
  await page.setViewportSize(before);
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The login page with the field for a key: a small second choice below "Log in with Zernio". */
export async function openKeyForm(page: Page): Promise<void> {
  await page.goto('/');
  const option = page.getByRole('button', { name: 'Use an API key' });
  // With a key in the settings the field is there at once.
  await expect(option.or(page.getByLabel('Zernio API key'))).toBeVisible();
  if (await option.isVisible()) await option.click();
}

/** Types the key into the login page and presses the button. */
export async function signInWith(page: Page, key = KEY): Promise<void> {
  await openKeyForm(page);
  await page.getByLabel('Zernio API key').fill(key);
  await page.getByRole('button', { name: 'Open Madison' }).click();
}

/** Logged in as the owner, on the page of the app. */
export async function signedIn(page: Page, key = KEY): Promise<void> {
  await signInWith(page, key);
  await inTheApp(page);
}

/**
 * The internal email of the one owner is an id, not a name: no screen shows it, in its text or in a title, a label or a field.
 * `shot` runs this for every screen the suite saves, so it walks every screen that the suite visits.
 */
export async function expectNoPlaceholderEmail(page: Page): Promise<void> {
  const shown = await page.evaluate(() =>
    [
      document.body.innerText,
      ...[...document.querySelectorAll<HTMLElement>('[title],[aria-label],[alt],[placeholder],input,textarea')].flatMap((element) => [
        element.getAttribute('title'),
        element.getAttribute('aria-label'),
        element.getAttribute('alt'),
        element.getAttribute('placeholder'),
        (element as HTMLInputElement).value,
      ]),
    ].join('\n'),
  );
  expect(shown.toLowerCase(), `${page.url()} shows the internal email of the owner`).not.toContain('madison.local');
  expect(shown.toLowerCase(), `${page.url()} shows the internal id of the owner`).not.toContain('local-owner');
}

/** The profile picture that Zernio gives is in the sidebar, and it is loaded (the initials show only when there is none). */
export async function expectProfilePicture(page: Page): Promise<void> {
  const picture = page.locator(`img[src="${PERSON_IMAGE}"]`).first();
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
}

/** The text of the page, for a check that a secret is nowhere in it. */
export const textOf = (page: Page) => page.locator('body').innerText();

export async function expectNoSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(1);
}

/** Opens the account menu at the foot of the sidebar, and presses Log out. */
export async function signOut(page: Page): Promise<void> {
  const { menu } = await openAccountMenu(page);
  await menu.getByRole('menuitem', { name: 'Log out' }).click();
}
