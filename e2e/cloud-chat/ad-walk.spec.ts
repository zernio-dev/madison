import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { type BrowserContext, expect, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { fakeTurnstile, type Person } from '../lib/google';
import { answerMedia, MEDIA_HOST } from '../lib/media-host';
import { expectNoSideScroll } from '../lib/ui';
import { callTool, TURN_FAILED } from './chat';
import { newOwner } from './people';

/**
 * A person confirms two video ads together, and leaves: through the real app, the workspace object and the agent, with a made-up Zernio whose
 * writes run until the test ends them. As Zernio, it takes both with one call, and writes them one after the other.
 * Each step has a picture: `screens/ad-walk-<size>-<number>-<what>.png`.
 */

const SCREENS = resolve(import.meta.dirname, '../screens');
const [FIRST, SECOND] = ['Spring video one', 'Spring video two'];
const REASON = 'Another ad was still being created in this ad account. Nothing was created. Ask Madison to make it again.';
const LATER = { timeout: 45_000 };

const video = (name: string, file: string) =>
  callTool('mcp__zernio__call_operation', {
    operation_id: 'createAdAccountAd',
    arguments: {
      stage: 'true',
      body: { name, headline: 'Receipts, sorted', body: 'You lose one receipt in ten.', videoUrl: `${MEDIA_HOST}/${file}.webm` },
    },
  });
const MESSAGE = `Stage these two videos as new ads: ${MEDIA_HOST}/one.webm and ${MEDIA_HOST}/two.webm\n\n${video(FIRST, 'one')} ${video(SECOND, 'two')}`;

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Madison' });
const panelOf = (page: Page) =>
  page.getByRole('complementary', { name: 'Changes', exact: true }).or(page.getByRole('dialog', { name: 'Changes', exact: true }));
const openRows = (page: Page) => panelOf(page).getByRole('list', { name: 'Confirmed ad changes' }).filter({ visible: true });
const signs = (page: Page, text: string) => panelOf(page).getByRole('status').filter({ visible: true, hasText: text });
const notice = (page: Page) => page.locator('[data-sonner-toast]');
const statuses = async () => (await fake.adChanges()).map(({ status }) => status);

async function sendAndWait(page: Page, message: string, answer: RegExp): Promise<void> {
  await expect(box(page)).toBeVisible({ timeout: 60_000 });
  await box(page).fill(message);
  await page.getByRole('button', { name: 'Send' }).click();
  const chat = page.locator('#app-content');
  await expect(chat.getByText(answer).or(chat.getByText(TURN_FAILED)).first()).toBeVisible({ timeout: 150_000 });
  await expect(chat.getByText(answer).first()).toBeVisible();
}

async function walk(context: BrowserContext, person: Person, size: string, isPhone: boolean): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  let count = 0;
  const picture = async (page: Page, what: string) => {
    count += 1;
    await page.waitForTimeout(700);
    await page.screenshot({ path: resolve(SCREENS, `ad-walk-${size}-${String(count).padStart(2, '0')}-${what}.png`) });
  };
  /** The changes stand beside the chat, and on a phone behind the line over the message. */
  const showChanges = async (page: Page) => {
    if (isPhone) await page.getByRole('button', { name: /^(?:Review|View)$/ }).click({ timeout: 60_000 });
    else await page.getByRole('tablist', { name: 'Kinds of changes' }).getByRole('tab', { name: /^Ads/ }).click({ timeout: 60_000 });
  };
  const confirmAll = async (page: Page, name: string) => {
    await panelOf(page).getByRole('button', { name }).click(LATER);
    const dialog = page.getByRole('dialog', { name: `${name}?` });
    await picture(page, 'asks-before-it-sends');
    await dialog.getByRole('button', { name }).click();
  };

  let page = await context.newPage();
  await fakeTurnstile(page);
  await newOwner(page, person);
  await answerMedia(page);

  // Two videos, staged by the agent.
  await page.goto('/chat');
  await sendAndWait(page, MESSAGE, /The tools said: /);
  await page.waitForURL(/conversation=/);
  const chat = page.url();
  await showChanges(page);
  await expect(panelOf(page).getByText('2 of 2 changes selected')).toBeVisible(LATER);
  expect(await statuses()).toEqual(['staged', 'staged']);
  await picture(page, 'two-videos-wait-for-approval');

  // Confirmed together: Zernio has both, with one call.
  await confirmAll(page, 'Confirm 2 changes');
  await expect(signs(page, 'In progress')).toHaveCount(2, LATER);
  await expect(panelOf(page).getByRole('button', { name: 'Stop' })).toHaveCount(0);
  await expect(openRows(page)).toContainText(FIRST);
  await expect(openRows(page)).toContainText(SECOND);
  await picture(page, 'both-in-progress');
  // A notice stays for some seconds only.
  for (let second = 0; second < 12; second += 1) {
    await page.waitForTimeout(1_000);
    expect(await notice(page).count(), 'a notice while the ads are written').toBe(0);
  }
  expect(await statuses()).toEqual(['confirmed', 'confirmed']);

  // The person closes the page, the first one is done meanwhile, and the person comes back while the second one is still written.
  await page.close();
  await fake.endAdJob();
  page = await context.newPage();
  await page.goto('/settings');
  await answerMedia(page);
  await page.goto(chat);
  await showChanges(page);
  await expect(signs(page, 'In progress')).toHaveCount(1, LATER);
  await expect(openRows(page)).toContainText(SECOND);
  await expect(signs(page, 'Staged')).toHaveCount(0);
  await picture(page, 'back-while-the-second-is-written');
  await panelOf(page).getByRole('button', { name: 'Pushed', exact: true }).click();
  await expect(panelOf(page).getByRole('list', { name: 'Pushed ad changes' }).getByRole('listitem')).toHaveCount(1);
  await expect(panelOf(page).getByRole('list', { name: 'Pushed ad changes' })).toContainText(FIRST);
  await picture(page, 'the-first-is-done');
  await panelOf(page).getByRole('button', { name: 'Pending', exact: true }).click();

  // The second one fails, and says why. Nobody sends it again.
  await fake.endAdJob({ fails: true });
  await expect(openRows(page)).toContainText(REASON, LATER);
  await expect(openRows(page)).toContainText(SECOND);
  await expect(openRows(page)).not.toContainText(/Meta|act_/);
  await picture(page, 'the-second-failed-with-its-reason');
  await page.waitForTimeout(12_000);
  const confirms = (await fake.log()).filter((line) => /POST \/v2\/ads\/changes\//.test(line));
  expect(confirms, 'one call for both').toEqual(['202 POST /v2/ads/changes/confirmations']);

  // Who looks at another chat sees the mark.
  await page.goto('/chat');
  if (isPhone)
    await expect(async () => {
      const drawer = page.getByRole('dialog', { name: 'Conversations' });
      if (!(await drawer.isVisible())) await page.getByRole('button', { name: /^Conversations/ }).click({ timeout: 2_000 });
      await expect(drawer).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
  await expect(page.getByTitle('An ad change failed').filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  await picture(page, 'the-mark-in-the-list-of-chats');

  await page.goto(chat);
  await showChanges(page);
  await openRows(page)
    .getByRole('button', { name: `Dismiss ${SECOND}` })
    .click(LATER);
  await expect(page.getByText(REASON)).toHaveCount(0);
  await picture(page, 'dismissed');
  if (isPhone) await page.keyboard.press('Escape');

  await sendAndWait(page, 'What happened with my two ads?', new RegExp(`"${SECOND}" .*failed\\. ${REASON.replaceAll('.', '\\.')}`));
  await expect(
    page
      .locator('#app-content')
      .getByText(new RegExp(`"${FIRST}" .*done\\.`))
      .first(),
  ).toBeVisible();
  await picture(page, 'the-agent-knows-what-happened');
  if (isPhone) await expectNoSideScroll(page);
  await page.close();
}

test.describe.configure({ timeout: 12 * 60_000 });
test.beforeEach(async () => {
  await fake.reset();
  await fake.scenario(usual());
});

test('on a computer: two videos confirmed together, a closed page, one done, one failed', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await walk(context, { sub: 'g-vera', email: 'vera@example.org', email_verified: true, name: 'Vera Example' }, '1280', false);
  await context.close();
});

test('on a phone: the same', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 }, hasTouch: true });
  await walk(context, { sub: 'g-noor', email: 'noor@example.org', email_verified: true, name: 'Noor Example' }, '360', true);
  await context.close();
});
