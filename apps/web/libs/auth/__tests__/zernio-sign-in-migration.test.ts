import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from './sign-in-harness';

// Migration 0023 on a table that has people already: some with a Google account, some with the Zernio login of an older
// Madison, and some with both.

const MIGRATION = readFileSync(
  fileURLToPath(new URL('../../../../../packages/core/drizzle/0023_zernio-sign-in.sql', import.meta.url)),
  'utf8',
);
type Db = Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;
const rows = async (query: string) => ((await db.execute(sql.raw(query))) as unknown as { rows: Record<string, unknown>[] }).rows;
const ACCOUNTS = 'select id, account_id, provider_id, user_id from madison_auth_accounts order by id';
const INDEXES = "select indexname from pg_indexes where indexname like 'madison_auth_accounts_zernio%' order by 1";

/** As the deploy runs it: all of the migration in one transaction. */
const migrate = () =>
  db.transaction(async (tx) => {
    for (const statement of MIGRATION.split('--> statement-breakpoint')) await tx.execute(sql.raw(statement));
  });
const account = (provider: string, person: number, id = `${provider}-${person}`) =>
  rows(
    `insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('${id}', '${id}', '${provider}', 'u${person}', now(), now())`,
  );

beforeEach(async () => {
  db = await createTestDatabase();
  // The database of before.
  await rows('drop index madison_auth_accounts_zernio_user_idx');
  await rows('drop index madison_auth_accounts_zernio_account_idx');
  await rows('alter table madison_workspaces drop column zernio_workspace_id');
  for (const person of [1, 2, 3, 4, 5, 6])
    await rows(
      `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u${person}', 'P', 'p${person}@example.org', true, now(), now())`,
    );
  for (const person of [1, 2, 3, 4]) await account('google', person);
  for (const person of [3, 4, 5, 6]) await account('zernio', person);
});

describe('0023_zernio-sign-in', () => {
  it('makes its indexes beside the accounts that are there, and changes none', async () => {
    const before = await rows(ACCOUNTS);
    expect(before).toHaveLength(8);
    await migrate();
    expect(await rows(ACCOUNTS)).toEqual(before);
    expect(await rows(INDEXES)).toHaveLength(2);
    await expect(account('zernio', 3, 'zernio-again')).rejects.toThrow();
  });

  it('stops as a whole when a person has two Zernio accounts, and leaves the database as it was', async () => {
    await account('zernio', 3, 'zernio-again');
    await expect(migrate()).rejects.toThrow();
    expect(await rows(INDEXES)).toEqual([]);
    expect(await rows("select 1 from information_schema.columns where column_name = 'zernio_workspace_id'")).toEqual([]);
    expect(await rows(ACCOUNTS)).toHaveLength(9);
  });
});
