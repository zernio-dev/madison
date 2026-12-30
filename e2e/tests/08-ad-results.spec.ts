import { expect, test, type Page } from '@playwright/test';

import { adWriter } from '../lib/ad-results';
import { usual } from '../lib/fake';
import { longChat, openLongChat } from '../lib/long-chat';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, signedIn } from '../lib/ui';

/** What a person sees after the confirm of ads that take their time. Every answer about ads is made up. */

const [FIRST, SECOND, THIRD] = ['Receipts launch', 'Receipts launch again', 'Receipts for teams'];
const REASON = 'Another ad was still being created in this ad account. Nothing was created. Ask Madison to make it again.';
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 360, height: 780 };

let page: Page;
let session = '';

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext({ viewport: WIDE })).newPage();
  await signedIn(page);
  session = await longChat(page);
});
test.beforeEach(async () => {
  await page.unrouteAll({ behavior: 'wait' });
  await page.setViewportSize(WIDE);
});
test.afterAll(async () => {
  await page.context().close();
});

const notices = () => page.locator('[data-sonner-toast]');
/** The panel beside the chat, or the drawer on a phone. */
const panel = () =>
  page.getByRole('complementary', { name: 'Changes', exact: true }).or(page.getByRole('dialog', { name: 'Changes', exact: true }));
const signs = () => panel().getByRole('status').filter({ visible: true });
const confirmed = () => panel().getByRole('list', { name: 'Confirmed ad changes' }).filter({ visible: true });

async function confirmAll(count: number): Promise<void> {
  const name = `Confirm ${count === 1 ? '1 change' : `${count} changes`}`;
  await panel().getByRole('button', { name }).click();
  await page
    .getByRole('dialog', { name: `${name}?` })
    .getByRole('button', { name })
    .click();
}
/** How many lines the text of the notice has. */
const linesOf = () =>
  notices()
    .locator('[data-title]')
    .evaluate((title) => Math.round(title.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(title).lineHeight)));

test('one ad: in progress with no notice, then done with one line', async () => {
  const writer = await adWriter(page, session, [FIRST]);
  await openLongChat(page, session);
  await confirmAll(1);
  await expect(confirmed()).toContainText('In progress');
  await expect(confirmed()).toContainText(FIRST);
  // Longer than two looks at the list.
  // A notice stays for some seconds only.
  for (let second = 0; second < 12; second += 1) {
    await page.waitForTimeout(1_000);
    expect(await notices().count(), 'a notice while the ad is written').toBe(0);
  }
  await expect(panel()).not.toContainText(/problem|Error ID/i);

  writer.end(FIRST, 'pushed');
  await expect(notices()).toHaveText('1 change confirmed on the ad network.', { timeout: 15_000 });
  expect(await linesOf()).toBe(1);
  await expect(panel().getByRole('list', { name: 'Pushed ad changes' })).toContainText(FIRST);
});

test('two ads of one ad account go with one click, and each one ends on its own; the one that failed has its reason, and goes by Dismiss', async () => {
  const writer = await adWriter(page, session, [FIRST, SECOND]);
  await openLongChat(page, session);
  await confirmAll(2);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(2);
  await expect(panel().getByRole('button', { name: 'Stop' })).toHaveCount(0);
  await expect(notices()).toHaveCount(0);
  expect(writer.asked()).toBe(1);
  expect(writer.taken()).toEqual([FIRST, SECOND]);

  writer.end(FIRST, 'failed', REASON);
  await expect(confirmed()).toContainText(REASON, { timeout: 15_000 });
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(1);
  await expect(notices()).toHaveCount(0);
  await expect(panel().getByRole('tab', { name: 'Ads' })).toHaveAttribute('title', 'An ad change failed');

  writer.end(SECOND, 'pushed');
  await expect(notices()).toHaveText('1 of 2 changes failed.', { timeout: 15_000 });
  expect(await linesOf()).toBe(1);
  expect(writer.asked()).toBe(1);
  await panel()
    .getByRole('button', { name: `Dismiss ${FIRST}` })
    .click();
  await expect(page.getByText(REASON)).toHaveCount(0);
});

test('the page is closed while the ads are written: they go on, and the page shows how each one stands when it is open again', async () => {
  const writer = await adWriter(page, session, [FIRST, SECOND]);
  await openLongChat(page, session);
  await confirmAll(2);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(2);

  await page.goto('about:blank');
  writer.end(FIRST, 'failed', REASON);
  await openLongChat(page, session);
  await expect(confirmed()).toContainText(REASON);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(1);
  await expect(signs().filter({ hasText: 'Staged' })).toHaveCount(0);
  writer.end(SECOND, 'pushed');
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(0, { timeout: 15_000 });
  expect(writer.asked()).toBe(1);
});

test('more ads than go at once: the others wait in Madison, also after a reload, and Stop leaves them staged and selected', async () => {
  const writer = await adWriter(page, session, [FIRST, SECOND, THIRD], { atOnce: 1 });
  await openLongChat(page, session);
  await confirmAll(3);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(1);
  await expect(signs().filter({ hasText: 'Waiting' })).toHaveCount(2);
  await openLongChat(page, session);
  await expect(signs().filter({ hasText: 'Waiting' })).toHaveCount(2);
  await expect(panel().getByRole('button', { name: 'Waiting to send 2 changes…' })).toBeVisible();

  await panel().getByRole('button', { name: 'Stop' }).click();
  await expect(signs().filter({ hasText: 'Staged' })).toHaveCount(2);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(1);
  await expect(panel().getByText('2 of 2 changes selected')).toBeVisible();
  await expect(panel().getByRole('button', { name: 'Stop' })).toHaveCount(0);
  expect(writer.asked()).toBe(1);
});

test('on a phone the notice has two lines at most, and the rows fit', async () => {
  await page.setViewportSize(PHONE);
  const writer = await adWriter(page, session, [FIRST, SECOND]);
  await openLongChat(page, session);
  await page.getByRole('region', { name: 'Waiting for approval' }).getByRole('button', { name: 'Review' }).click();
  await confirmAll(2);
  await expect(signs().filter({ hasText: 'In progress' })).toHaveCount(2);
  writer.end(FIRST, 'failed', REASON);
  await expect(confirmed()).toContainText(REASON, { timeout: 15_000 });
  writer.end(SECOND, 'failed', REASON);
  await expect(notices()).toHaveText('2 of 2 changes failed.', { timeout: 15_000 });
  expect(await linesOf()).toBeLessThanOrEqual(2);
  await expectNoSideScroll(page);
});
