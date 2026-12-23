import { expect, type Page } from '@playwright/test';

import { fake } from '../lib/fake';
import { sql } from './people';

/** The end of a workspace, for the specs of this folder: only the made-up ones of the stack that start.sh runs. */

export const dataPanel = (page: Page) => page.getByRole('region', { name: 'Your data' });

/** The rows that a workspace has in these tables. */
export const rowsOf = (workspaceId: string) =>
  Object.fromEntries(
    ['madison_members', 'madison_invites', 'madison_secrets', 'madison_chat_sessions', 'madison_chat_events', 'madison_state'].map(
      (table) => [table, Number(sql(`SELECT count(*) FROM ${table} WHERE workspace_id = '${workspaceId}'`))],
    ),
  );
export const sessionsIn = (workspaceId: string) =>
  Number(sql(`SELECT count(*) FROM madison_auth_sessions WHERE active_organization_id = '${workspaceId}'`));

/** What the fake Zernio holds, and the number of requests that it got until now. */
export const zernioNow = async () => ({
  requests: (await fake.log()).length,
  ended: (await fake.logins()).ended.length,
  holds: { adChanges: await fake.adChanges(), automations: await fake.automations() },
});

const REVOKE = '200 POST /api/oauth/revoke';

/**
 * Since `before`, Madison only read from Zernio, and nothing there is different. With a `login`, the only open one, it also ended that
 * login, and no token two times. It can end two tokens: a request that renews the login while the workspace is deleted gets a new
 * pair that nobody may keep, and ends it (zernio-login/fresh-token.ts).
 */
export async function expectZernioUntouched(before: Awaited<ReturnType<typeof zernioNow>>, login = false): Promise<void> {
  if (login) expect((await fake.logins()).open).toBe(0);
  const since = (await fake.log()).slice(before.requests);
  const end = since.indexOf(REVOKE);
  // A login's token that ends is renewed before a read: that is no write of a person's data. Once the login is over, Zernio refuses that.
  const isRenewal = (line: string, at: number) =>
    line === '200 POST /api/oauth/token' || (line === '400 POST /api/oauth/token' && end !== -1 && at > end);
  const writes = since.filter((line, at) => !/^\d+ GET /.test(line) && !isRenewal(line, at));
  expect(writes.filter((line) => line !== REVOKE)).toEqual([]);
  expect(end !== -1).toBe(login);
  const ended = (await fake.logins()).ended.slice(before.ended);
  expect(new Set(ended).size).toBe(ended.length);
  expect((await zernioNow()).holds).toEqual(before.holds);
}

/** Opens the dialog, types the name and presses the red button. */
export async function deleteInSettings(page: Page, name: string): Promise<void> {
  await dataPanel(page).getByRole('button', { name: 'Delete workspace' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill(name);
  await dialog.getByRole('button', { name: 'Delete workspace' }).click();
}
