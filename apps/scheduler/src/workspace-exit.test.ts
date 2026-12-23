import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTableColumns, getTableName, sql, type Column } from 'drizzle-orm';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { MADISON_ROLES, roleStatements, tenantStatements } from '@madison/core/db/roles';
import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonAudit, madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import { readZip } from '@madison/core/madison/brain/store/__tests__/read-zip';
import { deleteWorkspace, KEPT_TABLES } from '@madison/core/madison/workspace-exit/delete';
import { exportWorkspace, type InWorkspace } from '@madison/core/madison/workspace-exit/export';
import { WORKSPACE_TABLES, workspaceColumnOf } from '@madison/core/madison/workspace-exit/tables';
import { deleteSecret, putSecret } from '@madison/core/madison/repositories/secrets.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { withPgDb } from './shared/pg-db';

/** The end of the workspace's Zernio login (zernio-login/hosted-login.ts), which these tests have none of. */
const takeLogin = async () => async () => true;

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

const ACME = 'acme';
const OTHER = 'other';
const TABLES = [...WORKSPACE_TABLES, madisonWorkspaces];

/**
 * A value of `column` for row `n` of `workspaceId`. Every text holds the workspace's id, so a value of one workspace found in
 * the export of another is seen. The check constraints are dropped in this test's database: the values only need their type.
 */
function valueOf(column: Column, key: string, workspaceId: string, n: number): unknown {
  const type = column.getSQLType();
  const text = `${workspaceId}-${n}-${key}`;
  if (type.startsWith('char(')) {
    const length = Number(/char\((\d+)\)/.exec(type)![1]);
    return `${workspaceId}-${n}-`.padEnd(length, 'x').slice(0, length);
  }
  if (type === 'date') return `2026-12-0${n}`;
  if (type.startsWith('timestamp')) return new Date(Date.UTC(2026, 11, n));
  if (column.dataType === 'bigint') return BigInt(n);
  if (['integer', 'smallint', 'bigint', 'double precision', 'real'].includes(type) || type.startsWith('numeric'))
    return column.dataType === 'string' ? String(n) : n;
  if (type === 'boolean') return true;
  if (type === 'jsonb' || type === 'json') return { marker: text };
  if (type.endsWith('[]')) return [text];
  if (type === 'uuid') return randomUUID();
  return text;
}

/** Row `n` of `workspaceId` in `table`, with a value in every column. Row 1 of the members is the workspace's owner. */
function rowOf(table: PgTable, workspaceId: string, n: number): Record<string, unknown> {
  const own = workspaceColumnOf(table);
  const row: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(getTableColumns(table)))
    row[key] = column === own || (table === madisonWorkspaces && key === 'id') ? workspaceId : valueOf(column, key, workspaceId, n);
  if (getTableName(table) === 'madison_members')
    Object.assign(row, { role: n === 1 ? 'owner' : 'member', userId: `${workspaceId}-user-${n}` });
  if (table === madisonWorkspaces) Object.assign(row, { slug: workspaceId, status: 'active' });
  return row;
}

/** The rows seeded per workspace: one where the workspace is the whole key (the workspace itself, its settings), else two. */
function seededOf(table: PgTable): number {
  if (table === madisonWorkspaces) return 1;
  const keys = getTableConfig(table).primaryKeys;
  return keys.length === 1 && keys[0]!.columns.length === 1 && keys[0]!.columns[0]!.name === workspaceColumnOf(table)?.name ? 1 : 2;
}

/** The export and the delete of one workspace (workspace-exit/), on a real Postgres: what they read and remove, and what they leave. */
describe.skipIf(!SERVER_URL && !process.env.CI)('the export and the delete of a workspace', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const databaseUrl = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  const query = async ({ url, statement }: { url: string; statement: string }) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(statement)).rows as Array<Record<string, unknown>>;
    } finally {
      await client.end();
    }
  };
  const onDb = <T>(work: (db: MadisonDb) => Promise<T>) =>
    withPgDb({ connectionString: databaseUrl(), applicationName: 'madison-test' }, (db) => work(db as unknown as MadisonDb));
  const inWorkspace: InWorkspace = (_workspaceId, run) => onDb(run);
  // A login of a hosted Madison with many workspaces, made as db/roles.ts makes madison_web: row-level security holds it.
  const password = randomBytes(18).toString('hex');
  const held = { ...MADISON_ROLES[0]!, name: `madison_held_${randomBytes(6).toString('hex')}` };

  /** Every row of `workspaceId`, by table, as JSON text: what must stay the same. */
  const rowsOf = (workspaceId: string) =>
    Promise.all(
      TABLES.map(async (table) => {
        const column = table === madisonWorkspaces ? 'id' : 'workspace_id';
        const rows = await query({
          url: databaseUrl(),
          statement: `select * from ${getTableName(table)} where ${column} = '${workspaceId}' order by 1`,
        });
        return [getTableName(table), JSON.stringify(rows)] as const;
      }),
    ).then(Object.fromEntries);
  const countOf = async (table: string, where: string) =>
    Number((await query({ url: databaseUrl(), statement: `select count(*)::int as n from ${table} where ${where}` }))[0]!.n);

  beforeAll(async () => {
    await query({ url: SERVER_URL!, statement: `CREATE DATABASE ${name}` });
    for (const statement of [...roleStatements(held, `'${password}'`), ...tenantStatements([held])])
      await query({ url: SERVER_URL!, statement });
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
    // Only the types count here: the check constraints of the values go.
    await query({
      url: databaseUrl(),
      statement: `do $$ declare c record; begin
        for c in select conrelid::regclass as t, conname from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace loop
          execute format('alter table %s drop constraint %I', c.t, c.conname);
        end loop; end $$`,
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await query({ url: SERVER_URL!, statement: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` });
    // madison_tenant stays: other databases of this server may use it.
    await query({ url: SERVER_URL!, statement: `DROP ROLE IF EXISTS ${held.name}` });
  });
  beforeEach(async () => {
    await query({ url: databaseUrl(), statement: TABLES.map((table) => `delete from ${getTableName(table)}`).join('; ') });
    await onDb(async (db) => {
      // The rows point at rows of other tables (a member at a person): no foreign key is checked while they go in.
      await (db as unknown as { execute: (query: unknown) => Promise<unknown> }).execute(sql`set session_replication_role = replica`);
      for (const workspaceId of [ACME, OTHER])
        for (const table of TABLES)
          // Generated rows of any table: their keys are the table's own columns (rowOf).
          await db.insert(table).values((seededOf(table) === 1 ? [1] : [1, 2]).map((n) => rowOf(table, workspaceId, n)) as never);
    });
  });

  const owner = (workspaceId: string) => ({ kind: 'member-row' as const, userId: `${workspaceId}-user-1` });

  it('seeds two rows of each workspace in every table', async () => {
    for (const table of TABLES) {
      const column = table === madisonWorkspaces ? 'id' : 'workspace_id';
      expect({ table: getTableName(table), n: await countOf(getTableName(table), `${column} = '${ACME}'`) }).toEqual({
        table: getTableName(table),
        n: seededOf(table),
      });
    }
  });

  it("exports every row of the workspace, none of another's, without the secrets, and writes one audit row", async () => {
    await query({
      url: databaseUrl(),
      statement: `insert into madison_audit (id, action, actor_user_id, detail, created_at, updated_at, workspace_id)
        values ('acme-staff-flagged-xxxxx', 'limits.flagged', 'staff-1', '{"reason":"abuse"}', now(), now(), '${ACME}')`,
    });
    const otherBefore = await rowsOf(OTHER);
    const brain = new TextEncoder().encode('the brain zip');
    const { name: file, body } = await exportWorkspace({
      workspaceId: ACME,
      owner: owner(ACME),
      inWorkspace,
      brain: async () => ({ zip: brain }),
      now: new Date('2026-12-21T10:00:00Z'),
    });
    expect(file).toBe('acme-export-2026-12-21.zip');
    const folder = mkdtempSync(join(tmpdir(), 'madison-export-'));
    writeFileSync(join(folder, 'export.zip'), Buffer.from(await new Response(body).arrayBuffer()));
    // Any unzip program reads it.
    execFileSync('unzip', ['-q', 'export.zip', '-d', 'out'], { cwd: folder });
    const read = (path: string) => readFileSync(join(folder, 'out', path), 'utf8');
    expect(read('brain.zip')).toBe('the brain zip');
    const manifest = JSON.parse(read('manifest.json')) as { workspaceId: string; rows: Record<string, number> };
    expect(manifest.workspaceId).toBe(ACME);
    for (const table of TABLES) {
      const text = read(`rows/${getTableName(table)}.json`);
      const rows = JSON.parse(text) as Array<Record<string, unknown>>;
      expect({ table: getTableName(table), n: rows.length, other: text.includes(`${OTHER}-`) }).toEqual({
        table: getTableName(table),
        // The start of this export and the export are two more; staff's row is not there.
        n: seededOf(table) + (table === madisonAudit ? 2 : 0),
        other: false,
      });
      expect(manifest.rows[getTableName(table)]).toBe(rows.length);
    }
    expect(read('rows/madison_secrets.json')).not.toContain('sealed');
    expect(read('rows/madison_invites.json')).not.toMatch(/"id"/);
    expect(read('rows/madison_audit.json')).not.toMatch(/staff-1|abuse/);
    expect(read('rows/madison_workspace_limits.json')).not.toMatch(/flagReason|flaggedAt/);
    await expect(exportWorkspace({ workspaceId: ACME, owner: owner(ACME), inWorkspace, brain: async () => null })).rejects.toMatchObject({
      status: 429,
    });
    expect(
      await countOf('madison_audit', `workspace_id = '${ACME}' and action = 'workspace.exported' and actor_user_id = 'acme-user-1'`),
    ).toBe(1);
    expect(await rowsOf(OTHER)).toEqual(otherBefore);
  });

  it('exports a big table in parts, with every row once: by the number of rows, and by their size', async () => {
    // Keys whose order in the database is not the order of their bytes, and with quotes.
    await query({
      url: databaseUrl(),
      statement: `delete from madison_audit; delete from madison_state;
        insert into madison_audit (id, action, detail, created_at, updated_at, workspace_id)
          select (case when n % 2 = 0 then 'a' else 'B' end) || lpad(n::text, 23, '0'), 'key.changed', '{}', now(), now(), '${ACME}'
          from generate_series(1, 1203) n`,
    });
    await onDb(async (db) => {
      for (const n of [1, 2, 3, 4, 5])
        await db.insert(madisonState).values({
          ...rowOf(madisonState, ACME, n),
          customerId: `é '" ${n}`,
          pendingFindings: { text: 'x'.repeat(1_500_000) },
        } as never);
    });
    const { body } = await exportWorkspace({ workspaceId: ACME, owner: owner(ACME), inWorkspace, brain: async () => null });
    const files = await readZip(new Uint8Array(await new Response(body).arrayBuffer()));
    const partsOf = async (table: string) => {
      const parts = files.filter(({ path }) => path.startsWith(`rows/${table}.`));
      const rows = await Promise.all(
        parts.map(async (file) => JSON.parse(new TextDecoder().decode(await file.read())) as Record<string, unknown>[]),
      );
      return { paths: parts.map(({ path }) => path), sizes: rows.map((list) => list.length), rows: rows.flat() };
    };
    const audit = await partsOf('madison_audit');
    expect(audit.paths).toEqual(['rows/madison_audit.json', 'rows/madison_audit.2.json', 'rows/madison_audit.3.json']);
    expect(audit.sizes).toEqual([500, 500, 205]);
    expect(new Set(audit.rows.map(({ id }) => id)).size).toBe(1205);
    const state = await partsOf('madison_state');
    expect(state.sizes).toEqual([1, 1, 1, 1, 1]);
    expect(new Set(state.rows.map(({ customerId }) => customerId)).size).toBe(5);
    const manifest = JSON.parse(new TextDecoder().decode(await files.at(-1)!.read())) as { rows: Record<string, number> };
    expect(manifest.rows).toMatchObject({ madison_audit: 1205, madison_state: 5 });
  });

  it('refuses the owner of another workspace, and a member who is not the owner, and changes nothing', async () => {
    const before = { acme: await rowsOf(ACME), other: await rowsOf(OTHER) };
    const stores = {
      brain: { exportFiles: async () => null, hasFiles: async () => false, deleteAll: async () => {} },
      state: { chatEvents: async () => [], destroy: async () => {} },
    };
    for (const userId of [`${OTHER}-user-1`, `${ACME}-user-2`]) {
      const caller = { kind: 'member-row' as const, userId };
      await expect(exportWorkspace({ workspaceId: ACME, owner: caller, inWorkspace, brain: async () => null })).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: caller, inWorkspace, stores, takeLogin }),
      ).rejects.toMatchObject({
        status: 403,
      });
    }
    expect({ acme: await rowsOf(ACME), other: await rowsOf(OTHER) }).toEqual(before);
  });

  it("deletes every row of the workspace in every table, keeps a tombstone and staff's rows, and leaves the other workspace whole", async () => {
    await query({
      url: databaseUrl(),
      statement: `insert into madison_audit (id, action, actor_user_id, detail, created_at, updated_at, workspace_id)
        values ('acme-staff-suspended-xxx', 'limits.suspended', 'staff-1', '{"reason":"abuse"}', now(), now(), '${ACME}')`,
    });
    const otherBefore = await rowsOf(OTHER);
    const gone: string[] = [];
    const stores = {
      brain: { exportFiles: async () => null, hasFiles: async () => false, deleteAll: async (id: string) => void gone.push(`brain ${id}`) },
      state: { chatEvents: async () => [], destroy: async (id: string) => void gone.push(`state ${id}`) },
    };
    const { removed } = await deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(ACME), inWorkspace, stores, takeLogin });
    expect(gone).toEqual(['state acme', 'brain acme', 'brain acme']);
    for (const table of WORKSPACE_TABLES) {
      const tableName = getTableName(table);
      // The usage of each day stays, in numbers: the kill switch adds it up.
      if (KEPT_TABLES.includes(table)) {
        expect(await countOf(tableName, `workspace_id = '${ACME}'`)).toBe(seededOf(table));
        continue;
      }
      expect({ table: tableName, removed: removed[tableName] }).toEqual({ table: tableName, removed: seededOf(table) });
      const left = await countOf(tableName, `workspace_id = '${ACME}'`);
      // The audit rows that stay: staff's limits.suspended, and the record of the delete.
      expect({ table: tableName, left }).toEqual({ table: tableName, left: tableName === 'madison_audit' ? 2 : 0 });
    }
    const audit = await query({
      url: databaseUrl(),
      statement: `select action, actor_user_id, detail from madison_audit where workspace_id = '${ACME}' order by action`,
    });
    expect(audit.map((row) => row.action)).toEqual(['limits.suspended', 'workspace.deleted']);
    expect(audit[1]).toMatchObject({ actor_user_id: 'acme-user-1' });
    expect(JSON.stringify(audit[1]!.detail)).not.toContain(`${ACME}-1-`);
    // The workspace's row stays, emptied, so that its id is never given again.
    const [tombstone] = await query({ url: databaseUrl(), statement: `select * from madison_workspaces where id = '${ACME}'` });
    expect(tombstone).toMatchObject({ id: ACME, name: ACME, logo: null, metadata: null, status: 'deleting' });
    expect(await rowsOf(OTHER)).toEqual(otherBefore);
    // The same call again is done already, and the record of the delete stays as it is. Any other person is refused.
    expect(await deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(ACME), inWorkspace, stores, takeLogin })).toMatchObject({
      removed: {},
    });
    expect(await countOf('madison_audit', `workspace_id = '${ACME}' and action = 'workspace.deleted'`)).toBe(1);
    await expect(
      deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(OTHER), inWorkspace, stores, takeLogin }),
    ).rejects.toMatchObject({
      status: 403,
    });
  });

  it('a delete that fails halfway leaves the rows and the status deleting, and a second one finishes it', async () => {
    let fail = true;
    const stores = {
      brain: {
        exportFiles: async () => null,
        hasFiles: async () => false,
        deleteAll: async () => {
          if (fail) throw new Error('R2 is down');
        },
      },
      state: { chatEvents: async () => [], destroy: async () => {} },
    };
    const run = () => deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(ACME), inWorkspace, stores, takeLogin });
    await expect(run()).rejects.toThrow('R2 is down');
    expect(await countOf('madison_workspaces', `id = '${ACME}' and status = 'deleting'`)).toBe(1);
    expect(await countOf('madison_findings', `workspace_id = '${ACME}'`)).toBe(2);
    fail = false;
    await run();
    expect(await countOf('madison_members', `workspace_id = '${ACME}'`)).toBe(0);
    expect(await countOf('madison_findings', `workspace_id = '${ACME}'`)).toBe(0);
  });

  it('refuses the delete of a workspace that came from an older install, and changes nothing', async () => {
    await query({
      url: databaseUrl(),
      statement: `insert into madison_audit (id, action, created_at, updated_at, workspace_id)
        values ('acme-adopted-xxxxxxxxxxx', 'workspace.adopted', now(), now(), '${ACME}')`,
    });
    const before = await rowsOf(ACME);
    const stop = async () => {
      throw new Error('not reached');
    };
    const stores = {
      brain: { exportFiles: async () => null, hasFiles: async () => false, deleteAll: stop },
      state: { chatEvents: async () => [], destroy: stop },
    };
    await expect(
      deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(ACME), inWorkspace, stores, takeLogin }),
    ).rejects.toMatchObject({
      status: 409,
    });
    expect(await rowsOf(ACME)).toEqual(before);
  });

  it('writes an audit row when a key is saved or removed, with no part of the key but its last 4, and none for a setting', async () => {
    await query({ url: databaseUrl(), statement: 'delete from madison_audit; delete from madison_secrets' });
    await onDb((db) =>
      putSecret(db, { workspaceId: ACME, name: 'zernio-api-key', sealed: 'sealed-value', last4: 'wxyz', actorUserId: 'acme-user-1' }),
    );
    await onDb((db) => putSecret(db, { workspaceId: ACME, name: 'model-choice', sealed: 'sealed-choice', last4: '' }));
    await onDb((db) => deleteSecret(db, { workspaceId: ACME, name: 'zernio-api-key' }));
    await onDb((db) => deleteSecret(db, { workspaceId: ACME, name: 'zernio-api-key' }));
    const rows = await query({
      url: databaseUrl(),
      statement: 'select workspace_id, action, actor_user_id, detail from madison_audit order by created_at, action',
    });
    expect(rows).toEqual([
      { workspace_id: ACME, action: 'key.changed', actor_user_id: 'acme-user-1', detail: { name: 'zernio-api-key', last4: 'wxyz' } },
      { workspace_id: ACME, action: 'key.removed', actor_user_id: null, detail: { name: 'zernio-api-key' } },
    ]);
  });

  it('in a hosted Madison, through withWorkspace with a login that row-level security holds: the same export and delete, and the other workspace whole', async () => {
    vi.stubEnv('DATABASE_URL', Object.assign(new URL(databaseUrl()), { username: held.name, password }).href);
    vi.resetModules();
    const { getDb, waitForOpenWork, withRequestWorkspace, withWorkspace } = await import('@madison/core/db/client');
    const { isWorkspaceDeleted } = await import('@madison/core/db/workspace-deleted');
    const { connectHostedLogin, readLoginToEnd } = await import('@madison/core/madison/zernio-login/hosted-login');
    const cloud = { MADISON_MODE: 'cloud' };
    const inCloud: InWorkspace = (workspaceId, run) =>
      withWorkspace(workspaceId, (db) => run(db as unknown as MadisonDb), cloud, { deleting: true });
    const otherBefore = await rowsOf(OTHER);

    // Two at once: one is refused.
    const exports = await Promise.allSettled(
      [1, 2].map(() => exportWorkspace({ workspaceId: ACME, owner: owner(ACME), inWorkspace: inCloud, brain: async () => null })),
    );
    expect(exports.find((one) => one.status === 'rejected')?.reason).toMatchObject({ status: 429 });
    const { body } = exports.find((one) => one.status === 'fulfilled')!.value;
    // The rows are packed in the zip: look at them unpacked.
    const files = await readZip(new Uint8Array(await new Response(body).arrayBuffer()));
    expect(files.map(({ path }) => path)).toContain('rows/madison_findings.json');
    const zip = (await Promise.all(files.map(async (file) => new TextDecoder().decode(await file.read())))).join('\n');
    expect(zip).toContain(`${ACME}-1-`);
    expect(zip).not.toContain(`${OTHER}-`);

    // Sessions of both workspaces, and the sign-ups that made them: the held login ends the sessions of the deleted one only.
    await query({
      url: databaseUrl(),
      statement: `set session_replication_role = replica; delete from madison_auth_sessions; delete from madison_signups;
        ${[ACME, OTHER]
          .map(
            (id) => `insert into madison_auth_sessions (id, token, user_id, expires_at, active_organization_id, created_at, updated_at)
              values ('s-${id}', 't-${id}', '${id}-user-1', now() + interval '1 day', '${id}', now(), now());
            insert into madison_signups (google_subject, user_id, email, free_workspace_id, workspace_at, created_at, updated_at)
              values ('g-${id}', '${id}-user-1', '${id}@example.org', '${id}', now(), now(), now());`,
          )
          .join('\n')}`,
    });
    const stores = {
      brain: { exportFiles: async () => null, hasFiles: async () => false, deleteAll: async () => {} },
      state: { chatEvents: async () => [], destroy: async () => {} },
    };
    // The owner of the other workspace is refused here too: the members table has no row-level security of its own.
    await expect(
      deleteWorkspace({ workspaceId: ACME, confirm: ACME, owner: owner(OTHER), inWorkspace: inCloud, stores, takeLogin }),
    ).rejects.toMatchObject({ status: 403 });
    // A delete waits for open work up to a limit, and holds up nothing meanwhile: what comes then is refused at once.
    const setStatus = (status: string) =>
      query({ url: databaseUrl(), statement: `update madison_workspaces set status = '${status}' where id = '${ACME}'` });
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    let began = () => {};
    const hasBegun = new Promise<void>((resolve) => (began = resolve));
    const long = withWorkspace(ACME, async () => (began(), ended), cloud);
    await hasBegun;
    await setStatus('deleting');
    const order: string[] = [];
    const waiting = withWorkspace(ACME, (db) => waitForOpenWork(db, ACME, '1s'), cloud, { deleting: true }).catch(
      (error: unknown) => (order.push('limit'), error),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(withWorkspace(ACME, async () => 'late', cloud)).rejects.toMatchObject({ name: 'WorkspaceDeletedError' });
    order.push('refused');
    expect(await waiting).toMatchObject({ status: 503, message: expect.stringContaining('still runs') });
    expect(order).toEqual(['refused', 'limit']);
    end();
    await long;
    await setStatus('active');

    // A transaction that is open when the delete starts, and writes and ends only after the delete marked the workspace.
    let marked = () => {};
    const afterMark = new Promise<void>((resolve) => (marked = resolve));
    let opened = () => {};
    const isOpen = new Promise<void>((resolve) => (opened = resolve));
    const slow = withWorkspace(
      ACME,
      async (db) => {
        opened();
        await afterMark;
        await new Promise((resolve) => setTimeout(resolve, 300));
        await db.execute(`insert into madison_audit (id, action, created_at, updated_at, workspace_id)
          values ('acme-late-xxxxxxxxxxxxxx', 'key.changed', now(), now(), '${ACME}')`);
      },
      cloud,
    );
    await isOpen;
    // Its Zernio login: the delete takes it away and ends it at Zernio, once.
    const settings = {
      ...cloud,
      MADISON_SECRET_KEY: 'ab'.repeat(32),
      ZERNIO_URL: 'https://zernio.test',
      ZERNIO_LOGIN_CLIENT_ID: 'cloud-client',
      ZERNIO_LOGIN_CLIENT_SECRET: 'cloud-secret',
    };
    const revoked: (string | null)[] = [];
    const zernio = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith('/revoke')) revoked.push(new URLSearchParams(String(init?.body)).get('token'));
      return Response.json({});
    }) as typeof fetch;
    // The rows of the seed name rules of a Zernio workspace that nothing here names: a login would not be taken.
    await query({ url: databaseUrl(), statement: `update madison_own_rules set rule_checks = '{}' where workspace_id = '${ACME}'` });
    const connected = await connectHostedLogin({
      workspaceId: ACME,
      userId: 'acme-user-1',
      tokens: {
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
        accessExpiresAt: new Date(Date.now() + 3_600_000),
        scope: 'accounts:read accounts:write ads:read ads:write email',
      },
      identity: { userId: 'z-1', email: null, emailVerified: false, name: null, picture: null, workspace: { id: 'zw-1', name: 'Acme' } },
      intent: 'connect',
      settings,
      fetch: zernio,
    });
    expect(connected).toBe('stored');
    const run = () =>
      deleteWorkspace({
        workspaceId: ACME,
        confirm: ACME,
        owner: owner(ACME),
        inWorkspace: inCloud,
        stores: { ...stores, state: { ...stores.state, destroy: async () => marked() } },
        takeLogin: (db) => readLoginToEnd(db as unknown as MadisonDb, ACME, settings, { fetch: zernio }),
      });
    // Two at once: one does the work, the other answers that it is done.
    const [answers] = await Promise.all([Promise.all([run(), run()]), slow]);
    const [removed] = answers.map((answer) => answer.removed).filter((counts) => Object.keys(counts).length > 0);
    expect(answers.filter((answer) => Object.keys(answer.removed).length === 0)).toHaveLength(1);
    expect(removed!.madison_findings).toBe(2);
    expect(revoked).toEqual(['refresh-1']);
    // Work that began before the delete: neither a transaction nor a statement of its request reaches the workspace any more.
    await expect(withWorkspace(ACME, async () => 'late', cloud)).rejects.toMatchObject({ name: 'WorkspaceDeletedError' });
    const late = withRequestWorkspace(ACME, async () => getDb().execute('select 1'), cloud).catch((error: unknown) => error);
    expect(isWorkspaceDeleted(await late)).toBe(true);
    expect(await withWorkspace(OTHER, async () => 'open', cloud)).toBe('open');
    expect(await query({ url: databaseUrl(), statement: 'select id from madison_auth_sessions' })).toEqual([{ id: 's-other' }]);
    // The sign-up's record stays: the held login reads from it, and from what the delete keeps, when a new workspace may come.
    const signups = 'select google_subject from madison_signups where workspace_at is not null order by 1';
    expect(await query({ url: databaseUrl(), statement: signups })).toEqual([{ google_subject: 'g-acme' }, { google_subject: 'g-other' }]);
    for (const table of WORKSPACE_TABLES) {
      const tableName = getTableName(table);
      const left = await countOf(tableName, `workspace_id = '${ACME}'`);
      const kept = KEPT_TABLES.includes(table) ? seededOf(table) : tableName === 'madison_audit' ? 1 : 0;
      expect({ table: tableName, left }).toEqual({ table: tableName, left: kept });
    }
    // The tombstone's update ran under the held login too: the row is emptied, not only marked.
    expect(
      await countOf(
        'madison_workspaces',
        `id = '${ACME}' and status = 'deleting' and name = '${ACME}' and logo is null and metadata is null and zernio_workspace_id is null`,
      ),
    ).toBe(1);
    expect(await rowsOf(OTHER)).toEqual(otherBefore);
  });
});
