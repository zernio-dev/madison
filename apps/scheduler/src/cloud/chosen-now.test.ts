import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// Whether the settings of now still name a login, with the real statement on the real migrations.

import { madisonWorkspaces, madisonWorkspaceSettings } from '@madison/core/db/schema/madison-tenancy';
import { madisonAccounts } from '@madison/core/madison/config';
import { isChosenNow } from '@madison/core/madison/setup/setup-access';
import type { MadisonDb } from '@madison/core/madison/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const account = { ...madisonAccounts().find(({ platform }) => platform === 'google')!, workspaceId: 'one' };
const { customerId, socialAccountId } = account;
const save = async (workspaceId: string, accounts: object[]) => {
  await pg.insert(madisonWorkspaces).values({ id: workspaceId, name: workspaceId, slug: workspaceId }).onConflictDoNothing();
  await pg
    .insert(madisonWorkspaceSettings)
    .values({ workspaceId, settings: { accounts } })
    .onConflictDoUpdate({ target: madisonWorkspaceSettings.workspaceId, set: { settings: { accounts } } });
};

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(() => vi.stubEnv('MADISON_MODE', 'cloud'));
afterEach(() => vi.unstubAllEnvs());

it('reads the settings of the workspace again: this login, another one, another ad account, none', async () => {
  // Another workspace with the same ad account and login says nothing of this one.
  await save('two', [{ platform: 'google', customerId, socialAccountId }]);
  expect(await isChosenNow(db, account)).toBe(false);
  await save('one', [{ platform: 'google', customerId, socialAccountId }]);
  expect(await isChosenNow(db, account)).toBe(true);
  // An id with digits only can be a number in the settings.
  await save('one', [{ platform: 'google', customerId: Number(customerId), socialAccountId }]);
  expect(await isChosenNow(db, account)).toBe(true);
  await save('one', [{ platform: 'google', customerId, socialAccountId: 'another' }]);
  expect(await isChosenNow(db, account)).toBe(false);
  await save('one', [{ platform: 'google', customerId: '999', socialAccountId }]);
  expect(await isChosenNow(db, account)).toBe(false);
  await save('one', []);
  expect(await isChosenNow(db, account)).toBe(false);
});
