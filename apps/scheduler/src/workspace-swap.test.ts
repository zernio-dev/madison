import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { acceptInviteById, type MembersDb } from '@madison/core/madison/members/members';
import { removeUnusedWorkspace } from '@madison/core/madison/members/unused-workspace';
import { putSecret } from '@madison/core/madison/repositories/secrets.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

const INVITE = 'a'.repeat(64);
const PAM = { id: 'user-pam', email: 'pam@example.org', emailVerified: true };

/** A promise that the test ends by hand. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

/**
 * A person joins another workspace, and their own, that nobody used, goes (members/unused-workspace.ts), while a key is saved into it
 * in the same moment. Two real connections, as two requests of the web app: only here do the row locks of hold-workspace.ts wait.
 */
describe.skipIf(!SERVER_URL && !process.env.CI)('the swap of an unused workspace against a key that is saved at the same time', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const connectionString = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  const connected = <T>(run: (db: NodePgDatabase) => Promise<T>, url = connectionString()) =>
    withPgDb({ connectionString: url, applicationName: 'madison-test' }, run);
  const rows = (query: ReturnType<typeof sql>) => connected(async (db) => (await db.execute(query)).rows);

  beforeAll(async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    await connected((db) => db.execute(sql.raw(`create database ${name}`)), SERVER_URL!);
    await migrateDatabase({ DATABASE_URL: connectionString(), MADISON_MIGRATE_ON_START: '1' });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await connected((db) => db.execute(sql.raw(`drop database if exists ${name} with (force)`)), SERVER_URL!);
  });
  beforeEach(() =>
    connected(async (db) => {
      for (const table of ['madison_signups', 'madison_secrets', 'madison_workspaces', 'madison_auth_users'])
        await db.execute(sql.raw(`delete from ${table}`));
      await db.execute(
        sql`insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('user-owner', 'Owner', 'owner@example.org', true, now(), now()), (${PAM.id}, 'Pam', ${PAM.email}, true, now(), now())`,
      );
      await db.execute(
        sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('team', 'Team', 'team', now(), now()), ('own', 'Pam', 'own', now(), now())`,
      );
      await db.execute(
        sql`insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m-1', 'team', 'user-owner', 'owner', now(), now()), ('m-2', 'own', ${PAM.id}, 'owner', now(), now())`,
      );
      await db.execute(
        sql`insert into madison_signups (google_subject, user_id, email, free_workspace_id, workspace_at, created_at, updated_at) values ('g-pam', ${PAM.id}, ${PAM.email}, 'own', now(), now(), now())`,
      );
      await db.execute(
        sql`insert into madison_invites (id, workspace_id, email, role, status, expires_at, inviter_id, created_at, updated_at) values (${INVITE}, 'team', ${PAM.email}, 'member', 'pending', now() + interval '2 days', 'user-owner', now(), now())`,
      );
    }),
  );

  /** The join, with `atTheEnd` run as its last step, before it commits. The answer is the problem, or `joined`. */
  const join = (atTheEnd: () => Promise<void> = async () => {}) =>
    connected((db) =>
      acceptInviteById(
        db,
        {
          inviteId: INVITE,
          person: PAM,
          replace: {
            workspaceId: 'own',
            remove: (tx, now) =>
              removeUnusedWorkspace(
                tx,
                {
                  workspaceId: 'own',
                  userId: PAM.id,
                  brainIsEmpty: async () => {
                    await atTheEnd();
                    return true;
                  },
                  takeLogin: async () => {},
                },
                now,
              ),
          },
        },
        (workspaceId, run) =>
          db.transaction(async (tx) => {
            await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
            return run(tx as unknown as MembersDb);
          }),
      ).then(
        () => 'joined',
        (error: { problem?: string; message: string }) => error.problem ?? error.message,
      ),
    );
  const saveKey = (db: unknown) =>
    putSecret(db as MadisonDb, { workspaceId: 'own', name: 'zernio-api-key', sealed: 'x', last4: 'abcd', actorUserId: PAM.id });
  /** Waits until a query of another connection waits for a lock: then the two really meet. */
  const someoneWaits = () =>
    vi.waitFor(
      async () => {
        const [row] = await rows(sql`select count(*)::int as n from pg_stat_activity where datname = ${name} and wait_event_type = 'Lock'`);
        expect(row!.n).toBe(1);
      },
      { timeout: 10_000, interval: 50 },
    );

  it('refuses the swap when the key was first, though it was not saved yet when the swap began', async () => {
    const end = gate();
    const saved = gate();
    const key = connected((db) =>
      db.transaction(async (tx) => {
        await saveKey(tx);
        saved.open();
        await end.passed;
      }),
    );
    await saved.passed;
    const joined = join();
    await someoneWaits();
    end.open();
    await key;
    expect(await joined).toBe('own-used');
    expect(await rows(sql`select workspace_id from madison_members where user_id = ${PAM.id}`)).toEqual([{ workspace_id: 'own' }]);
    expect(await rows(sql`select workspace_id from madison_secrets`)).toEqual([{ workspace_id: 'own' }]);
  });

  it('refuses the key when the swap was first, and leaves none behind', async () => {
    const end = gate();
    const atTheEnd = gate();
    const joined = join(async () => {
      atTheEnd.open();
      await end.passed;
    });
    await atTheEnd.passed;
    const key = connected(saveKey).then(
      () => 'saved',
      (error: { status?: number; message: string }) => error.status ?? error.message,
    );
    await someoneWaits();
    end.open();
    expect(await joined).toBe('joined');
    expect(await key).toBe(409);
    expect(await rows(sql`select workspace_id from madison_members where user_id = ${PAM.id}`)).toEqual([{ workspace_id: 'team' }]);
    expect(await rows(sql`select 1 from madison_secrets`)).toEqual([]);
  });
});
