import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { finishSweep, insertRunningSweep } from '@madison/core/madison/repositories/sweeps.repository';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;
const MIGRATIONS = fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url).href);
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
const LOCK_MIGRATION = journal.entries.findIndex((entry) => entry.tag.endsWith('_sweep-running-lock'));

describe.skipIf(!SERVER_URL && !process.env.CI)('the sweep lock on Postgres', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const urlOf = (database: string) => Object.assign(new URL(SERVER_URL!), { pathname: `/${database}` }).href;
  const settings = () => ({ DATABASE_URL: urlOf(name), MADISON_MIGRATE_ON_START: '1' });
  const onServer = async (statement: string) => {
    const client = new Client({ connectionString: SERVER_URL });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  const read = async (statement: string) =>
    withPgDb({ connectionString: urlOf(name), applicationName: 'madison-test' }, async (db) => (await db.execute(statement)).rows);
  const running = (id: string, startedAt: string, kind = 'hourly', customerId = 'c1') =>
    read(
      `insert into madison_sweeps (id, kind, trigger, customer_id, started_at, status, created_at, updated_at, workspace_id)
       values ('${id.padEnd(24, '0')}', '${kind}', 'cron', '${customerId}', '${startedAt}', 'running', now(), now(), 'w1')`,
    );
  // drizzle/ up to the migration before the lock: a database where two sweeps of a kind could run at once.
  let older = '';

  beforeAll(async () => {
    expect(LOCK_MIGRATION).toBeGreaterThan(0);
    older = mkdtempSync(join(tmpdir(), 'madison-before-lock-'));
    cpSync(MIGRATIONS, older, { recursive: true });
    writeFileSync(join(older, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, LOCK_MIGRATION) }));
    await onServer(`CREATE DATABASE ${name}`);
  });
  afterAll(async () => {
    await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    if (older) rmSync(older, { recursive: true, force: true });
  });

  it('closes every running sweep but the newest of its kind and account before it makes the index', async () => {
    await migrateDatabase(settings(), older);
    await running('a', '2026-12-01 10:00');
    await running('b', '2026-12-01 11:00');
    await running('c', '2026-12-01 09:00');
    await running('d', '2026-12-01 09:00', 'daily');
    await running('e', '2026-12-01 09:00', 'hourly', 'c2');
    // Before the index, the insert falls back to a read and then an insert.
    const before = { workspaceId: 'before', kind: 'hourly' as const, trigger: 'cron' as const, customerId: 'c1', startedAt: new Date() };
    await withPgDb({ connectionString: urlOf(name), applicationName: 'madison-test' }, async (db) => {
      const id = await insertRunningSweep(db, before);
      expect(id).toHaveLength(24);
      expect(await insertRunningSweep(db, before)).toBeNull();
      await finishSweep(db, {
        workspaceId: 'before',
        sweepId: id!,
        status: 'ok',
        finishedAt: new Date(),
        summary: null,
        report: null,
        error: null,
      });
    });

    await migrateDatabase(settings());

    const rows = await read(
      `select left(id, 1) as id, status, error, finished_at is not null as finished from madison_sweeps where workspace_id = 'w1' order by id`,
    );
    expect(rows).toEqual([
      { id: 'a', status: 'failed', error: 'abandoned: a second running sweep of its kind', finished: true },
      { id: 'b', status: 'running', error: null, finished: false },
      { id: 'c', status: 'failed', error: 'abandoned: a second running sweep of its kind', finished: true },
      { id: 'd', status: 'running', error: null, finished: false },
      { id: 'e', status: 'running', error: null, finished: false },
    ]);
  });

  it('gives the lock to exactly one of many callers at the same time, each on its own connection', async () => {
    const scope = { workspaceId: 'race', kind: 'hourly' as const, trigger: 'cron' as const, customerId: 'c1', startedAt: new Date() };
    const ids = await Promise.all(
      Array.from({ length: 8 }, () =>
        withPgDb({ connectionString: urlOf(name), applicationName: 'madison-test' }, (db) => insertRunningSweep(db, scope)),
      ),
    );
    const won = ids.filter((id): id is string => id !== null);
    expect(won).toHaveLength(1);
    expect(await read(`select id from madison_sweeps where workspace_id = 'race' and status = 'running'`)).toEqual([{ id: won[0] }]);

    // Another kind, account or workspace has a lock of its own.
    await withPgDb({ connectionString: urlOf(name), applicationName: 'madison-test' }, async (db) => {
      expect(await insertRunningSweep(db, { ...scope, kind: 'daily' })).not.toBeNull();
      expect(await insertRunningSweep(db, { ...scope, customerId: 'c2' })).not.toBeNull();
      expect(await insertRunningSweep(db, { ...scope, workspaceId: 'race-2' })).not.toBeNull();

      // A finished sweep frees the lock, once.
      await finishSweep(db, {
        workspaceId: 'race',
        sweepId: won[0],
        status: 'ok',
        finishedAt: new Date(),
        summary: null,
        report: null,
        error: null,
      });
      expect(await insertRunningSweep(db, scope)).not.toBeNull();
      expect(await insertRunningSweep(db, scope)).toBeNull();
    });
  });
});
