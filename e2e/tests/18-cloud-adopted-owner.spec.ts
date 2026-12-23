import { expect, test, type Page } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { CLOUD_URL, cloudSql, fakeTurnstile, type Person, signInWithGoogle, startCloud, stopCloud, workspaceOf } from '../lib/cloud';
import { fake, KEY, usual } from '../lib/fake';
import { ACCOUNTS_PAGE, adsRow, chooseAdAccount, finishSetup, storyStep } from '../lib/flow';
import { KEYS } from '../lib/onboarding';
import { seedMonitoring } from '../lib/seed';
import { shot } from '../lib/ui';

/**
 * (e) The owner of a workspace that the hosted Madison adopted from an older Madison (packages/core/madison/cloud/adopt.ts),
 * walked as they meet it: the first Google login links to their user of the older Madison, lands in the adopted workspace
 * (its set-up opens until it is done), and goes from there to the keys, the ad accounts and a first chat.
 *
 * The adoption is made here as adopt.ts makes it, in SQL: the workspace with no ad account, the owner as the user of the older Madison
 * (with its older Zernio login account, which the adoption keeps), the mark that lets one Google login at that address link, and the audit row `workspace.adopted`. The people are
 * made up; Zernio, Google and the model are the fakes.
 */
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: CLOUD_URL });

const ADA: Person = { sub: 'g-ada', email: 'ada@example.org', email_verified: true, name: 'Ada Example' };
const WORKSPACE = 'adopted-shop';

let page: Page;

/** The rows that adopt.ts writes for a database whose one user is the owner. */
function adopt(): void {
  const now = new Date().toISOString();
  const settings = JSON.stringify({ workspace: { id: WORKSPACE, name: 'Adopted Shop' }, accounts: [] });
  cloudSql(`
    INSERT INTO madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      VALUES ('older-ada', '${ADA.name}', '${ADA.email}', true, '${now}', '${now}');
    INSERT INTO madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at)
      VALUES ('older-ada-zernio', 'older-ada', 'zernio', 'older-ada', '${now}', '${now}');
    INSERT INTO madison_workspaces (id, name, slug, created_at, updated_at) VALUES ('${WORKSPACE}', 'Adopted Shop', '${WORKSPACE}', '${now}', '${now}');
    INSERT INTO madison_workspace_settings (workspace_id, settings, created_at, updated_at) VALUES ('${WORKSPACE}', '${settings}'::jsonb, '${now}', '${now}');
    INSERT INTO madison_members (id, workspace_id, user_id, role, created_at, updated_at)
      VALUES ('adopted-member-ada', '${WORKSPACE}', 'older-ada', 'owner', '${now}', '${now}');
    INSERT INTO madison_adopted_users (user_id, email, created_at, updated_at) VALUES ('older-ada', '${ADA.email}', '${now}', '${now}');
    INSERT INTO madison_audit (id, workspace_id, action, actor_user_id, detail, created_at, updated_at)
      VALUES ('adopted-audit', '${WORKSPACE}', 'workspace.adopted', NULL, '{"members":1}'::jsonb, '${now}', '${now}');
  `);
}

test.beforeAll(async ({ browser }) => {
  startCloud();
  await fake.reset();
  await fake.scenario(usual());
  adopt();
  page = await browser.newPage();
  await fakeTurnstile(page);
});

test.afterAll(async () => {
  await page?.close();
  stopCloud();
});

test('(e) the first login links to the older user and lands in the adopted workspace', async () => {
  await signInWithGoogle(page, ADA);
  await inTheApp(page);
  expect(workspaceOf(ADA.email)).toBe(WORKSPACE);
  expect(cloudSql(`SELECT linked_at IS NOT NULL FROM madison_adopted_users WHERE user_id = 'older-ada'`)).toBe('t');
  await page.waitForTimeout(3000);
  await shot(page, 'e-first-screen');
  // An adopted workspace has its chats and its numbers, and no key and no ad account: its owner goes through the set-up.
  await page.goto('/settings');
  await inTheApp(page, '/setup');
});

test('(e) the owner sets it up: the Zernio key, an ad account and the model key; then the page first asked for opens', async () => {
  const one = storyStep(page, 1);
  const zernio = one.getByRole('group', { name: 'Zernio API key' });
  await zernio.locator('input').fill(KEY);
  await zernio.getByRole('button', { name: 'Save key' }).click();
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  const goOn = (number: number) => storyStep(page, number).getByRole('button', { name: 'Continue', exact: true });
  await expect(goOn(1)).toBeEnabled({ timeout: 60_000 });
  await goOn(1).click();
  // The steps after the first count as gone through in the older Madison: once the key of the model works, the set-up goes on by itself.
  const model = storyStep(page, 2);
  await model.getByLabel('Anthropic API key').fill(KEYS.anthropic);
  await model.getByRole('button', { name: 'Save and continue' }).click();
  await expect(storyStep(page, 3)).toBeVisible({ timeout: 60_000 });
  await finishSetup(page);
  await inTheApp(page, '/settings');
  await page.waitForTimeout(3000);
  await shot(page, 'e-settings-keys-saved');
  // From Settings to Rules in the app, with no reload: the page knows that the key is there now.
  await page.locator('a[href="/rules"]').first().click();
  await expect(page).toHaveURL(/\/rules/);
  await page.waitForTimeout(2000);
  await expect(page.getByText('Rules need your Zernio API key')).toHaveCount(0);
  await page.goto(ACCOUNTS_PAGE);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await shot(page, 'e-ad-accounts');
});

test('(e) the adopted workspace with its numbers: screens of Monitoring, Rules and a first chat message', async () => {
  seedMonitoring({ run: cloudSql, workspace: WORKSPACE });
  for (const [path, name] of [
    ['/', 'e-monitoring'],
    ['/rules', 'e-rules'],
  ] as const) {
    await page.goto(path);
    await page.waitForTimeout(3000);
    await shot(page, name);
  }
  await page.goto('/chat');
  const message = page.getByRole('textbox', { name: 'Message Madison' });
  await expect(message).toBeVisible({ timeout: 60_000 });
  await message.fill('How are my ads doing this week?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.waitForTimeout(15_000);
  await shot(page, 'e-chat-first');
});
