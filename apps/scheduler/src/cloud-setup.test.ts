import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkAdoptDatabase,
  checkCloudDatabase,
  journalTimes,
  markStatements,
  migrationObjects,
  type AdoptCheck,
} from '@madison/core/db/cloud-setup';
import { migrateDatabase } from '@madison/core/db/migrate';
import { adoptChecksDue, adoptInTransaction, markAdoptChecked } from './cloud-adopt';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

// The guard of .github/workflows/cloud-db-setup.yml on a real Postgres, as main() of cloud-setup.ts runs it: in one
// transaction, as a login that is no superuser (as the cloud's `postgres` login is not), on a database it owns.

/**
 * Other test files make logins while these run: one made between the test's read of the host logins and the guard's
 * own read is a reader to the guard. A refusal that names only such logins (never `expected`) is read again, twice at
 * most.
 */
async function steady(read: () => Promise<AdoptCheck>, expected?: string): Promise<AdoptCheck> {
  for (let attempt = 1; ; attempt++) {
    const result = await read();
    const named = /^other logins can reach the tables \(([^)]*)\)/.exec(result.reason)?.[1]?.split(', ') ?? [];
    if (attempt === 3 || named.length === 0 || (expected !== undefined && named.includes(expected))) return result;
  }
}

describe.skipIf(!SERVER_URL && !process.env.CI)('cloud-setup.ts on a Postgres', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const login = `madison_setup_${suffix}`;
  const database = `madison_test_setup_${suffix}`;
  const other = `madison_test_other_${suffix}`;
  const url = Object.assign(new URL(SERVER_URL ?? 'postgres://x@127.0.0.1/x'), {
    username: login,
    password: 'setup-test',
    pathname: `/${database}`,
  }).href;
  const as = async <T>(connectionString: string, run: (client: Client) => Promise<T>): Promise<T> => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  };
  const onServer = (statement: string) => as(SERVER_URL!, (client) => client.query(statement));
  const onDatabase = (statement: string) => as(url, (client) => client.query(statement));
  /** check (and with `mark`, mark) in one transaction, as main() does. */
  const guard = (setupId: string, { mark = false, roles = ['madison_web_not_here'] } = {}) =>
    as(url, async (client) => {
      await client.query('BEGIN');
      try {
        const result = await checkCloudDatabase(
          (text, values) => client.query(text, values),
          (name) => client.escapeIdentifier(name),
          setupId,
          roles,
        );
        if (result.ok && mark) for (const { text, values } of markStatements(setupId)) await client.query(text, values);
        await client.query(result.ok && mark ? 'COMMIT' : 'ROLLBACK');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

  beforeAll(async () => {
    await onServer(`CREATE ROLE ${login} LOGIN PASSWORD 'setup-test'`);
    await onServer(`CREATE DATABASE ${database} OWNER ${login}`);
  });
  afterAll(async () => {
    await onServer(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`);
    await onServer(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await onServer(`DROP ROLE IF EXISTS ${login}`);
  });

  it('lets the empty database pass and marks it; its own later runs pass with rows in it', async () => {
    expect(await guard('production')).toEqual({ ok: true, reason: 'no tables', counts: {} });
    expect((await guard('production', { mark: true })).ok).toBe(true);
    await onDatabase('CREATE TABLE madison_state (id int); INSERT INTO madison_state VALUES (1)');
    expect(await guard('production', { roles: [login] })).toEqual({ ok: true, reason: 'marked by the setup production' });
  });

  it("refuses another setup's marker", async () => {
    expect((await guard('cloud')).ok).toBe(false);
  });

  it('refuses rows without the marker, in public or any other schema, and counts them', async () => {
    await onDatabase('DROP TABLE madison_cloud_setup');
    expect(await guard('production')).toEqual({
      ok: false,
      reason: '1 tables hold rows and there is no setup marker: this is not a new database',
      counts: { 'public.madison_state': 1 },
    });
    await onDatabase(
      'DELETE FROM madison_state; CREATE SCHEMA app; CREATE TABLE app.accounts (id int); INSERT INTO app.accounts VALUES (1)',
    );
    expect((await guard('production')).counts).toEqual({ 'app.accounts': 1, 'public.madison_state': 0 });
    await onDatabase('DROP SCHEMA app CASCADE');
    expect((await guard('production')).ok).toBe(true);
  });

  it('refuses a table whose rows row-level security would hide: the count fails instead of reading as empty', async () => {
    await onDatabase(
      'INSERT INTO madison_state VALUES (2); ALTER TABLE madison_state ENABLE ROW LEVEL SECURITY; ALTER TABLE madison_state FORCE ROW LEVEL SECURITY',
    );
    await expect(guard('production')).rejects.toThrow(/row-level security/);
    await onDatabase('ALTER TABLE madison_state NO FORCE ROW LEVEL SECURITY; DELETE FROM madison_state');
  });

  it('refuses a server where a Madison login role exists, even with an empty database', async () => {
    expect(await guard('production', { roles: [login] })).toEqual({
      ok: false,
      reason: `the server already has the login roles ${login} and this database has no setup marker`,
    });
  });

  it('refuses a server with another database of this login, and writes no marker', async () => {
    await onServer(`CREATE DATABASE ${other} OWNER ${login}`);
    const result = await guard('production', { mark: true });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain(`other databases of this login (${other})`);
    const marker = await onDatabase(`select to_regclass('public.madison_cloud_setup') is not null as present`);
    expect(marker.rows).toEqual([{ present: false }]);
  });
});

// The adopt guard on a real Postgres, in one transaction as a login that is no superuser: an older install of one
// workspace, with drizzle's journal.
describe.skipIf(!SERVER_URL && !process.env.CI)('cloud-setup.ts adopt guard on a Postgres', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const login = `madison_adopt_${suffix}`;
  const database = `madison_test_adopt_${suffix}`;
  const url = Object.assign(new URL(SERVER_URL ?? 'postgres://x@127.0.0.1/x'), {
    username: login,
    password: 'adopt-test',
    pathname: `/${database}`,
  }).href;
  const run = async <T>(connectionString: string, body: (client: Client) => Promise<T>): Promise<T> => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      return await body(client);
    } finally {
      await client.end();
    }
  };
  const onDatabase = (statement: string) => run(url, (client) => client.query(statement));
  const JOURNAL = [1796139169041, 1796236571263, 1796894922159];
  const guard = (expectedRows: number) => steady(() => guardOnce(expectedRows));
  const guardOnce = (expectedRows: number) =>
    run(url, async (client) => {
      await client.query('BEGIN');
      try {
        // The CI server's other logins (its superuser, other tests' roles) count as the host's here.
        const { rows } = await client.query(`select rolname from pg_roles where rolcanlogin and rolname <> current_user`);
        return await checkAdoptDatabase(
          (text, values) => client.query(text, values),
          (name) => client.escapeIdentifier(name),
          {
            setupId: 'production',
            workspaceId: 'acme',
            expectedRows,
            journal: JOURNAL,
            roleNames: [`madison_web_not_here_${suffix}`],
            hostRoles: rows.map((row) => String(row.rolname)),
            migrationObjects: { functions: [], triggers: [] },
          },
        );
      } finally {
        await client.query('ROLLBACK');
      }
    });

  beforeAll(async () => {
    await run(SERVER_URL!, (client) => client.query(`CREATE ROLE ${login} LOGIN PASSWORD 'adopt-test'`));
    await run(SERVER_URL!, (client) => client.query(`CREATE DATABASE ${database} OWNER ${login}`));
    await onDatabase(`
      CREATE SCHEMA drizzle;
      CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('a', ${JOURNAL[0]}), ('b', ${JOURNAL[1]});
      CREATE TABLE madison_events (id int, workspace_id text NOT NULL);
      INSERT INTO madison_events VALUES (1, 'acme'), (2, 'acme'), (3, 'acme');
      CREATE TABLE madison_auth_users (id text);
      INSERT INTO madison_auth_users VALUES ('u1');
      CREATE TABLE madison_workspaces (id text PRIMARY KEY);`);
  });
  afterAll(async () => {
    await run(SERVER_URL!, (client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`));
    await run(SERVER_URL!, (client) => client.query(`DROP ROLE IF EXISTS ${login}`));
  });

  it('lets the install pass with its exact row count, and refuses any other count', async () => {
    expect(await guard(4)).toMatchObject({
      ok: true,
      reason: expect.stringMatching(/^3 tables, 4 rows, all of the workspace acme; 2 of 3 migrations applied/),
      counts: { 'public.madison_auth_users': 1, 'public.madison_events': 3, 'public.madison_workspaces': 0 },
    });
    expect((await guard(5)).ok).toBe(false);
  });

  it('refuses a row of another workspace, and a journal that is not the start of this one', async () => {
    await onDatabase(`INSERT INTO madison_events VALUES (4, 'other')`);
    expect((await guard(5)).reason).toBe('1 tables hold rows of another workspace than acme: public.madison_events');
    await onDatabase(`DELETE FROM madison_events WHERE workspace_id = 'other'`);
    await onDatabase(`UPDATE drizzle.__drizzle_migrations SET created_at = 1 WHERE hash = 'b'`);
    expect((await guard(4)).ok).toBe(false);
    await onDatabase(`UPDATE drizzle.__drizzle_migrations SET created_at = ${JOURNAL[1]} WHERE hash = 'b'`);
  });

  it('with the marker, passes only once the workspace and its audit row are there', async () => {
    for (const { text, values } of markStatements('production')) await run(url, (client) => client.query(text, values));
    expect((await guard(4)).ok).toBe(false);
    await onDatabase(`
      CREATE TABLE madison_audit (workspace_id text, action text);
      INSERT INTO madison_workspaces VALUES ('acme');
      INSERT INTO madison_audit VALUES ('acme', 'workspace.adopted');`);
    expect(await guard(4)).toEqual({
      ok: true,
      adopted: true,
      reason: 'marked by the setup production, and the workspace acme is adopted',
    });
  });
});

// The adopt guard before and after the real migrations: an install at an older journal, with one workspace's rows, passes
// with the same row count before and after the pending migrations, as the adopt mode checks it twice. A login that is
// no superuser owns the database and runs the migrations, as `postgres` does in the cloud.
describe.skipIf(!SERVER_URL && !process.env.CI)('the adopt guard around the real migrations', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const login = `madison_adoptm_${suffix}`;
  const reader = `madison_reader_${suffix}`;
  const database = `madison_test_adoptm_${suffix}`;
  const url = Object.assign(new URL(SERVER_URL ?? 'postgres://x@127.0.0.1/x'), {
    username: login,
    password: 'adopt-test',
    pathname: `/${database}`,
  }).href;
  const journal = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../packages/core/drizzle/meta/_journal.json', import.meta.url).href), 'utf8'),
  ) as { entries: unknown[] };
  const run = async <T>(connectionString: string, body: (client: Client) => Promise<T>): Promise<T> => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      return await body(client);
    } finally {
      await client.end();
    }
  };
  const onDatabase = (statement: string) => run(url, (client) => client.query(statement));
  // Every other login of the CI server counts as the host's, but the reader that one case makes.
  const guard = (expectedRows: number, extraHosts: string[] = []) => steady(() => guardOnce(expectedRows, extraHosts), reader);
  const guardOnce = (expectedRows: number, extraHosts: string[]) =>
    run(url, async (client) => {
      await client.query('BEGIN');
      try {
        const { rows } = await client.query(
          `select rolname from pg_roles where rolcanlogin and rolname <> current_user and rolname <> $1`,
          [reader],
        );
        rows.push(...extraHosts.map((rolname) => ({ rolname })));
        return await checkAdoptDatabase(
          (text, values) => client.query(text, values),
          (name) => client.escapeIdentifier(name),
          {
            setupId: 'production',
            workspaceId: 'acme',
            expectedRows,
            journal: journalTimes(),
            roleNames: [`madison_web_not_here_${suffix}`],
            hostRoles: rows.map((row) => String(row.rolname)),
            migrationObjects: migrationObjects(),
          },
        );
      } finally {
        await client.query('ROLLBACK');
      }
    });
  // drizzle/ with its first 8 migrations only: the install the cloud adopts. Made in beforeAll.
  let older = '';

  beforeAll(async () => {
    older = mkdtempSync(join(tmpdir(), 'madison-adopt-drizzle-'));
    cpSync(fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url).href), older, { recursive: true });
    writeFileSync(join(older, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 8) }));
    await run(SERVER_URL!, (client) => client.query(`CREATE ROLE ${login} LOGIN PASSWORD 'adopt-test'`));
    await run(SERVER_URL!, (client) => client.query(`CREATE DATABASE ${database} OWNER ${login}`));
  });
  afterAll(async () => {
    await run(SERVER_URL!, (client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`));
    await run(SERVER_URL!, (client) => client.query(`DROP ROLE IF EXISTS ${reader}`));
    await run(SERVER_URL!, (client) => client.query(`DROP ROLE IF EXISTS ${login}`));
    if (older) rmSync(older, { recursive: true, force: true });
  });

  it('passes before and after the pending migrations, with the same rows', async () => {
    await migrateDatabase({ DATABASE_URL: url, MADISON_MIGRATE_ON_START: '1' }, older);
    await onDatabase(
      `insert into madison_state (customer_id, created_at, updated_at, workspace_id) values ('c1', now(), now(), 'acme'), ('c2', now(), now(), 'acme')`,
    );
    const before = await guard(2);
    expect(before).toMatchObject({ ok: true, reason: expect.stringContaining(`8 of ${journalTimes().length} migrations applied`) });
    await migrateDatabase({ DATABASE_URL: url, MADISON_MIGRATE_ON_START: '1' });
    const after = await guard(2);
    expect(after).toMatchObject({
      ok: true,
      reason: expect.stringContaining(`${journalTimes().length} of ${journalTimes().length} migrations applied`),
    });
    expect(Object.values(after.counts ?? {}).reduce((sum, count) => sum + count, 0)).toBe(2);
  });

  it('refuses another login that can reach a table (grant, column grant, SET ROLE), a grant to PUBLIC, a view, a rule, a setting and a NULL workspace id', async () => {
    await run(SERVER_URL!, (client) => client.query(`CREATE ROLE ${reader} LOGIN PASSWORD 'adopt-test'`));
    await onDatabase(`GRANT SELECT ON madison_state TO ${reader}`);
    expect((await guard(2)).reason).toBe(`other logins can reach the tables (${reader}): they would see every workspace's rows`);
    await onDatabase(`REVOKE SELECT ON madison_state FROM ${reader}`);
    // A column grant reaches the data too.
    await onDatabase(`GRANT SELECT (customer_id) ON madison_state TO ${reader}`);
    expect((await guard(2)).reason).toContain(`other logins can reach the tables (${reader})`);
    await onDatabase(`REVOKE SELECT (customer_id) ON madison_state FROM ${reader}`);
    // So does a SET ROLE to a role with access, also without INHERIT.
    // (As the server's superuser: since Postgres 16 a role may not grant itself.)
    await run(SERVER_URL!, (client) => client.query(`GRANT ${login} TO ${reader} WITH INHERIT FALSE`));
    expect((await guard(2)).reason).toContain(`other logins can reach the tables (${reader})`);
    await run(SERVER_URL!, (client) => client.query(`REVOKE ${login} FROM ${reader}`));
    // And a member of pg_read_all_data, the likeliest reader of an older install.
    await run(SERVER_URL!, (client) => client.query(`GRANT pg_read_all_data TO ${reader}`));
    expect((await guard(2)).reason).toBe(`other logins can reach the tables (${reader}): they would see every workspace's rows`);
    await run(SERVER_URL!, (client) => client.query(`REVOKE pg_read_all_data FROM ${reader}`));
    // A grant to a role that cannot log in is refused too: a login may get that role later.
    await run(SERVER_URL!, (client) => client.query(`ALTER ROLE ${reader} NOLOGIN`));
    await onDatabase(`GRANT SELECT ON madison_state TO ${reader}`);
    expect((await guard(2)).reason).toBe("the database has a grant to a role other than this login's own (public.madison_state)");
    await onDatabase(`REVOKE SELECT ON madison_state FROM ${reader}`);
    // A grant on the database too (TRUNCATE and the rest on a table are the same check as SELECT).
    await onDatabase(`GRANT CREATE ON DATABASE ${database} TO ${reader}`);
    expect((await guard(2)).reason).toBe(`the database has a grant to a role other than this login's own (${database})`);
    await onDatabase(`REVOKE CREATE ON DATABASE ${database} FROM ${reader}`);
    // With the reader gone, a grant to PUBLIC is refused on its own.
    await run(SERVER_URL!, (client) => client.query(`DROP ROLE ${reader}`));
    await onDatabase(`GRANT SELECT ON madison_state TO PUBLIC`);
    expect((await guard(2)).reason).toBe('the database has a grant to PUBLIC (public.madison_state)');
    await onDatabase(`REVOKE SELECT ON madison_state FROM PUBLIC`);
    await onDatabase(`CREATE VIEW madison_peek AS SELECT * FROM madison_state`);
    expect((await guard(2)).reason).toBe('the database has a foreign table, a view or a materialized view (public.madison_peek)');
    await onDatabase(`DROP VIEW madison_peek`);
    await onDatabase(`CREATE MATERIALIZED VIEW madison_copy_view AS SELECT * FROM madison_state`);
    expect((await guard(2)).reason).toBe('the database has a foreign table, a view or a materialized view (public.madison_copy_view)');
    await onDatabase(`DROP MATERIALIZED VIEW madison_copy_view`);
    // A schema that this login owns stays ours even when its role is named as the host's.
    await onDatabase(`CREATE SCHEMA tools; CREATE VIEW tools.peek AS SELECT * FROM madison_state`);
    expect((await guard(2, [login])).reason).toBe('the database has a foreign table, a view or a materialized view (tools.peek)');
    await onDatabase(`DROP SCHEMA tools CASCADE`);
    await onDatabase(`CREATE RULE madison_copy AS ON INSERT TO madison_state DO ALSO NOTIFY madison_copy`);
    expect((await guard(2)).reason).toBe('the database has a rule (public.madison_state.madison_copy)');
    await onDatabase(`DROP RULE madison_copy ON madison_state`);
    await onDatabase(`ALTER DATABASE ${database} SET search_path = stash, public`);
    expect((await guard(2)).reason).toBe(
      'the database has a setting of the database, or of a Madison role, other than its timeouts (every role: search_path)',
    );
    await onDatabase(`ALTER DATABASE ${database} RESET search_path`);
    // Every Madison table has workspace_id in its primary key: a NULL can only be in another table.
    await onDatabase(`CREATE TABLE madison_extra (workspace_id text); INSERT INTO madison_extra VALUES (null)`);
    expect((await guard(3)).reason).toBe('1 tables hold rows of another workspace than acme: public.madison_extra');
  });

  it('adopts in one transaction after the guard passes again, marks the database, and changes nothing on a second run', async () => {
    await onDatabase(`DROP TABLE madison_extra`);
    await onDatabase(
      `insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values ('u1', 'Owner', 'Owner@Example.com', true, now(), now())`,
    );
    // Every other login of the CI server counts as the host's (a login that another test file makes meanwhile: try again).
    const adoptOnce = () =>
      run(url, async (client) => {
        const { rows } = await client.query(`select rolname from pg_roles where rolcanlogin and rolname <> current_user`);
        return adoptInTransaction(client, {
          setupId: 'production',
          workspaceId: 'acme',
          expectedRows: 3,
          name: 'Acme',
          ownerEmail: 'owner@example.com',
          allowedEmails: ['owner@example.com'],
          roleNames: [`madison_web_not_here_${suffix}`],
          hostRoles: rows.map((row) => String(row.rolname)),
        });
      });
    const adoptSteady = async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await adoptOnce();
        } catch (error) {
          if (attempt === 3 || !String(error).includes('other logins can reach the tables')) throw error;
        }
      }
    };
    // rows: the tables with workspace_id only (madison_auth_users has none); the guard's 3 counts every table.
    expect(await adoptSteady()).toMatchObject({ members: 1, marked: 1, rows: 2 });
    const { rows } = await run(url, (client) =>
      client.query(`select (select count(*)::int from madison_workspaces where id = 'acme') as workspaces,
          (select count(*)::int from madison_members where workspace_id = 'acme' and role = 'owner') as owners,
          (select count(*)::int from madison_cloud_setup where setup_id = 'production') as marker`),
    );
    expect(rows[0]).toEqual({ workspaces: 1, owners: 1, marker: 1 });
    // The second run finds the marker and the workspace, and changes nothing; the guard says the same.
    expect(await adoptSteady()).toBeNull();
    expect(await guard(3)).toMatchObject({ ok: true, adopted: true });
    // The check is due until it passed once; then later runs (a rotation, other workspaces) skip it.
    expect(await run(url, (client) => adoptChecksDue(client, 'production'))).toMatchObject({ workspaceIds: ['acme'] });
    await run(url, (client) => markAdoptChecked(client, 'production'));
    expect(await run(url, (client) => adoptChecksDue(client, 'production'))).toMatchObject({ workspaceIds: [] });
    await expect(run(url, (client) => adoptChecksDue(client, 'another'))).rejects.toThrow('no marker of the setup another');
  });
});
