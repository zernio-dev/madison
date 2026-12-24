import { expect, type Page, test } from '@playwright/test';

import { fakeTurnstile, type Person } from '../lib/google';
import { ANSWERS, KEYS } from '../lib/provider-keys';
import { shot } from '../lib/ui';
import { startChat } from './chat';
import { invite, newOwner, openApp } from './people';

// The Google key has used all its calls of the day to a model: the owner changes the model on the card of the chat, and the message goes out
// again by itself. The real Gemini CLI runs in the sandbox, and a fake Google answers it. The people are made up.
test.describe.configure({ mode: 'serial' });

const NORA: Person = { sub: 'g-nora', email: 'nora@example.org', email_verified: true, name: 'Nora Example' };
/** A member of Nora's workspace. No other spec has this person: one with a workspace of their own cannot join. */
const GWEN: Person = { sub: 'g-gwen', email: 'gwen@example.org', email_verified: true, name: 'Gwen Example' };
const QUESTION = 'How are my ads doing this week?';
const LINE = 'All chats now use Gemini 3.5 Flash-Lite. Change it in Settings.';
let chat = '';

const thread = (page: Page) => page.getByRole('log', { name: 'Messages' });
const card = (page: Page) => thread(page).getByRole('alert');
const change = (page: Page) => card(page).getByRole('button', { name: 'Switch to Gemini 3.5 Flash-Lite' });
const put = (page: Page, path: string, body: object) =>
  page.evaluate(
    async ([path, body]) => {
      const response = await fetch(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
      if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
      return (await response.json()) as { model: { provider: string; model: string | null } };
    },
    [path, JSON.stringify(body)] as const,
  );
/** The messages that this page sends from now on. */
function sentBy(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && /^\/api\/chat\/sessions\/[^/]+\/messages$/.test(pathname)) sent.push(pathname);
  });
  return sent;
}
/** The workspace runs on Gemini's first model, with a key whose calls are used up as its name says (.github/fake-model). */
async function useKey(page: Page, usedUp: 'UsedUpFirst' | 'UsedUpAll') {
  await put(page, '/api/settings/keys/gemini', { key: KEYS.gemini.replace('Onboarding', usedUp) });
  await put(page, '/api/settings/model', { provider: 'gemini', model: null });
}

test.beforeEach(({ context }) => fakeTurnstile(context));

test('a member reads who can change the model, and has no button', async ({ page, browser }) => {
  await newOwner(page, NORA);
  await useKey(page, 'UsedUpFirst');
  const link = await invite(page, GWEN);
  await startChat(page, QUESTION);
  await expect(change(page)).toBeVisible({ timeout: 150_000 });
  chat = page.url();
  await shot(page, 'card');

  const context = await browser.newContext();
  try {
    await fakeTurnstile(context);
    const member = await context.newPage();
    await openApp(member, GWEN, link);
    await startChat(member, QUESTION);
    await expect(card(member)).toContainText('the owner can choose another model in Settings', { timeout: 150_000 });
    await expect(card(member).getByRole('button', { name: /^Switch to/ })).toHaveCount(0);
    await shot(member, 'member');
  } finally {
    await context.close();
  }
});

test('after a tool the press changes the model, and the message does not go out again', async ({ page }) => {
  await openApp(page, NORA);
  await startChat(page, `${QUESTION} read-first`);
  // The tool ran and is in the chat, and the button comes after it.
  await expect(thread(page).getByRole('button', { name: /^Read .*notes\.md/ })).toBeVisible({ timeout: 150_000 });
  await expect(change(page)).toBeVisible({ timeout: 60_000 });
  const sent = sentBy(page);
  await change(page).click();
  await expect(thread(page).getByText(LINE)).toBeVisible({ timeout: 60_000 });
  await expect(change(page)).toHaveCount(0);
  await page.waitForTimeout(3_000);
  expect(sent).toEqual([]);
  await shot(page, 'changed-after-a-tool');
  // For the next test.
  await useKey(page, 'UsedUpFirst');
});

test('the owner changes the model, and the message goes out again by itself, once', async ({ page }) => {
  await openApp(page, NORA);
  await page.goto(chat);
  await expect(change(page)).toBeVisible({ timeout: 60_000 });
  const sent = sentBy(page);
  await change(page).dblclick();
  await expect(thread(page).getByText(LINE)).toBeVisible({ timeout: 60_000 });
  await expect(thread(page).getByText(ANSWERS.gemini).first()).toBeVisible({ timeout: 150_000 });
  await shot(page, 'changed');
  expect((await (await page.request.get('/api/settings/keys')).json()).model).toEqual({
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
  });
  // The page has the message once: the failed one went away before it was sent again.
  await page.reload();
  await expect(thread(page).getByText(ANSWERS.gemini).first()).toBeVisible({ timeout: 60_000 });
  await expect(thread(page).getByText(QUESTION, { exact: true })).toHaveCount(1);
  await page.waitForTimeout(3_000);
  expect(sent).toHaveLength(1);
});

test('when both models are used up, the second failure offers no way back', async ({ page }) => {
  await openApp(page, NORA);
  await useKey(page, 'UsedUpAll');
  await startChat(page, QUESTION);
  // The other model answered in the test before, so the page can still offer it once.
  await change(page).click({ timeout: 150_000 });
  await expect(thread(page).getByText(LINE)).toBeVisible({ timeout: 60_000 });
  await expect(card(page).getByRole('link', { name: 'Change model' })).toBeVisible({ timeout: 150_000 });
  await expect(thread(page).getByRole('button', { name: /^Switch to/ })).toHaveCount(0);
  await shot(page, 'both-used-up');
});
