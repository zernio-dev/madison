import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { tenantStatements } from '@madison/core/db/roles';

// The opening statement of core's client.ts, as it is sent, on the real migrations and with a login that row-level security
// holds: only the status `deleting` refuses a workspace.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite, sent: 0 }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    h.sent += 1;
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

import { getDb, waitForOpenWork, withRequestWorkspace, withWorkspace } from '@madison/core/db/client';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';

const cloud = { MADISON_MODE: 'cloud' };
const MIGRATIONS = fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url));

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  h.client = new PGlite();
  const db = drizzle(h.client, { casing: 'snake_case' });
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
  for (const status of ['active', 'suspended', 'deleting'])
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, status, created_at, updated_at) values (${status}, ${status}, ${status}, ${status}, now(), now())`,
    );
  await h.client.query('set role madison_app');
}, 60_000);

const inTransaction = (workspaceId: string) =>
  withWorkspace(workspaceId, async (db) => (await db.execute(sql`select 1 as one`)).rows, cloud);
const inRequest = (workspaceId: string) =>
  withRequestWorkspace(workspaceId, async () => (await getDb().execute(sql`select 1 as one`)).rows, cloud);

describe('a workspace that is being deleted', () => {
  it('is held by the work that is open in it, so that the delete can wait for that work; the delete itself holds nothing', async () => {
    const held = async () =>
      (await getDb().execute(sql`select mode from pg_locks where locktype = 'advisory' and granted`)).rows as { mode: string }[];
    expect(await withWorkspace('active', held, cloud)).toEqual([{ mode: 'ShareLock' }]);
    expect(await withWorkspace('active', held, cloud, { deleting: true })).toEqual([]);
    const waited = (db: Parameters<typeof waitForOpenWork>[0]) => waitForOpenWork(db, 'deleting').then(held);
    expect(await withWorkspace('deleting', waited, cloud, { deleting: true })).toEqual([{ mode: 'ExclusiveLock' }]);
  });

  it.each(['active', 'suspended', 'missing'])('opens one that is %s', async (workspaceId) => {
    expect(await inTransaction(workspaceId)).toEqual([{ one: 1 }]);
    expect(await inRequest(workspaceId)).toEqual([{ one: 1 }]);
  });

  it('refuses it in a transaction and in each statement of a request, and opens it for the delete', async () => {
    for (const open of [inTransaction, inRequest])
      expect(isWorkspaceDeleted(await open('deleting').catch((error: unknown) => error))).toBe(true);
    expect(await withWorkspace('deleting', async () => 'open', cloud, { deleting: true })).toBe('open');
  });

  it('asks in the statement that sets the workspace: four in all, begin and commit included', async () => {
    h.sent = 0;
    await inRequest('active');
    expect(h.sent).toBe(4);
    h.sent = 0;
    await inTransaction('active');
    expect(h.sent).toBe(4);
  });

  it('asks nothing in a self-hosted install, which has no such table row', async () => {
    h.sent = 0;
    expect(await withWorkspace('deleting', async () => 'open', {})).toBe('open');
    expect(await withRequestWorkspace('deleting', async () => 'open', {})).toBe('open');
    expect(h.sent).toBe(0);
  });
});
