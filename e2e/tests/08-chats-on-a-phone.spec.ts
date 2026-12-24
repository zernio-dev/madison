import { expect, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { CHAT_TITLE, seedChat, seedChatEvents, seedSetupDone } from '../lib/seed';
import { freshMadison, sql } from '../lib/stack';
import { shot, signedIn } from '../lib/ui';

/** A person on a phone finds, opens, renames and deletes an older chat, and goes back, with made-up chats. */

const LONG = 'Compare the cost of a booked repair in Springfield, Riverside and Lakeview for the last three months, week by week';
const PLAN = 'Plan the spring sale';

let page: Page;
let open = '';

const newSession = (title: string) =>
  page.evaluate(async (title) => {
    const response = await fetch('/api/chat/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) throw new Error(`creating the chat failed: ${response.status}`);
    return ((await response.json()) as { session: { id: string } }).session.id;
  }, title);

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await signedIn(page);
  seedSetupDone();
  for (const title of [PLAN, 'Which keywords cost the most?', LONG]) await newSession(title);
  open = await newSession(CHAT_TITLE);
  seedChat(open);
});
test.afterAll(async () => {
  await page.context().close();
});
test.beforeEach(async () => {
  await page.goto(`/chat?conversation=${open}`);
  await expect(answer()).toBeVisible({ timeout: 60_000 });
});

const opener = () => page.getByRole('button', { name: /^Conversations/ });
const drawer = () => page.getByRole('dialog', { name: 'Conversations' });
const row = (title: string) => drawer().getByRole('button', { name: title, exact: true });
const answer = () => page.getByText(/Cost per conversion/).first();
async function openDrawer() {
  // A tap before the page's own code runs is lost: tap again until the drawer is there.
  await expect(async () => {
    if (!(await drawer().isVisible())) await opener().click({ timeout: 2_000 });
    await expect(drawer()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}
async function choose(title: string, item: string) {
  await drawer()
    .getByRole('button', { name: `More for ${title}` })
    .click();
  await page.getByRole('menuitem', { name: item }).click();
}
/**
 * Does what closes a step over the list, and waits until the page has taken the place of that step out of the browser's history
 * (use-back-closes.ts). It goes back a moment after the step is gone, and a reload in that moment is stopped.
 */
async function closeStep(act: () => Promise<void>) {
  await page.evaluate(() => {
    Object.assign(window, { wentBack: false });
    window.addEventListener('popstate', () => Object.assign(window, { wentBack: true }), { once: true });
  });
  await act();
  await page.waitForFunction(() => Reflect.get(window, 'wentBack') === true, null, { timeout: 15_000 });
}
/** The contrast of the marked text in a field, from the two colours that the browser paints. */
const markedContrast = (field: ReturnType<Page['getByRole']>) =>
  field.evaluate((element) => {
    const light = (color: string) => {
      const [red = 0, green = 0, blue = 0] = (/^rgb\(([^)]+)\)$/.exec(color)?.[1] ?? '').split(',').map((part) => {
        const value = Number(part) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const { color, backgroundColor } = getComputedStyle(element, '::selection');
    if (![color, backgroundColor].every((one) => /^rgb\(/.test(one)))
      throw new Error(`not two solid colours: ${color}, ${backgroundColor}`);
    const [low = 0, high = 0] = [light(color), light(backgroundColor)].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
  });
async function expectReadableMark(at: Page) {
  const field = at.getByRole('textbox', { name: 'Conversation name' });
  await expect(field).toBeFocused();
  for (const colorScheme of ['light', 'dark'] as const) {
    await at.emulateMedia({ colorScheme });
    await expect.poll(() => markedContrast(field)).toBeGreaterThanOrEqual(4.5);
  }
  await at.emulateMedia({ colorScheme: 'light' });
}

test('finds and opens an older chat; the list closes and gives the focus back', async () => {
  await expect(opener()).toHaveAttribute('aria-expanded', 'false');
  await shot(page, 'closed', { only: 'mobile' });
  await openDrawer();
  // The focus is in the list, and a screen reader hears which chat is open.
  expect(await drawer().evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expect(row(CHAT_TITLE)).toHaveAttribute('aria-current', 'true');
  await expect(row(LONG)).toBeVisible();
  await shot(page, 'open', { only: 'mobile' });
  await row(PLAN).click();
  await expect(drawer()).toHaveCount(0);
  await expect(opener()).toBeFocused();
  await expect(answer()).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(open));
  await openDrawer();
  await expect(row(PLAN)).toHaveAttribute('aria-current', 'true');
});

test('the back button closes the list, stays on the page, and leaves it only at the next press', async () => {
  await page.goto('/rules');
  await page.goto(`/chat?conversation=${open}`);
  await expect(answer()).toBeVisible({ timeout: 60_000 });
  await openDrawer();
  await page.goBack();
  await expect(drawer()).toHaveCount(0);
  await expect(answer()).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/chat\\?conversation=${open}$`));
  await expect(opener()).toBeFocused();
  // Two presses in a row: the first leaves the field of a name, the second closes the list.
  await openDrawer();
  await choose(PLAN, 'Rename');
  await expect(drawer().getByRole('textbox')).toBeFocused();
  await page.goBack();
  await expect(drawer().getByRole('textbox')).toHaveCount(0);
  await page.goBack();
  await expect(drawer()).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/chat\\?conversation=${open}$`));
  // Also after a choice: the closed list has left no place in the history, and the address is the one of the new chat.
  await openDrawer();
  await row(PLAN).click();
  await expect(drawer()).toHaveCount(0);
  await expect(page).toHaveURL(/\/chat\?conversation=[0-9a-f]{24}$/);
  await expect(page).not.toHaveURL(new RegExp(open));
  await page.goBack();
  await expect(page).toHaveURL(/\/rules/);
});

test('renames a chat, and the marked name is readable', async ({ browser }) => {
  await openDrawer();
  await choose(PLAN, 'Rename');
  await expectReadableMark(page);
  await shot(page, 'rename', { only: 'mobile' });
  // Back leaves the field and not the list.
  await page.goBack();
  await expect(drawer().getByRole('textbox')).toHaveCount(0);
  await expect(drawer()).toBeVisible();
  await choose(PLAN, 'Rename');
  await page.keyboard.type('Plan the summer sale');
  await closeStep(() => page.keyboard.press('Enter'));
  await expect(row('Plan the summer sale')).toBeVisible();
  await page.reload();
  await openDrawer();
  await expect(row('Plan the summer sale')).toBeVisible({ timeout: 60_000 });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    storageState: await page.context().storageState(),
  });
  const computer = await context.newPage();
  await computer.goto(`/chat?conversation=${open}`);
  const list = computer.getByRole('complementary', { name: 'Conversations' });
  const more = list.getByRole('button', { name: 'More for Plan the summer sale' });
  await expect(async () => {
    await list.getByRole('button', { name: 'Plan the summer sale', exact: true }).hover({ timeout: 2_000 });
    await more.click({ timeout: 2_000 });
    await computer.getByRole('menuitem', { name: 'Rename' }).click({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expectReadableMark(computer);
  await shot(computer, 'rename', { only: 'desktop' });
  await context.close();
});

test('asks before a delete, and deletes the chat', async () => {
  const title = 'A chat to delete';
  await newSession(title);
  await page.reload();
  await openDrawer();
  const question = page.getByRole('dialog', { name: /Delete conversation/ });
  await choose(title, 'Delete');
  await expect(question).toBeVisible();
  // Back is no yes.
  await page.goBack();
  await expect(question).toHaveCount(0);
  await expect(row(title)).toBeVisible();
  await choose(title, 'Delete');
  await closeStep(() => question.getByRole('button', { name: 'Delete' }).click());
  await expect(row(title)).toHaveCount(0);
  await expect(drawer()).toBeVisible();
  await page.reload();
  await openDrawer();
  await expect(row(CHAT_TITLE)).toBeVisible({ timeout: 60_000 });
  await expect(row(title)).toHaveCount(0);
});

test('a chat that works goes on when the person opens another one', async () => {
  const title = 'Search terms of last week';
  const works = await newSession(title);
  seedChatEvents(works, [
    ['user.message', { messageId: 'f'.repeat(24), text: 'Look at the search terms' }],
    ['session.status', { status: 'running' }],
  ]);
  sql(`update madison_chat_sessions set status = 'running' where id = '${works}'`);
  const stops: string[] = [];
  page.on('request', (request) => {
    if (/\/(interrupt|stop)\b/.test(request.url()) || (request.method() === 'DELETE' && request.url().includes(works)))
      stops.push(request.url());
  });
  await page.goto(`/chat?conversation=${works}`);
  await expect(page.getByText('Look at the search terms').first()).toBeVisible({ timeout: 60_000 });
  await openDrawer();
  await row(CHAT_TITLE).click();
  await expect(answer()).toBeVisible();
  // The button says it, with the list closed.
  await expect(opener()).toHaveAccessibleName(/Working/);
  expect(stops).toEqual([]);
  expect(sql(`select status from madison_chat_sessions where id = '${works}'`)).toContain('running');
});
