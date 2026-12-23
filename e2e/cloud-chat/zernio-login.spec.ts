import { expect, test } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { fake, usual } from '../lib/fake';
import { fakeTurnstile } from '../lib/google';
import { KEYS } from '../lib/provider-keys';
import { shot } from '../lib/ui';
import { continueWithZernio, zernioAnswers } from '../lib/zernio-login';
import { ask, callTool, saveKey } from './chat';
import { deleteInSettings, expectZernioUntouched, rowsOf, sessionsIn, zernioNow } from './exit';
import { sql } from './people';

// A workspace that has a Zernio login and no API key, on the Workers as the cloud runs them: its chat calls Zernio with the login's token,
// which the chat Worker renews. The tokens here end after a minute, so each use asks Zernio for the next one.
test.describe.configure({ mode: 'serial' });

const VERA = 'Vera Example';
const EMAIL = 'vera.example@example.test';
const CAMPAIGN = { id: 'c0ffee000000000000000001', name: 'Summer Sale' };
const workspaceOfVera = () =>
  sql(`SELECT m.workspace_id FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = '${EMAIL}'`);
const renewals = async () => (await fake.log()).filter((line) => line.includes('POST /api/oauth/token')).length;

test.beforeAll(async () => {
  await fake.reset();
  await fake.scenario({ ...usual(), login: null });
});
test.afterAll(() => fake.scenario({ ...usual(), login: null }));

test('a chat stages an ad change with the login of its owner, and the owner confirms it', async ({ page }) => {
  await fakeTurnstile(page);
  await zernioAnswers(page, 'https://zernio.com');
  await continueWithZernio(page, VERA, { accessSeconds: 60 });
  await page.waitForURL('**/setup**', { timeout: 60_000 });
  const workspace = workspaceOfVera();
  expect(sql(`SELECT string_agg(name, ',') FROM madison_secrets WHERE workspace_id = '${workspace}'`)).toBe('zernio-login');
  sql(
    `INSERT INTO madison_state (customer_id, created_at, updated_at, workspace_id) VALUES ('install:setup-done', now(), now(), '${workspace}')`,
  );
  await page.goto('/settings');
  await expect(page.getByRole('group', { name: 'Zernio connection' })).toContainText('Connected to Zernio', { timeout: 60_000 });
  await saveKey(page, 'Anthropic', KEYS.anthropic);

  const before = await renewals();
  const pause = { campaignId: CAMPAIGN.id, stage: 'true', body: { status: 'paused' } };
  await ask(page, callTool('mcp__zernio__call_operation', { operation_id: 'updateCampaign', arguments: pause }), 'ad_change');
  expect((await fake.adChanges()).map(({ status }) => status)).toEqual(['staged']);
  expect(await renewals()).toBeGreaterThan(before);

  await page.getByRole('tablist', { name: 'Kinds of changes' }).getByRole('tab', { name: /^Ads/ }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Confirm 1 change' }).click({ timeout: 60_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm 1 change' }).click();
  await expect.poll(async () => (await fake.adChanges()).map((change) => change.status), { timeout: 60_000 }).toEqual(['confirmed']);
  await shot(page, 'login-confirmed-change');
});

test('a login that ended says so in Settings, and one press connects it again', async ({ page }) => {
  await fakeTurnstile(page);
  await zernioAnswers(page, 'https://zernio.com');
  await continueWithZernio(page, VERA, { accessSeconds: 60 });
  await inTheApp(page);
  await fake.endLogins();
  await page.goto('/settings');
  const card = page.getByRole('group', { name: 'Zernio connection' });
  await expect(card).toContainText('The connection has ended.', { timeout: 60_000 });
  await card.getByRole('button', { name: 'Connect again' }).click();
  await expect(card).toContainText('Connected to Zernio', { timeout: 60_000 });
});

test('a delete of a workspace with a login: the only write to Zernio is the end of that login', async ({ page }) => {
  // The stored Zernio login of the test before is over, so the one that this test makes is the only open one.
  await fake.endLogins();
  await fakeTurnstile(page);
  await zernioAnswers(page, 'https://zernio.com');
  await continueWithZernio(page, VERA, { accessSeconds: 60 });
  await inTheApp(page);
  await page.goto('/settings');
  await expect(page.getByRole('group', { name: 'Zernio connection' })).toContainText('Connected to Zernio', { timeout: 60_000 });
  const workspace = workspaceOfVera();
  const before = await zernioNow();
  expect(before.holds.adChanges).not.toEqual([]);
  await deleteInSettings(page, sql(`SELECT name FROM madison_workspaces WHERE id = '${workspace}'`));
  // Zernio confirmed the end of the login, so the page does not ask to look there.
  await page.waitForURL(/\/workspace-deleted(\?new=tomorrow)?$/, { timeout: 120_000 });
  await expectZernioUntouched(before, true);
  expect(Object.values(rowsOf(workspace)).every((count) => count === 0)).toBe(true);
  expect(sessionsIn(workspace)).toBe(0);
});
