import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@madison/core/db', () => ({ getDb: () => h.db }));

const { createChatRoutine, removeChatRoutine, updateChatRoutine } = await import('@madison/core/madison/chat/edit-routine');
const { restoreDeletedChatRoutine } = await import('@madison/core/madison/chat/deleted-routines');
const { createChatFollowup } = await import('@madison/core/madison/chat/followups');
const { addWithinRoutineLimit } = await import('@madison/core/madison/chat/routine-limit');
const { DELETED_ROUTINES_MAX, LIVE_ROUTINES_MAX } = await import('@madison/core/madison/chat/routine-issues');
const { hasDueChatRoutine, listDueChatRoutines } = await import('@madison/core/madison/repositories/chat-routines.repository');

const SESSION = '65f0000000000000000000e1';
const draft = {
  name: 'Weekly CPA',
  prompt: 'Report CPA',
  scope: null,
  schedule: { every: 'day' as const, hour: 8, timeZone: 'UTC' },
  thread: 'new' as const,
  enabled: true,
};
const create = (workspaceId = 'acme') => createChatRoutine({ workspaceId, draft, userEmail: 'mia@example.com' });
const followUp = () =>
  createChatFollowup({
    workspaceId: 'acme',
    sessionId: SESSION,
    draft: { at: new Date(Date.now() + 3_600_000).toISOString(), timeZone: 'UTC' },
    userEmail: 'mia@example.com',
  });

/** Holds a step until the test opens it. */
function gate() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Many at the same time, each on a connection of its own, so the lock of the limit really waits. */
describe.skipIf(!SERVER_URL && !process.env.CI)('the limit on the routines of a workspace, on a real Postgres', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const databaseUrl = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  let pool: Pool;
  let server: Pool;

  const live = async (workspaceId = 'acme') =>
    Number(
      (
        await pool.query(
          "select count(*) as n from madison_chat_routines where workspace_id = $1 and deleted_at is null and (kind = 'routine' or enabled)",
          [workspaceId],
        )
      ).rows[0].n,
    );
  const fill = (count: number) =>
    pool.query(
      `insert into madison_chat_routines (id, workspace_id, name, prompt, user_email, created_at, updated_at)
       select lpad(n::text, 24, 'a'), 'acme', 'r' || n, 'p', 'mia@example.com', now(), now() from generate_series(1, $1::int) n`,
      [count],
    );
  const outcomes = async (adds: Array<Promise<unknown>>) => {
    const settled = await Promise.allSettled(adds);
    const refused = settled.flatMap((one) => (one.status === 'rejected' ? [one.reason as { status?: number }] : []));
    expect(refused.every(({ status }) => status === 409)).toBe(true);
    return { added: settled.length - refused.length, refused: refused.length };
  };

  beforeAll(async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    server = new Pool({ connectionString: SERVER_URL });
    await server.query(`create database ${name}`);
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
    pool = new Pool({ connectionString: databaseUrl(), max: 12 });
    h.db = drizzle(pool, { casing: 'snake_case' });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await pool?.end();
    // Not by force: that cuts a connection that is still closing, and the test run counts it as an error. Postgres waits for it.
    await server?.query(`drop database if exists ${name}`);
    await server?.end();
  });
  beforeEach(async () => {
    await pool.query('delete from madison_chat_routines; delete from madison_chat_sessions');
    await pool.query(
      `insert into madison_chat_sessions (id, workspace_id, user_email, status, permission_mode, last_seq, created_at, updated_at)
       values ('${SESSION}', 'acme', 'mia@example.com', 'idle', 'default', 0, now(), now())`,
    );
  });

  it('lets one of ten in when one place is left, and holds back no other workspace', async () => {
    await fill(LIVE_ROUTINES_MAX - 1);
    const tenAtOnce = Array.from({ length: 10 }, (_one, index) => (index % 2 ? create() : followUp()));
    expect(await outcomes(tenAtOnce)).toEqual({ added: 1, refused: 9 });
    expect(await live()).toBe(LIVE_ROUTINES_MAX);
    await create('other');
    expect(await live('other')).toBe(1);
  });

  it('makes an add wait for the one before it, so that two cannot take the last place', async () => {
    await fill(LIVE_ROUTINES_MAX - 1);
    const counted = gate();
    const goOn = gate();
    // The first add stops between its count and its commit: there, no other connection sees what it added.
    const db = h.db as NodePgDatabase;
    h.db = {
      transaction: (run: Parameters<NodePgDatabase['transaction']>[0]) =>
        db.transaction(async (tx) => {
          const added = await run(tx);
          counted.open();
          await goOn.opened;
          return added;
        }),
    };
    const first = addWithinRoutineLimit({
      workspaceId: 'acme',
      add: async (tx) => {
        await (tx as unknown as NodePgDatabase).execute(
          sql`insert into madison_chat_routines (id, workspace_id, name, prompt, user_email, created_at, updated_at) values (${'b'.repeat(24)}, 'acme', 'first', 'p', 'mia@example.com', now(), now())`,
        );
        return true;
      },
    });
    h.db = db;
    await counted.opened;
    let ended = false;
    const second = create().finally(() => (ended = true));
    const both = outcomes([first, second]);
    // The first add goes on when the second one waits for the lock. With no lock the second one ends here, and both are in.
    const secondEndedOrWaits = vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        "select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'",
      );
      expect(ended || rowCount === 1).toBe(true);
    }, 4_000);
    // Always opened: a first add that stays open would hold its lock and its connection for the tests after this one.
    await secondEndedOrWaits.finally(goOn.open);
    expect(await both).toEqual({ added: 1, refused: 1 });
    expect(await live()).toBe(LIVE_ROUTINES_MAX);
  });

  it('counts a routine that comes back from Deleted', async () => {
    const { id: routineId } = await create();
    expect(await removeChatRoutine({ workspaceId: 'acme', routineId })).toBe(true);
    await fill(LIVE_ROUTINES_MAX);
    await expect(restoreDeletedChatRoutine({ workspaceId: 'acme', routineId })).rejects.toMatchObject({ status: 409 });
    expect(await live()).toBe(LIVE_ROUTINES_MAX);
    await pool.query("delete from madison_chat_routines where name = 'r1'");
    expect(await restoreDeletedChatRoutine({ workspaceId: 'acme', routineId })).toBe(true);
  });

  it('adds nothing while Deleted is full, and a delete still works', async () => {
    const { id: routineId } = await create();
    await fill(DELETED_ROUTINES_MAX - 1);
    await pool.query("update madison_chat_routines set deleted_at = now(), enabled = false where name <> 'Weekly CPA'");
    await create();
    expect(await removeChatRoutine({ workspaceId: 'acme', routineId })).toBe(true);
    await expect(create()).rejects.toMatchObject({ status: 409 });
    expect(await live()).toBe(1);
    // One more in Deleted than the limit: a delete always works, and so does the way back.
    await pool.query('update madison_chat_routines set deleted_at = now(), enabled = false where deleted_at is null');
    expect(await restoreDeletedChatRoutine({ workspaceId: 'acme', routineId })).toBe(true);
  });

  it('does not count a follow-up that ran, and lets nobody make a routine of it', async () => {
    const followup = await followUp();
    await pool.query("update madison_chat_routines set enabled = false, next_run_at = null where kind = 'followup'");
    await fill(LIVE_ROUTINES_MAX - 1);
    await create();
    expect(await updateChatRoutine({ workspaceId: 'acme', routineId: followup!.id, draft, editor: 'mia@example.com' })).toBeNull();
    expect(await live()).toBe(LIVE_ROUTINES_MAX);
  });

  it('gives the due routines in pages, each one once', async () => {
    await fill(25);
    // Some at the same time: the id decides then.
    await pool.query(
      "update madison_chat_routines set next_run_at = timestamp '2026-12-01 08:00' + (length(name) || ' minutes')::interval",
    );
    const db = h.db as NodePgDatabase as never;
    const now = new Date('2026-12-02T00:00:00Z');
    const ids: string[] = [];
    let page: Awaited<ReturnType<typeof listDueChatRoutines>> = [];
    do {
      const last = page.at(-1);
      const after = last && { id: last.id, nextRunAt: last.nextRunAt! };
      page = await listDueChatRoutines(db, { workspaceId: 'acme', now, after, limit: 10 });
      ids.push(...page.map(({ id }) => id));
    } while (page.length === 10);
    expect([ids.length, new Set(ids).size]).toEqual([25, 25]);
    expect(await hasDueChatRoutine(db, { workspaceId: 'acme', now })).toBe(true);
    expect(await hasDueChatRoutine(db, { workspaceId: 'other', now })).toBe(false);
  });
});
