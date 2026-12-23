import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkAdoptDatabase, checkCloudDatabase, hostRoleNames, markStatements, migrationObjects, SETUP_TABLE } from '../cloud-setup';

const ROLES = ['madison_web', 'madison_scheduler', 'madison_tenant'];

/**
 * A server as the guard's queries see it: each table (`schema.name`) with its number of rows, the marker's ids, the
 * login roles that exist and the other databases of this login.
 */
function fakeServer({
  tables = {},
  markerIds,
  roles = [],
  otherDatabases = [],
}: { tables?: Record<string, number>; markerIds?: string[]; roles?: string[]; otherDatabases?: string[] } = {}) {
  const seen: string[] = [];
  const all = markerIds ? { ...tables, [`public.${SETUP_TABLE}`]: markerIds.length } : tables;
  const query = async (text: string, values?: unknown[]) => {
    seen.push(text);
    if (text.startsWith('set local row_security')) return { rows: [] };
    if (text.includes('from pg_database')) return { rows: otherDatabases.map((name) => ({ name })) };
    if (text.includes('from pg_class'))
      return { rows: Object.keys(all).map((key) => ({ schema: key.split('.')[0], name: key.split('.')[1] })) };
    if (text.includes('from pg_roles'))
      return { rows: roles.filter((role) => (values![0] as string[]).includes(role)).map((name) => ({ name })) };
    if (text.startsWith(`select setup_id from public.${SETUP_TABLE}`)) return { rows: (markerIds ?? []).map((setup_id) => ({ setup_id })) };
    const match = /from "([^"]+)"\."([^"]+)"/.exec(text);
    const key = match ? `${match[1]}.${match[2]}` : '';
    if (!(key in all)) throw new Error(`unexpected query: ${text}`);
    return { rows: [{ count: String(all[key]) }] };
  };
  return { query, seen };
}
const quote = (name: string) => `"${name}"`;
const check = (server: ReturnType<typeof fakeServer>, setupId = 'production') => checkCloudDatabase(server.query, quote, setupId, ROLES);

describe('checkCloudDatabase', () => {
  it('lets a brand-new database pass: no tables, or only empty ones, and no Madison role yet', async () => {
    expect(await check(fakeServer())).toEqual({ ok: true, reason: 'no tables', counts: {} });
    expect(await check(fakeServer({ tables: { 'public.madison_state': 0, 'public.madison_jobs': 0 } }))).toEqual({
      ok: true,
      reason: '2 tables, all empty',
      counts: { 'public.madison_state': 0, 'public.madison_jobs': 0 },
    });
  });

  it('turns row-level security off first, so that rows it cannot see make the count fail instead of reading as empty', async () => {
    const server = fakeServer();
    await check(server);
    expect(server.seen[0]).toBe('set local row_security = off');
  });

  it('refuses rows in any schema, and gives the rows of each table', async () => {
    const result = await check(fakeServer({ tables: { 'public.madison_jobs': 0, 'app.accounts': 3 } }));
    expect(result).toEqual({
      ok: false,
      reason: '1 tables hold rows and there is no setup marker: this is not a new database',
      counts: { 'public.madison_jobs': 0, 'app.accounts': 3 },
    });
  });

  it('refuses a server that already has a Madison login role, even with an empty database', async () => {
    const result = await check(fakeServer({ roles: ['madison_web', 'someone_else'] }));
    expect(result).toEqual({
      ok: false,
      reason: 'the server already has the login roles madison_web and this database has no setup marker',
    });
  });

  it('refuses a server with another database of this login, with or without the marker', async () => {
    for (const markerIds of [undefined, ['production']]) {
      const result = await check(fakeServer({ markerIds, otherDatabases: ['madison_old'] }));
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('other databases of this login (madison_old)');
    }
  });

  it('lets its own marked database pass with rows and roles in it (a later run, which rotates the passwords)', async () => {
    const server = fakeServer({ tables: { 'public.madison_state': 3 }, markerIds: ['production'], roles: ROLES });
    expect(await check(server)).toEqual({ ok: true, reason: 'marked by the setup production' });
  });

  it("refuses another setup's marker, an empty marker table and a marker with more than one row", async () => {
    for (const ids of [['other'], [], ['production', 'other']]) {
      const result = await check(fakeServer({ tables: { 'public.madison_state': 3 }, markerIds: ids }));
      expect(result.ok).toBe(false);
    }
  });

  it('counts a table whose count does not read as a number as holding rows', async () => {
    for (const answer of [[], [{ count: 'x' }], [{ count: '-1' }]]) {
      const server = fakeServer({ tables: { 'public.madison_state': 0 } });
      const query = async (text: string, values?: unknown[]) =>
        text.startsWith('select count(*)') ? { rows: answer as Record<string, unknown>[] } : server.query(text, values);
      const result = await checkCloudDatabase(query, quote, 'production', ROLES);
      expect(result.ok).toBe(false);
      expect(result.counts).toEqual({ 'public.madison_state': Number.POSITIVE_INFINITY });
    }
  });

  it('refuses a setup id that is not a plain name, before any query', async () => {
    const server = fakeServer();
    await expect(check(server, "x'; drop table y")).rejects.toThrow('setup id');
    expect(server.seen).toEqual([]);
  });
});

describe('markStatements', () => {
  it('creates the marker table and writes the id as a value, not in the SQL text', () => {
    const statements = markStatements('production');
    expect(statements[0]!.text).toContain(`create table if not exists public.${SETUP_TABLE}`);
    expect(statements[1]).toEqual({
      text: `insert into public.${SETUP_TABLE} (setup_id) values ($1) on conflict do nothing`,
      values: ['production'],
    });
    expect(() => markStatements('')).toThrow('setup id');
  });
});

/**
 * An install to adopt as the adopt guard's queries see it: each table (`schema.name`) with its rows, the tables with a
 * workspace_id and the rows of another workspace in each, the Madison roles (with their powers), the roles that may
 * read the server's files, the other logins that reach the data, the object problems, the applied migrations (null: no
 * journal table) and, after an adoption, the marker, the workspace and its audit row.
 */
type FakeRole = { name: string; super?: boolean; bypassrls?: boolean; powerful_member?: boolean; owner?: boolean; tenant?: boolean };
function fakeInstall({
  tables = { 'public.madison_events': 30, 'public.madison_auth_users': 4, 'public.madison_workspaces': 0 },
  workspaceTables = { 'public.madison_events': 0 },
  roles = [{ name: 'madison_web' }, { name: 'madison_scheduler' }],
  fileRoles = [],
  readers = [],
  shortLived = [],
  problems = [],
  applied = [1, 2] as number[] | null,
  markerIds,
  adopted = { workspace: 0, audit: 0 },
  otherDatabases = [],
}: {
  tables?: Record<string, number | string>;
  workspaceTables?: Record<string, number | string>;
  roles?: FakeRole[];
  fileRoles?: string[];
  readers?: string[];
  shortLived?: string[];
  problems?: { problem: string; name: string }[];
  applied?: number[] | null;
  markerIds?: string[];
  adopted?: { workspace: number; audit: number };
  otherDatabases?: string[];
} = {}) {
  const seen: { text: string; values?: unknown[] }[] = [];
  const all = markerIds ? { ...tables, [`public.${SETUP_TABLE}`]: markerIds.length, 'public.madison_audit': 1 } : tables;
  const asked = (values: unknown[] | undefined) => values![0] as string[];
  const query = async (text: string, values?: unknown[]) => {
    seen.push({ text, values });
    if (text.includes("current_setting('search_path')")) return { rows: [{ path: '"$user", public' }] };
    if (text.startsWith('set local') || text.startsWith("select pg_catalog.set_config('search_path'")) return { rows: [] };
    if (text.includes('from pg_database') && !text.includes('as problem')) return { rows: otherDatabases.map((name) => ({ name })) };
    if (text.includes('as problem')) return { rows: problems };
    if (text.includes('r.rolcanlogin'))
      return {
        rows: [...readers.map((name) => ({ name, short_lived: false })), ...shortLived.map((name) => ({ name, short_lived: true }))],
      };
    if (text.includes('pg_execute_server_program'))
      return { rows: fileRoles.filter((name) => asked(values).includes(name)).map((name) => ({ name })) };
    if (text.includes('powerful_member'))
      return {
        rows: roles
          .filter((role) => asked(values).includes(role.name))
          .map((role) => ({
            super: false,
            createrole: false,
            createdb: false,
            bypassrls: false,
            replication: false,
            tenant: false,
            powerful_member: false,
            owner: false,
            ...role,
          })),
      };
    if (text.includes('from pg_attribute'))
      return { rows: Object.keys(workspaceTables).map((key) => ({ schema: key.split('.')[0], name: key.split('.')[1] })) };
    if (text.includes('from pg_class'))
      return { rows: Object.keys(all).map((key) => ({ schema: key.split('.')[0], name: key.split('.')[1] })) };
    if (text.includes('from pg_roles')) return { rows: roles.filter((role) => asked(values).includes(role.name)) };
    if (text.includes('to_regclass')) return { rows: [{ present: applied !== null }] };
    if (text.includes('from drizzle.__drizzle_migrations')) return { rows: (applied ?? []).map((at) => ({ at: String(at) })) };
    if (text.startsWith(`select setup_id from public.${SETUP_TABLE}`)) return { rows: (markerIds ?? []).map((setup_id) => ({ setup_id })) };
    if (text.includes('from public.madison_workspaces where id')) return { rows: [{ count: String(adopted.workspace) }] };
    if (text.includes("action = 'workspace.adopted'")) return { rows: [{ count: String(adopted.audit) }] };
    const match = /from "([^"]+)"\."([^"]+)"/.exec(text);
    const key = match ? `${match[1]}.${match[2]}` : '';
    if (text.includes('is distinct from')) {
      if (!(key in workspaceTables)) throw new Error(`unexpected query: ${text}`);
      return { rows: [{ count: String(workspaceTables[key]) }] };
    }
    if (!(key in all)) throw new Error(`unexpected query: ${text}`);
    return { rows: [{ count: String(all[key]) }] };
  };
  return { query, seen };
}
const ADOPT_ROLES = ['madison_web', 'madison_scheduler', 'madison_staff', 'madison_tenant'];
const NO_OBJECTS: { functions: string[]; triggers: string[] } = { functions: [], triggers: [] };
const adopt = (
  server: ReturnType<typeof fakeInstall>,
  { expectedRows = 34, journal = [1, 2, 3], workspaceId = 'acme', hostRoles = [] as string[], migrationObjects = NO_OBJECTS } = {},
) =>
  checkAdoptDatabase(server.query, quote, {
    setupId: 'production',
    workspaceId,
    expectedRows,
    journal,
    roleNames: ADOPT_ROLES,
    hostRoles,
    migrationObjects,
  });

describe('checkAdoptDatabase', () => {
  it('lets an install of one workspace pass, with the typed row count, its old roles and an older journal', async () => {
    const server = fakeInstall();
    expect(await adopt(server)).toEqual({
      ok: true,
      reason: '3 tables, 34 rows, all of the workspace acme; 2 of 3 migrations applied',
      counts: { 'public.madison_events': 30, 'public.madison_auth_users': 4, 'public.madison_workspaces': 0 },
    });
    // The guard's catalog calls resolve in pg_catalog; the caller's search_path comes back at the end.
    expect(server.seen.slice(0, 3).map(({ text }) => text)).toEqual([
      "select pg_catalog.current_setting('search_path') as path",
      'set local search_path = pg_catalog, pg_temp',
      'set local row_security = off',
    ]);
    expect(server.seen.at(-1)).toEqual({ text: "select pg_catalog.set_config('search_path', $1, true)", values: ['"$user", public'] });
    // The workspace id goes as a value, never in the SQL text.
    const distinct = server.seen.find(({ text }) => text.includes('is distinct from'))!;
    expect(distinct.values).toEqual(['acme']);
    expect(distinct.text).not.toContain('acme');
    // After the migrations (the whole journal applied), the same install still passes.
    expect((await adopt(fakeInstall({ applied: [1, 2, 3] }))).ok).toBe(true);
  });

  it('hands the host roles and the migrations’ functions and triggers to the queries as values', async () => {
    const server = fakeInstall();
    await adopt(server, { hostRoles: ['host_admin'], migrationObjects: { functions: ['madison_memberships_of'], triggers: [] } });
    const readers = server.seen.find(({ text }) => text.includes('r.rolcanlogin'))!;
    expect(readers.values).toEqual([['host_admin'], ['madison_web', 'madison_scheduler', 'madison_staff']]);
    const objects = server.seen.find(({ text }) => text.includes('as problem'))!;
    expect(objects.values).toEqual([
      ['host_admin'],
      ['madison_memberships_of'],
      [],
      'madison_own_workspace',
      ['madison_web', 'madison_scheduler', 'madison_staff', 'madison_tenant'],
      ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout'],
    ]);
    // Every placeholder of the SQL has its value, and the host roles go first ($1 in "ours").
    for (const { text, values } of [readers, objects]) {
      const used = Math.max(...[...text.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
      expect(used).toBe(values!.length);
    }
  });

  it('refuses a row count other than the typed one', async () => {
    expect(await adopt(fakeInstall(), { expectedRows: 33 })).toMatchObject({
      ok: false,
      reason: 'the tables hold 34 rows, not the 33 typed when the run started: it changed since',
    });
    expect(await adopt(fakeInstall({ tables: { 'public.madison_events': 'many' } }), { expectedRows: 30 })).toMatchObject({ ok: false });
    expect(await adopt(fakeInstall({ tables: { 'public.madison_events': 30, 'app.other': 4 } }), { expectedRows: 30 })).toMatchObject({
      ok: false,
    });
  });

  it('refuses rows of another workspace, in any table with a workspace_id, and a count that is not a whole number', async () => {
    expect(await adopt(fakeInstall({ workspaceTables: { 'public.madison_events': 2 } }))).toEqual({
      ok: false,
      reason: '1 tables hold rows of another workspace than acme: public.madison_events',
    });
    for (const count of ['', '1e3', '-1', 'null'])
      expect((await adopt(fakeInstall({ workspaceTables: { 'public.madison_events': count } }))).ok).toBe(false);
  });

  it('refuses a database that was set up or adopted already: workspaces, members or marks in it', async () => {
    const tables = { 'public.madison_events': 30, 'public.madison_workspaces': 1, 'public.madison_members': 3 };
    expect(await adopt(fakeInstall({ tables }))).toMatchObject({
      ok: false,
      reason: 'the tables madison_workspaces, madison_members are not empty: this database was adopted or set up already',
    });
  });

  it('refuses another version or another install: no journal, a journal that is not the start of this one, or a longer one', async () => {
    for (const applied of [null, [], [1, 9], [1, 2, 3, 4]]) expect((await adopt(fakeInstall({ applied }))).ok).toBe(false);
  });

  it('refuses old roles with a power that roles.ts refuses, or the server files, and another database of the login', async () => {
    for (const roles of [
      [{ name: 'madison_web', super: true }],
      [{ name: 'madison_scheduler', bypassrls: true }],
      [{ name: 'madison_web', powerful_member: true }],
      [{ name: 'madison_web', owner: true }],
    ])
      expect((await adopt(fakeInstall({ roles }))).ok).toBe(false);
    expect((await adopt(fakeInstall({ roles: [{ name: 'madison_web', owner: true }] }))).reason).toContain('madison_web owns the tables');
    expect((await adopt(fakeInstall({ fileRoles: ['madison_web'] }))).reason).toContain("madison_web may read or write the server's files");
    expect((await adopt(fakeInstall({ otherDatabases: ['other'] }))).ok).toBe(false);
    // Without the old roles (a copy without them), it passes.
    expect((await adopt(fakeInstall({ roles: [] }))).ok).toBe(true);
  });

  it('refuses madison_staff without madison_tenant, and madison_tenant without all of cloud mode’s roles set right', async () => {
    expect((await adopt(fakeInstall({ roles: [{ name: 'madison_staff' }] }))).reason).toBe(
      'the server has madison_staff without madison_tenant: not an install to adopt',
    );
    const held = [
      { name: 'madison_web', tenant: true },
      { name: 'madison_scheduler', tenant: true },
      { name: 'madison_staff' },
      { name: 'madison_tenant' },
    ];
    // A later attempt of the same adoption, after its roles step: every role there and right.
    expect((await adopt(fakeInstall({ roles: held }))).ok).toBe(true);
    expect((await adopt(fakeInstall({ roles: held.filter((role) => role.name !== 'madison_staff') }))).reason).toContain(
      'madison_staff is missing',
    );
    expect((await adopt(fakeInstall({ roles: [{ name: 'madison_web' }, ...held.slice(1)] }))).ok).toBe(false);
    expect((await adopt(fakeInstall({ roles: [{ name: 'other_role' }] }))).ok).toBe(true);
  });

  it('refuses other logins that reach the data, and names them; names the short-lived read roles it allows', async () => {
    expect(await adopt(fakeInstall({ readers: ['analytics', 'old_app'], shortLived: ['host_api_x'] }))).toEqual({
      ok: false,
      reason: "other logins can reach the tables (analytics, old_app): they would see every workspace's rows",
    });
    const passed = await adopt(fakeInstall({ shortLived: ['host_api_x'] }));
    expect(passed.ok).toBe(true);
    expect(passed.reason).toMatch(/; short-lived read roles of the host: host_api_x$/);
  });

  it('refuses every object problem, grouped by kind', async () => {
    const problems = [
      { problem: 'a grant to PUBLIC', name: 'public.madison_events' },
      { problem: 'a grant to PUBLIC', name: 'public.madison_state' },
      { problem: 'a publication', name: 'everything' },
    ];
    expect(await adopt(fakeInstall({ problems }))).toEqual({
      ok: false,
      reason: 'the database has a grant to PUBLIC (public.madison_events, public.madison_state); a publication (everything)',
    });
  });

  it('with its own marker: passes only once the workspace is adopted (a later run), and refuses any other marker', async () => {
    expect(await adopt(fakeInstall({ markerIds: ['production'], adopted: { workspace: 1, audit: 1 } }))).toEqual({
      ok: true,
      adopted: true,
      reason: 'marked by the setup production, and the workspace acme is adopted',
    });
    expect((await adopt(fakeInstall({ markerIds: ['production'], adopted: { workspace: 1, audit: 0 } }))).ok).toBe(false);
    expect((await adopt(fakeInstall({ markerIds: ['production'] }))).ok).toBe(false);
    expect((await adopt(fakeInstall({ markerIds: ['other'], adopted: { workspace: 1, audit: 1 } }))).ok).toBe(false);
  });

  it('refuses a workspace id or a row count that is not plain, before any query', async () => {
    for (const options of [{ workspaceId: 'Acme' }, { workspaceId: "a'; drop" }, { expectedRows: 0 }, { expectedRows: 1.5 }]) {
      const server = fakeInstall();
      await expect(adopt(server, options)).rejects.toThrow();
      expect(server.seen).toEqual([]);
    }
  });
});

describe('hostRoleNames and migrationObjects', () => {
  it('takes exact role names only', () => {
    expect(hostRoleNames('postgres, host_admin,host_replication')).toEqual(['postgres', 'host_admin', 'host_replication']);
    expect(hostRoleNames('')).toEqual([]);
    for (const value of ['^host_', 'host_.*', 'a b', 'Admin']) expect(() => hostRoleNames(value)).toThrow();
  });

  it('finds the functions and triggers that the migrations make, never a name in a comment', () => {
    const folder = mkdtempSync(join(tmpdir(), 'madison-objects-'));
    try {
      writeFileSync(
        join(folder, '0001_a.sql'),
        [
          '-- create function commented_out() returns int',
          '/* create trigger hidden_trigger before insert on x',
          '   create function hidden_fn() */',
          'CREATE OR REPLACE FUNCTION "public"."madison_memberships_of"(text) RETURNS setof text AS $$ select 1 $$ LANGUAGE sql;',
          'create function madison_lookup() returns int as $$ select 1 $$ language sql;',
          'CREATE CONSTRAINT TRIGGER madison_check AFTER INSERT ON t FOR EACH ROW EXECUTE FUNCTION madison_lookup();',
        ].join('\n'),
      );
      writeFileSync(join(folder, 'notes.txt'), 'create function not_sql() returns int');
      expect(migrationObjects(new URL(`file://${folder}/`))).toEqual({
        functions: ['madison_memberships_of', 'madison_lookup'],
        triggers: ['madison_check'],
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    for (const name of [...migrationObjects().functions, ...migrationObjects().triggers]) expect(name).toMatch(/^[a-z_][a-z0-9_]*$/);
  });
});
