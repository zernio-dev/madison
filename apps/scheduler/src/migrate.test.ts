import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeMigrationError, migrateDatabase } from '@madison/core/db/migrate';
import { findOwnRuleIds, isMissingTable } from '@madison/core/madison/repositories/own-rules.repository';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;
const journal = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/core/drizzle/meta/_journal.json', import.meta.url).href), 'utf8'),
) as { entries: Array<{ tag: string; when: number }> };

describe('migrateDatabase', () => {
  it("refuses to touch a database without the local start's flag", async () => {
    const DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
    await expect(migrateDatabase({ DATABASE_URL })).rejects.toThrow(/MADISON_MIGRATE_ON_START/);
    await expect(migrateDatabase({ DATABASE_URL, MADISON_MIGRATE_ON_START: 'true' })).rejects.toThrow(/MADISON_MIGRATE_ON_START/);
    await expect(migrateDatabase({ MADISON_MIGRATE_ON_START: '1' })).rejects.toThrow(/DATABASE_URL/);
  });
});

describe('describeMigrationError', () => {
  it('gives the reason behind a failed query and behind a refused connection', () => {
    expect(describeMigrationError(new Error('Failed query: CREATE TABLE "x"', { cause: new Error('relation "x" already exists') }))).toBe(
      'Failed query: CREATE TABLE "x"\nCaused by: relation "x" already exists',
    );
    expect(
      describeMigrationError(
        new AggregateError([new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')]),
      ),
    ).toBe('connect ECONNREFUSED ::1:5432\nCaused by: connect ECONNREFUSED 127.0.0.1:5432');
  });
});

describe.skipIf(!SERVER_URL && !process.env.CI)('migrateDatabase on an empty Postgres', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const urlOf = (database: string) => Object.assign(new URL(SERVER_URL!), { pathname: `/${database}` }).href;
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
  const start = () => migrateDatabase({ DATABASE_URL: urlOf(name), MADISON_MIGRATE_ON_START: '1' });

  beforeAll(() => onServer(`CREATE DATABASE ${name}`));
  afterAll(() => onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));

  it('applies every migration once, in order, even when two starts run together', async () => {
    await Promise.all([start(), start()]);
    const applied = await read('select created_at from drizzle.__drizzle_migrations order by id');
    expect(journal.entries.slice(0, 6).map((entry) => entry.tag.slice(0, 4))).toEqual(['0000', '0001', '0002', '0003', '0004', '0005']);
    expect(applied.map((row) => Number(row.created_at))).toEqual(journal.entries.map((entry) => entry.when));
  });

  it('leaves the tables of the first and the last of them, and a later start changes nothing', async () => {
    await start();
    const tables = (await read(`select table_name from information_schema.tables where table_schema = 'public'`)).map(
      (row) => row.table_name,
    );
    expect(tables).toEqual(
      expect.arrayContaining(['madison_sweeps', 'madison_chat_routines', 'madison_agent_approvals', 'madison_auth_sessions']),
    );
    expect(await read('select 1 from drizzle.__drizzle_migrations')).toHaveLength(journal.entries.length);
  });

  it('tells a missing madison_own_rules table from any other failure, so a sweep can run before that migration', async () => {
    await start();
    const find = () =>
      withPgDb({ connectionString: urlOf(name), applicationName: 'madison-test' }, (db) =>
        findOwnRuleIds(db, { workspaceId: 'w', customerId: 'c' }),
      );
    expect(await find()).toBeNull();
    await read('drop table madison_own_rules');
    expect(isMissingTable(await find().catch((error: unknown) => error))).toBe(true);
    expect(isMissingTable(await read('select nothing from madison_sweeps').catch((error: unknown) => error))).toBe(false);
  });
});

describe.skipIf(!SERVER_URL && !process.env.CI)('the newest migration on a database that an older Madison filled', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const urlOf = (database: string) => Object.assign(new URL(SERVER_URL!), { pathname: `/${database}` }).href;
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
  // drizzle/ without its newest migration: the schema of the Madison before it. Made in beforeAll, which a skipped suite does not run.
  let older = '';

  beforeAll(async () => {
    older = mkdtempSync(join(tmpdir(), 'madison-older-drizzle-'));
    const source = fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url).href);
    cpSync(source, older, { recursive: true });
    writeFileSync(join(older, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, -1) }));
    await onServer(`CREATE DATABASE ${name}`);
  });
  afterAll(async () => {
    await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    if (older) rmSync(older, { recursive: true, force: true });
  });

  it('keeps every row, and the next start changes nothing', async () => {
    const settings = { DATABASE_URL: urlOf(name), MADISON_MIGRATE_ON_START: '1' };
    await migrateDatabase(settings, older);
    await read(
      `insert into madison_state (customer_id, change_event_cursor, created_at, updated_at, workspace_id) values ('c1', 'cursor', now(), now(), 'old-bikes')`,
    );
    await read(
      `insert into madison_secrets (name, sealed, last4, created_at, updated_at, workspace_id) values ('zernio-api-key', 'v1.a.b.c', 'abcd', now(), now(), 'old-bikes')`,
    );
    const before = { state: await read('select * from madison_state'), secrets: await read('select * from madison_secrets') };

    expect(await migrateDatabase(settings)).toEqual({ applied: 1, total: journal.entries.length, unknown: 0 });
    expect(await migrateDatabase(settings)).toEqual({ applied: 0, total: journal.entries.length, unknown: 0 });

    expect(await read('select * from madison_state')).toEqual(before.state);
    expect(await read('select * from madison_secrets')).toEqual(before.secrets);
    expect(await read('select 1 from drizzle.__drizzle_migrations')).toHaveLength(journal.entries.length);
  });
});

describe.skipIf(!SERVER_URL && !process.env.CI)('a migration that is older than the newest one in the database', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const onServer = async (statement: string) => {
    const client = new Client({ connectionString: SERVER_URL });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  let folder = '';

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'madison-skipped-drizzle-'));
    mkdirSync(join(folder, 'meta'));
    await onServer(`CREATE DATABASE ${name}`);
  });
  afterAll(async () => {
    await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  it('fails the start: drizzle skips it without a word', async () => {
    const settings = {
      DATABASE_URL: Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href,
      MADISON_MIGRATE_ON_START: '1',
    };
    const write = (entries: { tag: string; when: number }[]) => {
      for (const { tag } of entries) writeFileSync(join(folder, `${tag}.sql`), `CREATE TABLE "${tag}" (id text);`);
      writeFileSync(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'postgresql',
          entries: entries.map((e, idx) => ({ ...e, idx, version: '7', breakpoints: true })),
        }),
      );
    };
    write([
      { tag: '0000_first', when: 100 },
      { tag: '0001_future', when: 300 },
    ]);
    expect(await migrateDatabase(settings, folder)).toEqual({ applied: 2, total: 2, unknown: 0 });
    write([
      { tag: '0000_first', when: 100 },
      { tag: '0001_future', when: 300 },
      { tag: '0002_skipped', when: 200 },
    ]);
    await expect(migrateDatabase(settings, folder)).rejects.toThrow(/^Migrations skipped: number 2 .* Nothing was changed\./);
    // Also with a newer one behind it: that one must not go in alone.
    write([
      { tag: '0000_first', when: 100 },
      { tag: '0001_future', when: 300 },
      { tag: '0002_skipped', when: 200 },
      { tag: '0003_next', when: 500 },
    ]);
    await expect(migrateDatabase(settings, folder)).rejects.toThrow(/^Migrations skipped: number 2 /);
    // Its time is later now. This would be refused if 0003 had gone in above.
    write([
      { tag: '0000_first', when: 100 },
      { tag: '0001_future', when: 300 },
      { tag: '0002_skipped', when: 400 },
    ]);
    // A run that may not bring a new one stops, and leaves it for a run that may.
    await expect(migrateDatabase(settings, folder, { noNew: true })).rejects.toThrow(/^Nothing was changed: 1 migrations/);
    expect(await migrateDatabase(settings, folder)).toEqual({ applied: 1, total: 3, unknown: 0 });
    expect(await migrateDatabase(settings, folder, { noNew: true })).toEqual({ applied: 0, total: 3, unknown: 0 });
    // An older version on this database, as after a way back: it changes nothing, and counts what it does not know.
    write([{ tag: '0000_first', when: 100 }]);
    expect(await migrateDatabase(settings, folder)).toEqual({ applied: 0, total: 1, unknown: 2 });
  });
});
