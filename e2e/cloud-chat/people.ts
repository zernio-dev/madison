import { execFileSync } from 'node:child_process';

import { expect, type Page } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
import { chooseAdAccount, storyStep } from '../lib/flow';
import { type Person, signInWithGoogle } from '../lib/google';
import { KEYS } from '../lib/provider-keys';
import { saveKey } from './chat';

/** What the specs of this folder share about the people of the hosted Madison that start.sh runs. */

/** A query on the cloud's database, as its owner: no row-level security. */
export const sql = (query: string) =>
  execFileSync('docker', ['exec', 'cloud-chat-postgres', 'psql', '-U', 'madison', '-d', 'madison', '-tAc', query], {
    encoding: 'utf8',
  }).trim();

export const workspaceOf = (person: Person) =>
  sql(`SELECT m.workspace_id FROM madison_members m JOIN madison_auth_users u ON u.id = m.user_id WHERE u.email = '${person.email}'`);

/** Caps of this workspace alone, as staff set them on the admin page. */
export const setCaps = (workspaceId: string, caps: Record<string, number>) =>
  sql(
    `INSERT INTO madison_workspace_limits (workspace_id, caps, created_at, updated_at) VALUES ('${workspaceId}', '${JSON.stringify(caps)}', now(), now())
     ON CONFLICT (workspace_id) DO UPDATE SET caps = excluded.caps`,
  );

/** Logs in and waits for the app. With the link of an invite, the person joins first. */
export async function openApp(page: Page, person: Person, path = '/'): Promise<void> {
  await signInWithGoogle(page, person, path);
  if (path.startsWith('/?invite=')) await page.getByRole('button', { name: /^Join / }).click({ timeout: 60_000 });
  await inTheApp(page);
}

/** What a teammate may do, as Settings names it. */
export type Level = 'View' | 'Chat' | 'Chat and approve';

/** The logged-in owner invites this person in Settings: the path of the invite link. With no `level`, the one that the form starts on. */
export async function invite(page: Page, person: Person, level?: Level): Promise<string> {
  await page.goto('/settings');
  const members = page.getByRole('region', { name: 'Members' });
  await members.getByRole('textbox', { name: 'Email address to invite' }).fill(person.email);
  if (level) {
    await members.getByRole('combobox', { name: 'Access level', exact: true }).click();
    await page.getByRole('option', { name: level, exact: true }).click();
  }
  await members.getByRole('button', { name: 'Invite', exact: true }).click();
  const link = members.getByRole('textbox', { name: 'Invite link' });
  await expect(link).toHaveValue(/\?invite=\S+$/);
  const { pathname, search } = new URL(await link.inputValue());
  return `${pathname}${search}`;
}

/** Marks the set-up of this person's workspace done, as its last button does: it is another suite's (tests/16-cloud-new-person.spec.ts). */
export const skipSetup = (person: Person) =>
  sql(
    `INSERT INTO madison_state (customer_id, created_at, updated_at, workspace_id) VALUES ('install:setup-done', now(), now(), '${workspaceOf(person)}')`,
  );

/**
 * Stores an Anthropic key that does not open, as after a change of MADISON_SECRET_KEY. The workspace had a model, so a chat asks for none, and
 * each message is stored and answered at once with `KEY_MISSING`, with no sandbox. `takeKeyAway` ends it.
 */
export const storeKeyThatDoesNotOpen = (person: Person) =>
  sql(
    `INSERT INTO madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) VALUES ('${workspaceOf(person)}', 'anthropic-api-key', 'made-up', 'none', now(), now())`,
  );
export const takeKeyAway = (person: Person) =>
  sql(`DELETE FROM madison_secrets WHERE workspace_id = '${workspaceOf(person)}' AND name = 'anthropic-api-key'`);
export const KEY_MISSING = /Madison has no Anthropic API key yet\./;

/** A new owner, logged in, with the set-up done and both keys saved. */
export async function newOwner(page: Page, person: Person, anthropicKey = KEYS.anthropic): Promise<void> {
  await signInWithGoogle(page, person);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  skipSetup(person);
  await page.goto('/settings');
  await saveKey(page, 'Anthropic', anthropicKey);
  await saveKey(page, 'Zernio', process.env.FAKE_ZERNIO_KEY!);
}

/**
 * A new owner's way to the Brain step: the company's name, the Zernio key, an ad account. The brain has a step only for a workspace with a
 * model, so its key is stored first, by the route of its field. `path`: the page that they ask for before the set-up is finished.
 */
export async function walkToBrainStep(page: Page, person: Person, path = '/'): Promise<void> {
  await openApp(page, person);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  // The first login of a person ends at the set-up, whatever page they asked for. Another page leads to it too, and it keeps that one.
  if (path !== '/') {
    await page.goto(path);
    await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  }
  const one = storyStep(page, 1);
  await expect(one).toBeVisible({ timeout: 60_000 });
  const company = page.getByRole('group', { name: 'Your company' });
  if (await company.isVisible()) {
    await company.getByLabel('Company name').fill('Example Shop');
    await company.getByRole('button').first().click();
    await expect(page.getByText('Example Shop').first()).toBeVisible({ timeout: 30_000 });
  }
  // Zernio is connected here, or its key typed: the second way, folded.
  await page.getByText('Use an API key instead').click({ timeout: 60_000 });
  const field = page.locator('#workspace-key-zernio');
  await field.fill(process.env.FAKE_ZERNIO_KEY!);
  await field.locator('xpath=ancestor::form[1]').getByRole('button', { name: 'Save key' }).click();
  // A key that works leaves only the ad accounts.
  await expect(page.locator('#workspace-key-zernio')).toHaveCount(0, { timeout: 60_000 });
  await expect(one.getByRole('group', { name: 'Zernio', exact: true })).toHaveCount(0);
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  const stored = await page.evaluate(
    async (key) =>
      (
        await fetch('/api/settings/keys/anthropic', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key }),
        })
      ).status,
    KEYS.anthropic,
  );
  expect(stored).toBe(200);
  await page.reload();
  await one.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(storyStep(page, 2)).toContainText('Teach Madison your company', { timeout: 60_000 });
}
