import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The rows of the daily purge on a real Postgres engine with the real migrations, through core's own `withWorkspace` and a login that
// row-level security holds, as the scheduler's login is.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, ...rest } = typeof config === 'string' ? { text: config } : config;
    const { rows, affectedRows } = await h.client.query(text, values ?? (rest as { values?: unknown[] }).values ?? [], { rowMode });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  const connection = { query, release: () => {}, on: () => connection };
  class Pool {
    query = query;
    on = () => this;
    connect = async () => connection;
  }
  return { Pool, default: { Pool } };
});

import { withWorkspace } from '@madison/core/db/client';
import { tenantStatements } from '@madison/core/db/roles';
import { restorableSince } from '@madison/core/madison/config';
import { markChatSessionDeleted, restoreChatSession } from '@madison/core/madison/repositories/chat.repository';
import { poolPurge, purgeDeleted } from './purge-deleted';

const CLOUD = { MADISON_MODE: 'cloud' };
const MIGRATIONS = fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url));
const id = (name: string) => name.padEnd(24, '0');

/** `days`: how long ago it was deleted; null: never, or it was restored. */
const ROWS: [workspace: string, name: string, days: number | null][] = [
  ['a', 'a-old', 31],
  ['a', 'a-new', 29],
  ['a', 'a-edge', 30],
  ['a', 'a-live', null],
  ['b', 'b-new', 29],
  ['b', 'b-live', null],
  ['gone', 'gone-old', 90],
];
const KEPT = ['a-edge', 'a-live', 'a-new', 'b-live', 'b-new', 'gone-old'];

/** What each table has, as the tables' owner sees it. */
async function names(table: string, column: string): Promise<string[]> {
  await h.client.exec('reset role');
  try {
    const { rows } = await h.client.query<{ name: string }>(`select ${column} as name from ${table} order by 1`);
    return rows.map(({ name }) => name.replace(/0+$/, ''));
  } finally {
    await h.client.exec('set role madison_app');
  }
}
const all = async () => ({
  chats: await names('madison_chat_sessions', 'id'),
  events: await names('madison_chat_events', 'session_id'),
  reports: await names('madison_chat_reports', 'session_id'),
  routines: await names('madison_chat_routines', 'id'),
});

const purged: string[] = [];
const logger = { info: vi.fn(), warn: vi.fn() };
const ports = poolPurge(
  CLOUD,
  { list: async () => ({ objects: [], truncated: false }) },
  () => ({
    purgeChat: async (workspaceId, chatId) => (purged.push(`${workspaceId} ${chatId.replace(/0+$/, '')}`), { ok: true }),
    savedHomes: async () => {
      throw new Error('no copies here');
    },
    deleteOldHomes: async () => {
      throw new Error('no old copies here');
    },
  }),
  logger,
);

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
}, 60_000);

/** A chat, with an event and a report, and a routine of the same name. As the tables' owner. */
async function insert(workspace: string, name: string, days: number | null, unit = 'days') {
  const deleted = days === null ? 'null' : `(now() at time zone 'utc') - interval '${days} ${unit}'`;
  await h.client.exec(`
    insert into madison_chat_sessions (id, user_email, created_at, updated_at, deleted_at, workspace_id)
      values ('${id(name)}', 'p@example.com', now(), now(), ${deleted}, '${workspace}');
    insert into madison_chat_events (id, session_id, seq, type, payload, ts, created_at, workspace_id)
      values ('${id(`e-${name}`)}', '${id(name)}', 1, 'user.message', '{}', now(), now(), '${workspace}');
    insert into madison_chat_reports (id, session_id, title, blocks, created_by_email, workspace_id)
      values ('${id(`r-${name}`)}', '${id(name)}', 't', '[]', 'p@example.com', '${workspace}');
    insert into madison_chat_routines (id, name, prompt, user_email, created_at, updated_at, deleted_at, workspace_id, kind, enabled, schedule, thread)
      values ('${id(name)}', 'n', 'p', 'p@example.com', now(), now(), ${deleted}, '${workspace}', 'routine', false, '{}', 'new');`);
}

beforeEach(async () => {
  purged.length = 0;
  vi.clearAllMocks();
  await h.client.exec(`reset role; delete from madison_chat_events; delete from madison_chat_sessions; delete from madison_chat_routines;
    delete from madison_workspaces;
    insert into madison_workspaces (id, name, slug, status, created_at, updated_at)
      select w, w, w, case when w = 'gone' then 'deleting' else 'active' end, now(), now() from unnest(array['a', 'b', 'gone']) w;`);
  for (const row of ROWS) await insert(...row);
  await h.client.exec('set role madison_app');
});

it('only counts without the setting: every row stays', async () => {
  const before = await all();
  expect(await purgeDeleted(ports, false)).toEqual({ chats: 1, routines: 1, kept: 0, failed: 0, left: 0 });
  expect(await all()).toEqual(before);
  expect(purged).toEqual([]);
  expect(logger.info).toHaveBeenCalledWith('Would purge deleted chats and routines', { workspaceId: 'a', chats: 1, routines: 1 });
});

it('takes the chat and the routine deleted 31 days ago with their events and reports, and nothing else of any workspace', async () => {
  expect((await all()).chats).toEqual([...KEPT, 'a-old'].sort());
  expect(await purgeDeleted(ports, true)).toEqual({ chats: 1, routines: 1, kept: 0, failed: 0, left: 0 });
  expect(purged).toEqual(['a a-old']);
  expect(await all()).toEqual({ chats: KEPT, events: KEPT, reports: KEPT, routines: KEPT });
  // The next day finds nothing more.
  expect(await purgeDeleted(ports, true)).toEqual({ chats: 0, routines: 0, kept: 0, failed: 0, left: 0 });
});

it('takes each chat in its own workspace, from 30 days and an hour on', async () => {
  await h.client.exec('reset role');
  await insert('b', 'b-old', 40);
  await insert('b', 'b-before', 30 * 24 * 60 + 58, 'minutes');
  await insert('b', 'b-after', 30 * 24 * 60 + 62, 'minutes');
  await h.client.exec('set role madison_app');
  expect(await purgeDeleted(ports, true)).toMatchObject({ chats: 3, routines: 3, failed: 0 });
  expect([...purged].sort()).toEqual(['a a-old', 'b b-after', 'b b-old']);
  const kept = [...KEPT, 'b-before'].sort();
  expect(await all()).toEqual({ chats: kept, events: kept, reports: kept, routines: kept });
});

it('a chat that was restored counts its 30 days from its last delete', async () => {
  await h.client.exec(`reset role; update madison_chat_sessions set deleted_at = null where id = '${id('a-old')}';
    update madison_chat_routines set deleted_at = null where id = '${id('a-old')}'; set role madison_app;`);
  expect(await purgeDeleted(ports, true)).toMatchObject({ chats: 0, routines: 0 });
  const again = await withWorkspace(
    'a',
    (db) => markChatSessionDeleted(db, { workspaceId: 'a', sessionId: id('a-old'), now: new Date() }),
    CLOUD,
  );
  expect(again).toBe(true);
  expect(await purgeDeleted(ports, true)).toMatchObject({ chats: 0 });
  expect((await all()).chats).toContain('a-old');
});

it('a follow-up goes with its chat; a live routine of that chat and the follow-up of another chat stay', async () => {
  await h.client.exec('reset role');
  for (const [name, kind, chat] of [
    ['f-old', 'followup', 'a-old'],
    ['f-live', 'followup', 'a-live'],
    ['r-live', 'routine', 'a-old'],
  ] as const)
    await h.client.exec(`insert into madison_chat_routines
      (id, name, prompt, user_email, created_at, updated_at, workspace_id, kind, enabled, schedule, thread, thread_session_id)
      values ('${id(name)}', 'n', 'p', 'p@example.com', now(), now(), 'a', '${kind}', true, '{}', 'same', '${id(chat)}');`);
  await h.client.exec('set role madison_app');
  expect(await purgeDeleted(ports, true)).toMatchObject({ chats: 1, failed: 0 });
  expect((await all()).routines).toEqual([...KEPT, 'f-live', 'r-live'].sort());
});

// Of a late restore only the rows are kept: the object has given up its part before. The hour past the 30 days keeps the two apart.
it('never takes a chat that a person restored, nor the rows of one restored after the list was read', async () => {
  const restore = (name: string) =>
    withWorkspace(
      'a',
      (db) => restoreChatSession(db, { workspaceId: 'a', sessionId: id(name), since: restorableSince(new Date()) }),
      CLOUD,
    );
  expect(await restore('a-new')).toBe(true);
  // Past its 30 days no restore starts any more.
  expect(await restore('a-old')).toBe(false);
  const late = {
    ...ports,
    purgeChat: async () => {
      await h.client.exec(
        `reset role; update madison_chat_sessions set deleted_at = null where id = '${id('a-old')}'; set role madison_app;`,
      );
      return { ok: true as const };
    },
  };
  expect(await purgeDeleted(late, true)).toMatchObject({ chats: 0, kept: 1 });
  expect((await all()).chats).toEqual([...KEPT, 'a-old'].sort());
  expect((await all()).events).toContain('a-old');
});

it('reads the clock of the database', async () => {
  const { rows } = await h.client.query<{ now: Date }>('select now() as now');
  expect(Math.abs((await ports.now()).getTime() - rows[0]!.now.getTime())).toBeLessThan(60_000);
});
