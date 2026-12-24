import { expect, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, modelBar, modelPanel } from '../lib/flow';
import { fakeTurnstile, type Person, signInWithGoogle } from '../lib/google';
import { ANSWERS, KEYS } from '../lib/provider-keys';
import { shot } from '../lib/ui';
import { saveKey } from './chat';
import { invite, openApp, skipSetup, sql, workspaceOf } from './people';

// A hosted Madison with no model: the ads and Monitoring work, and the first chat asks for the key. The message waits in its box until a key
// works, and goes once. The people are made up.
test.describe.configure({ mode: 'serial' });

const LENA: Person = { sub: 'g-lena', email: 'lena@example.org', email_verified: true, name: 'Lena Example' };
/** A member of Lena's workspace. */
const FINN: Person = { sub: 'g-finn', email: 'finn@example.org', email_verified: true, name: 'Finn Example' };
const QUESTION = 'How are my ads doing this week?';
/** A key that the provider refuses: the fake one takes any key without this word. */
const WRONG = KEYS.anthropic.replace('onboarding', 'wrong');
let inviteLink = '';

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Madison' });
/** Over the box after the panel was closed. */
const wayBack = (page: Page) => page.getByRole('region', { name: 'No model' });
const chats = () => sql(`SELECT count(*) FROM madison_chat_sessions WHERE workspace_id = '${workspaceOf(LENA)}'`);

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario(usual());
});
test.beforeEach(({ context }) => fakeTurnstile(context));

test('with no model the app is open: one grey bar over Monitoring, and nothing says that something broke', async ({ page }) => {
  await signInWithGoogle(page, LENA);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  skipSetup(LENA);
  await page.goto('/settings');
  await saveKey(page, 'Zernio', process.env.FAKE_ZERNIO_KEY!);
  inviteLink = await invite(page, FINN);
  await page.goto('/ad-accounts');
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await page.goto('/');
  await expect(modelBar(page)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Choose a model' })).toHaveCount(1);
  await expect(page.getByLabel('Needs attention')).toHaveCount(0);
  await shot(page, 'monitoring');
  await page.goto('/brain');
  await expect(page.getByRole('button', { name: 'Build my brain' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'brain');
});

test('a member reads who adds the key, and has nothing to press', async ({ page }) => {
  await openApp(page, FINN, inviteLink);
  await page.goto('/');
  await expect(modelBar(page)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Choose a model' })).toHaveCount(0);
  await shot(page, 'member-monitoring');
  await page.goto('/chat');
  await box(page).fill(QUESTION);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(modelPanel(page)).toBeVisible({ timeout: 60_000 });
  await expect(modelPanel(page).getByLabel('Anthropic API key')).toHaveCount(0);
  await shot(page, 'member-panel');
  await page.keyboard.press('Escape');
  await expect(wayBack(page)).toContainText('Madison needs an AI key to answer.');
  await expect(wayBack(page).getByRole('button')).toHaveCount(0);
  await shot(page, 'member-way-back');
  expect(chats()).toBe('0');
});

test('the first message waits for a key that works, and goes once', async ({ page }) => {
  await openApp(page, LENA);
  await page.goto('/chat');
  await box(page).fill(QUESTION);
  await page.getByRole('button', { name: 'Send' }).click();
  const panel = modelPanel(page);
  await expect(panel.getByLabel('Anthropic API key')).toBeVisible({ timeout: 60_000 });
  expect(chats()).toBe('0');
  await shot(page, 'panel');

  // Closed: nothing goes, and the text stays.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(box(page)).toHaveText(QUESTION);
  expect(chats()).toBe('0');
  await shot(page, 'way-back');

  await wayBack(page).getByRole('button', { name: 'Add AI key' }).click();
  await panel.getByLabel('Anthropic API key').fill(WRONG);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'panel-key-refused');
  expect(chats()).toBe('0');

  await panel.getByLabel('Anthropic API key').fill(KEYS.anthropic);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toHaveCount(0, { timeout: 60_000 });
  await expect(wayBack(page)).toHaveCount(0);
  await expect(page.locator('#app-content').getByText(ANSWERS.claude).first()).toBeVisible({ timeout: 150_000 });
  await expect(box(page)).toHaveText('');
  expect(chats()).toBe('1');
  await shot(page, 'answer');
  // The messages of a hosted chat are in its workspace object: after a new load the page shows what is stored there.
  await page.reload();
  const messages = page.getByRole('log', { name: 'Messages' });
  await expect(messages.getByText(ANSWERS.claude).first()).toBeVisible({ timeout: 60_000 });
  await expect(messages.getByText(QUESTION, { exact: true })).toHaveCount(1);
  await page.goto('/');
  await expect(
    page
      .getByRole('button', { name: 'Run the hourly checks now' })
      .or(page.getByRole('tab', { name: 'Runs' }))
      .first(),
  ).toBeVisible({
    timeout: 60_000,
  });
  await expect(modelBar(page)).toHaveCount(0);
});
