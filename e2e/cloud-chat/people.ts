import { execFileSync } from 'node:child_process';

import { expect, type Page } from '@playwright/test';

import { inTheApp } from '../lib/account-menu';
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

/** Logs in and waits for the app. */
export async function openApp(page: Page, person: Person, path = '/'): Promise<void> {
  await signInWithGoogle(page, person, path);
  await inTheApp(page);
}

/** The logged-in owner invites this person in Settings: the path of the invite link. */
export async function invite(page: Page, person: Person): Promise<string> {
  await page.goto('/settings');
  const members = page.getByRole('region', { name: 'Members' });
  await members.getByRole('textbox', { name: 'Email address to invite' }).fill(person.email);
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

/** A new owner, logged in, with the set-up done and both keys saved. */
export async function newOwner(page: Page, person: Person, anthropicKey = KEYS.anthropic): Promise<void> {
  await signInWithGoogle(page, person);
  await page.waitForURL((url) => url.pathname === '/setup', { timeout: 60_000 });
  skipSetup(person);
  await page.goto('/settings');
  await saveKey(page, 'Anthropic', anthropicKey);
  await saveKey(page, 'Zernio', process.env.FAKE_ZERNIO_KEY!);
}
