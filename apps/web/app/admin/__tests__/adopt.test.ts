import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it } from 'vitest';

import type { Database } from '@madison/core/db';
import { roleStatements, rolesFor, tenantStatements } from '@madison/core/db/roles';
import { AdoptError, adoptWorkspace, verifyAdopted, VerifyError } from '@madison/core/madison/cloud/adopt';
import { mayAddAccount } from '@madison/core/madison/cloud/adopted-users';

// An older Madison's database (one workspace in every row, and people who logged in with the older login)
// adopted by a hosted Madison: on the real migrations, with the roles of cloud-db-setup, the adoption as the tables'
// owner and its check, also as the web app's login that row-level security holds.

const MIGRATIONS = fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url));
const NOW = new Date('2026-12-21T10:00:00Z');
const OWNER_EMAIL = 'boss@older.example';
const ALLOWED = [OWNER_EMAIL, 'two@older.example', 'three@older.example', 'four@older.example'];

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' }) as unknown as Database;

/** The web app's login (madison_web), which row-level security holds: each call in a transaction of its own as that role. */
const heldDb = {
  transaction: <T>(run: (tx: Database) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role madison_web`);
      return run(tx as unknown as Database);
    }),
  execute: (query: Parameters<Database['execute']>[0]) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local role madison_web`);
      return tx.execute(query);
    }),
} as unknown as Database;

const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows;
const adopt = (ownerEmail = OWNER_EMAIL, allowedEmails = ALLOWED) =>
  db.transaction((tx) =>
    adoptWorkspace(tx as unknown as Database, { workspaceId: 'zernio', name: 'Zernio', ownerEmail, allowedEmails, now: NOW }),
  );
const check = (allowedEmails = ALLOWED) => verifyAdopted(db, heldDb, { workspaceId: 'zernio', allowedEmails });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: Error) => error,
  );

beforeAll(async () => {
  // The older Madison's two logins, as they were: members of pg_read_all_data and pg_write_all_data, no madison_tenant.
  await client.exec(`create role madison_web login; create role madison_scheduler login;
    grant pg_read_all_data, pg_write_all_data to madison_web, madison_scheduler;`);
  await migrate(db as never, { migrationsFolder: MIGRATIONS });
  const at = NOW.toISOString();
  const users = [
    ['u-boss', 'Boss@Older.example'],
    ['u-two', 'two@older.example'],
    ['u-three', 'three@older.example'],
    ['u-four', 'four@older.example'],
  ];
  for (const [id, email] of users) {
    await db.execute(
      sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${id}, ${id}, ${email}, true, ${at}, ${at})`,
    );
    await db.execute(
      sql`insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values (${`acc-${id}`}, ${`older-${id}`}, 'zernio', ${id}, ${at}, ${at})`,
    );
    await db.execute(
      sql`insert into madison_auth_sessions (id, token, user_id, expires_at, created_at, updated_at) values (${`s-${id}`}, ${`t-${id}`}, ${id}, ${at}, ${at}, ${at})`,
    );
  }
  await db.execute(
    sql`insert into madison_auth_verifications (id, identifier, value, expires_at, created_at, updated_at) values ('v1', 'x', 'y', ${at}, ${at}, ${at})`,
  );
  for (const customer of ['1234567890', 'act_123'])
    await db.execute(
      sql`insert into madison_state (customer_id, change_event_cursor, created_at, updated_at, workspace_id) values (${customer}, 'c', ${at}, ${at}, 'zernio')`,
    );
});

describe('adoptWorkspace', () => {
  it('refuses, and writes nothing, when no user has the owner address, a row has another workspace, or the id is wrong', async () => {
    const noOwner = await failure(adopt('nobody@older.example'));
    expect(noOwner).toBeInstanceOf(AdoptError);
    // An error names counts, never an address.
    expect(noOwner!.message).not.toMatch(/@/);
    await db.execute(sql`update madison_state set workspace_id = 'other' where customer_id = 'act_123'`);
    expect((await failure(adopt()))?.message).toMatch(/madison_state has 1 rows of another workspace/);
    await db.execute(sql`update madison_state set workspace_id = 'zernio' where customer_id = 'act_123'`);
    await expect(
      db.transaction((tx) =>
        adoptWorkspace(tx as unknown as Database, { workspaceId: 'Bad Id', name: 'x', ownerEmail: OWNER_EMAIL, allowedEmails: ALLOWED }),
      ),
    ).rejects.toThrow('not a workspace id');
    expect(await rows(sql`select id from madison_workspaces`)).toEqual([]);
    expect(await rows(sql`select count(*)::int as n from madison_auth_sessions`)).toEqual([{ n: 4 }]);
  });

  it('stops, with their number only, when a stored user is not on the allowed list or has no verified address', async () => {
    const three = await failure(adopt(OWNER_EMAIL, [OWNER_EMAIL]));
    expect(three).toBeInstanceOf(AdoptError);
    expect(three!.message).toMatch(/^3 of the 4 users are not on the list of allowed addresses, and 0 on it have no verified address: /);
    expect(three!.message).not.toMatch(/older\.example/);
    expect((await failure(adopt(OWNER_EMAIL, [])))?.message).toMatch(/^4 of the 4 users/);
    // A domain names nobody: each person who joins is on the list in full.
    expect((await failure(adopt(OWNER_EMAIL, [OWNER_EMAIL, '@older.example'])))?.message).toMatch(/^3 of the 4 users/);
    await db.execute(sql`update madison_auth_users set email_verified = false where id = 'u-two'`);
    expect((await failure(adopt()))?.message).toMatch(/^0 of the 4 users .* and 1 on it have no verified address/);
    await db.execute(sql`update madison_auth_users set email_verified = true where id = 'u-two'`);
    for (const table of ['madison_workspaces', 'madison_members', 'madison_adopted_users'])
      expect(await rows(sql`select count(*)::int as n from ${sql.identifier(table)}`)).toEqual([{ n: 0 }]);
    expect(await rows(sql`select count(*)::int as n from madison_auth_sessions`)).toEqual([{ n: 4 }]);
  });

  it('makes the workspace of the rows: its settings, every user a member and the owner by address, marked once each', async () => {
    const report = await adopt();
    expect(report).toEqual({ members: 4, marked: 4, sessionsDeleted: 4, verificationsDeleted: 1, tables: expect.any(Number), rows: 2 });
    expect(await rows(sql`select id, name, slug, plan, status from madison_workspaces`)).toEqual([
      { id: 'zernio', name: 'Zernio', slug: 'zernio', plan: 'free', status: 'active' },
    ]);
    expect(await rows(sql`select settings from madison_workspace_settings where workspace_id = 'zernio'`)).toEqual([
      { settings: { workspace: { id: 'zernio', name: 'Zernio' }, accounts: [] } },
    ]);
    expect(await rows(sql`select user_id, role from madison_members where workspace_id = 'zernio' order by user_id`)).toEqual([
      { user_id: 'u-boss', role: 'owner' },
      { user_id: 'u-four', role: 'member' },
      { user_id: 'u-three', role: 'member' },
      { user_id: 'u-two', role: 'member' },
    ]);
    // The address in lower case, as better-auth looks a user up.
    expect(await rows(sql`select email from madison_auth_users where id = 'u-boss'`)).toEqual([{ email: 'boss@older.example' }]);
    expect(await rows(sql`select user_id, email, linked_at from madison_adopted_users order by user_id`)).toHaveLength(4);
    expect(await rows(sql`select count(*)::int as n from madison_auth_sessions`)).toEqual([{ n: 0 }]);
    // The older login's accounts stay: their provider is not in the cloud, so they sign nobody in.
    expect(await rows(sql`select count(*)::int as n from madison_auth_accounts`)).toEqual([{ n: 4 }]);
    expect(await rows(sql`select action, workspace_id, actor_user_id from madison_audit`)).toEqual([
      { action: 'workspace.adopted', workspace_id: 'zernio', actor_user_id: null },
    ]);
  });

  it('adopts once: a second run refuses', async () => {
    expect((await failure(adopt()))?.message).toMatch(/has a workspace already/);
  });
});

describe('verifyAdopted', () => {
  beforeAll(async () => {
    // cloud-db-setup's roles step: madison_staff, and madison_tenant with the two held logins in it.
    for (const role of rolesFor(true)) for (const statement of roleStatements(role, `'pw'`)) await client.exec(statement);
    for (const statement of tenantStatements(rolesFor(true))) await client.exec(statement);
  });

  it('passes on the adopted database, and sees every row through the held login only in the workspace', async () => {
    expect(await check()).toEqual({ tables: expect.any(Number), rows: expect.any(Number) });
  });

  it('fails, with their number only, when a member is not on the allowed list', async () => {
    const error = await failure(check(['boss@older.example', 'two@older.example', 'three@older.example']));
    expect(error).toBeInstanceOf(VerifyError);
    expect(error!.message).toMatch(/^1 of the 4 users are not on the list/);
  });

  it('fails, naming the table, when a table has no row-level security', async () => {
    await client.exec('alter table madison_state disable row level security');
    try {
      const error = await failure(check());
      expect(error).toBeInstanceOf(VerifyError);
      expect(error!.message).toMatch(/madison_state/);
    } finally {
      await client.exec('alter table madison_state enable row level security');
    }
  });

  it('fails when a held login is not in madison_tenant, or staff is', async () => {
    await client.exec('revoke madison_tenant from madison_scheduler');
    try {
      expect((await failure(check()))?.message).toMatch(/madison_scheduler is not a member of madison_tenant/);
    } finally {
      await client.exec('grant madison_tenant to madison_scheduler');
    }
  });
});

describe('mayAddAccount (the link of a Google login)', () => {
  it('lets a marked user of the adopted database link once, at the same address', async () => {
    expect(await mayAddAccount(db, 'u-two', 'google', { bothKnown: false, now: NOW })).toBe(true);
    expect(await mayAddAccount(db, 'u-two', 'google', { bothKnown: false, now: NOW })).toBe(false);
    expect(await rows(sql`select linked_at is not null as used from madison_adopted_users where user_id = 'u-two'`)).toEqual([
      { used: true },
    ]);
  });

  it('refuses a marked user whose address changed since the adoption', async () => {
    await db.execute(sql`update madison_auth_users set email = 'moved@older.example' where id = 'u-three'`);
    expect(await mayAddAccount(db, 'u-three', 'google', { bothKnown: false, now: NOW })).toBe(false);
  });

  it('lets a new user (no account yet) have one, and refuses any other existing user', async () => {
    const at = NOW.toISOString();
    for (const id of ['u-new', 'u-other'])
      await db.execute(
        sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values (${id}, ${id}, ${`${id}@else.example`}, true, ${at}, ${at})`,
      );
    await db.execute(
      sql`insert into madison_auth_accounts (id, account_id, provider_id, user_id, created_at, updated_at) values ('acc-other', 'g-other', 'google', 'u-other', ${at}, ${at})`,
    );
    expect(await mayAddAccount(db, 'u-new', 'google', { bothKnown: false, now: NOW })).toBe(true);
    expect(await mayAddAccount(db, 'u-other', 'google', { bothKnown: false, now: NOW })).toBe(false);
  });
});
