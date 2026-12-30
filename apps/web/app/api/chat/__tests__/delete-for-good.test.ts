import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// "Delete forever" in Deleted, on the real routes and the real migrations, by a login that row-level security holds, as the hosted
// app's login is: who may, and that only a chat or a routine in Deleted goes.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite, requireStaffApi: vi.fn() }));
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
vi.mock('@/libs/auth', () => ({
  requireStaffApi: h.requireStaffApi,
  staffWorkspaceId: ({ workspaceId }: { workspaceId: string }) => workspaceId,
}));

import { tenantStatements } from '@madison/core/db/roles';
import { setCloudChatObjects } from '@madison/core/madison/chat/agent-backend';
import type { WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import { DELETE as deleteRoutine } from '../routines/[id]/route';
import { GET as deletedRoutines } from '../routines/deleted/route';
import { DELETE as deleteSession } from '../sessions/[id]/route';
import { GET as deletedSessions } from '../sessions/deleted/route';

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const BASE = 'https://cloud.madison.test/api/chat';
const IDS = { gone: 'a'.repeat(24), live: 'b'.repeat(24) };
type Name = keyof typeof IDS;
const nameOf = (id: string) => Object.entries(IDS).find(([, value]) => value === id)?.[0] ?? id;
type Kind = 'sessions' | 'routines';

/** Asked to delete the chat's own data in the workspace's object. */
const purgeChat = vi.fn();
const as = (name: 'owner' | 'maker' | 'member' | 'other', workspaceId = name === 'other' ? 'b' : 'a') =>
  h.requireStaffApi.mockResolvedValue({ userId: `u-${name}`, email: `${name}@example.com`, name, image: null, workspaceId });
const purge = async (kind: Kind, name: Name) => {
  const url = `${BASE}/${kind}/${IDS[name]}?permanent=true`;
  const request = new NextRequest(url, { method: 'DELETE', headers: { host: 'cloud.madison.test', origin: 'https://cloud.madison.test' } });
  const segment = { params: Promise.resolve({ id: IDS[name] }) };
  return (await (kind === 'sessions' ? deleteSession : deleteRoutine)(request, segment)).status;
};
const buttons = async (kind: Kind) => {
  const answer = await (kind === 'sessions' ? deletedSessions : deletedRoutines)();
  const { items } = (await answer.json()) as { items: { id: string; canPurge: boolean }[] };
  return Object.fromEntries(items.map((item) => [nameOf(item.id), item.canPurge]));
};
/** What is left, as the tables' owner sees it. */
async function left(kind: Kind): Promise<string[]> {
  await h.client.exec('reset role');
  const { rows } = await h.client.query<{ id: string }>(`select id from madison_chat_${kind} order by id`);
  await h.client.exec('set role madison_app');
  return rows.map((row) => nameOf(row.id));
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', 'zernio');
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
  await h.client.exec(`
    insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      select 'u-' || n, n, n || '@example.com', true, now(), now() from unnest(array['owner', 'maker', 'member', 'other']) n;
    insert into madison_workspaces (id, name, slug, status, created_at, updated_at)
      select w, w, w, 'active', now(), now() from unnest(array['a', 'b']) w;
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values
      ('m-1', 'a', 'u-owner', 'owner', now(), now()), ('m-2', 'a', 'u-maker', 'member', now(), now()),
      ('m-3', 'a', 'u-member', 'member', now(), now()), ('m-4', 'b', 'u-other', 'owner', now(), now());
    -- Their set-up is finished: before that, no chat route changes anything.
    insert into madison_state (customer_id, created_at, updated_at, workspace_id)
      select 'install:setup-done', now(), now(), w from unnest(array['a', 'b']) w;`);
  setCloudChatObjects(() => ({ purgeChat }) as unknown as WorkspaceChatObject);
}, 60_000);
afterAll(() => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  purgeChat.mockReset().mockResolvedValue({ ok: true });
  const rows: [Name, string, string][] = [
    // The address as another sign-in wrote it.
    ['gone', 'Maker@Example.com', 'now()'],
    ['live', 'maker@example.com', 'null'],
  ];
  await h.client.exec('reset role; delete from madison_chat_sessions; delete from madison_chat_routines;');
  for (const [name, email, deleted] of rows)
    await h.client.exec(`
      insert into madison_chat_sessions (id, user_email, created_at, updated_at, deleted_at, workspace_id)
        values ('${IDS[name]}', '${email}', now(), now(), ${deleted}, 'a');
      insert into madison_chat_routines (id, name, prompt, user_email, created_at, updated_at, deleted_at, workspace_id, kind, enabled, schedule, thread)
        values ('${IDS[name]}', 'n', 'p', '${email}', now(), now(), ${deleted}, 'a', 'routine', false, null, 'new');`);
  await h.client.exec('set role madison_app');
});

describe.each(['sessions', 'routines'] as const)('delete for good: %s', (kind) => {
  it.each(['maker', 'owner'] as const)('the %s sees the button, and deletes one in Deleted', async (who) => {
    as(who);
    expect(await buttons(kind)).toEqual({ gone: true });
    expect(await purge(kind, 'gone')).toBe(200);
    expect(await left(kind)).toEqual(['live']);
    if (kind === 'sessions') expect(purgeChat).toHaveBeenCalledExactlyOnceWith('a', IDS.gone);
  });

  it('another member sees it with no button, and is refused before anything goes', async () => {
    as('member');
    expect(await buttons(kind)).toEqual({ gone: false });
    expect(await purge(kind, 'gone')).toBe(403);
    expect(purgeChat).not.toHaveBeenCalled();
    expect(await left(kind)).toEqual(['gone', 'live']);
  });

  it('with no answer about the role, only the person themselves has the button, and nobody deletes', async () => {
    await h.client.exec('reset role; alter table madison_members rename to members_away; set role madison_app;');
    try {
      as('owner');
      expect(await buttons(kind)).toEqual({ gone: false });
      expect(await purge(kind, 'gone')).toBe(500);
      expect(purgeChat).not.toHaveBeenCalled();
      expect(await left(kind)).toEqual(['gone', 'live']);
      as('maker');
      expect(await buttons(kind)).toEqual({ gone: true });
      // Their level is not known: they may only view now, for all that Madison knows.
      expect(await purge(kind, 'gone')).toBe(500);
      expect(await left(kind)).toEqual(['gone', 'live']);
    } finally {
      await h.client.exec('reset role; alter table members_away rename to madison_members; set role madison_app;');
    }
  });

  it('one that is not in Deleted stays, for everyone', async () => {
    for (const who of ['maker', 'owner', 'member'] as const) {
      as(who);
      expect(await purge(kind, 'live')).toBe(404);
    }
    expect(purgeChat).not.toHaveBeenCalled();
    expect(await left(kind)).toEqual(['gone', 'live']);
  });

  it('the owner of another workspace finds nothing', async () => {
    as('other');
    expect(await buttons(kind)).toEqual({});
    expect(await purge(kind, 'gone')).toBe(404);
    expect(purgeChat).not.toHaveBeenCalled();
    expect(await left(kind)).toEqual(['gone', 'live']);
  });
});

it('a chat that is restored while its data is deleted keeps its row', async () => {
  as('maker');
  purgeChat.mockImplementation(async () => {
    await h.client.exec(`reset role; update madison_chat_sessions set deleted_at = null where id = '${IDS.gone}'; set role madison_app;`);
    return { ok: true };
  });
  expect(await purge('sessions', 'gone')).toBe(404);
  expect(await left('sessions')).toEqual(['gone', 'live']);
});
