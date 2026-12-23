/**
 * The guard of the hosted cloud's database setup (.github/workflows/cloud-db-setup.yml), which migrates a database, sets
 * its login roles and rotates their passwords; and of each cloud deploy, which migrates. It must never do that to a
 * database, or a server, that holds data it did not make:
 *
 *   node packages/core/db/cloud-setup.ts check <setup id>   refuses (exit 1) unless the database is new or carries this
 *                                                            setup's marker; it changes nothing
 *   node packages/core/db/cloud-setup.ts mark <setup id>    checks, then writes the marker, in one transaction
 *
 *   node packages/core/db/cloud-setup.ts check-adopt <setup id> <workspace id> <rows>
 *                                                            the adopt mode's guard (checkAdoptDatabase); changes nothing
 *
 * All read MADISON_MIGRATIONS_URL (the `postgres` connection) from the environment. The setup id names the setup, such
 * as production (the id the hosted database is marked with). A login role and its password belong to the whole Postgres server, not to one database, so:
 * - always: no other database on the server may belong to this login (a database the host keeps for itself belongs to
 *   the host's own role, and passes);
 * - with the marker (the table public.madison_cloud_setup with one row, this setup id, which the first run wrote): it
 *   passes, so a later run, which rotates the passwords, can run on the database it set up;
 * - without it: no Madison login role may exist on the server yet, and no table, partitioned table or materialized view
 *   in any schema but Postgres's own and drizzle's (its table of applied migrations) may hold a row. Rows are counted
 *   with row-level security off, so a table whose rows this login cannot see fails the check instead of reading as empty.
 */
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { connectWhenFree } from './connect-when-free.ts';
import { nodePostgresUrl } from './connection-string.ts';
import { MADISON_ROLES, ROLE_CHECK, roleProblems, rolesFor, type RoleCheckRow } from './roles.ts';
import { TENANT_ROLE, WORKSPACE_POLICY } from './workspace-setting.ts';

export const SETUP_TABLE = 'madison_cloud_setup';
const SETUP_ID_PATTERN = /^[a-z][a-z0-9-]{1,62}$/;
const CONNECT_TIMEOUT_MS = 10_000;

type Query = (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** `counts`: the rows of each table, by `schema.name`, when the check counted them (no marker). */
export type SetupCheck = { ok: boolean; reason: string; counts?: Record<string, number> };

function assertSetupId(setupId: string): void {
  if (!SETUP_ID_PATTERN.test(setupId)) throw new Error('The setup id must be lower case letters, digits and dashes');
}

/**
 * Whether the setup may change this database: new, or marked by this same setup. Reads only; run it in a transaction
 * (it sets row_security off for that transaction). `quoteIdent` quotes a name (pg's escapeIdentifier). `roleNames`: the
 * roles that the setup makes.
 */
export async function checkCloudDatabase(
  query: Query,
  quoteIdent: (name: string) => string,
  setupId: string,
  roleNames: readonly string[],
): Promise<SetupCheck> {
  assertSetupId(setupId);
  await query('set local row_security = off');
  const { rows: others } = await query(
    `select datname as name from pg_database
      where datname <> current_database() and not datistemplate and pg_has_role(current_user, datdba, 'member') order by 1`,
  );
  if (others.length)
    return {
      ok: false,
      reason: `the server holds other databases of this login (${others.map((row) => String(row.name)).join(', ')}), and login roles belong to the whole server`,
    };
  const { rows: relations } = await query(
    `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'm') and n.nspname not in ('pg_catalog', 'information_schema', 'drizzle')
        and n.nspname !~ '^pg_(toast|temp)' order by 1, 2`,
  );
  const tables = relations.map((row) => ({ schema: String(row.schema), name: String(row.name) }));
  if (tables.some((table) => table.schema === 'public' && table.name === SETUP_TABLE)) {
    const { rows } = await query(`select setup_id from public.${SETUP_TABLE}`);
    const ids = rows.map((row) => String(row.setup_id));
    if (ids.length === 1 && ids[0] === setupId) return { ok: true, reason: `marked by the setup ${setupId}` };
    return { ok: false, reason: `public.${SETUP_TABLE} does not name the setup ${setupId}: this is another setup's database` };
  }
  const { rows: roles } = await query(`select rolname as name from pg_roles where rolname = any($1) order by 1`, [[...roleNames]]);
  if (roles.length)
    return {
      ok: false,
      reason: `the server already has the login roles ${roles.map((row) => String(row.name)).join(', ')} and this database has no setup marker`,
    };
  const counts: Record<string, number> = {};
  for (const { schema, name } of tables) {
    const { rows } = await query(`select count(*)::text as count from ${quoteIdent(schema)}.${quoteIdent(name)}`);
    // A count that does not read as a number counts as rows: the guard fails closed.
    const count = Number(rows[0]?.count);
    counts[`${schema}.${name}`] = Number.isSafeInteger(count) && count >= 0 ? count : Number.POSITIVE_INFINITY;
  }
  const withRows = Object.keys(counts).filter((key) => counts[key] !== 0);
  if (withRows.length)
    return { ok: false, reason: `${withRows.length} tables hold rows and there is no setup marker: this is not a new database`, counts };
  return { ok: true, reason: tables.length ? `${tables.length} tables, all empty` : 'no tables', counts };
}

/** The existing login roles that an adoption keeps: an older install's. The setup then rotates their passwords. */
export const ADOPTABLE_ROLES: readonly string[] = ['madison_web', 'madison_scheduler'];
const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Tables that an adoption fills, so they must be empty (or not made yet) before it. */
const ADOPT_EMPTY_TABLES = ['madison_workspaces', 'madison_members', 'madison_invites', 'madison_adopted_users'];

export type AdoptCheck = SetupCheck & { adopted?: boolean };

/**
 * The guard of the adopt mode (cloud-db-setup.yml with the input adopt): whether this database may become the hosted
 * service's, with every row it holds kept as the one workspace `workspaceId`. Reads only; run it in a transaction (it
 * sets row_security off for that transaction). It passes:
 * - with this setup's marker, when the workspace was adopted already (`adopted`: a later run, which only rotates the
 *   passwords and checks again). A marker without the adoption is refused;
 * - without a marker, only when ALL of these hold:
 *   - no other database of this login;
 *   - of `roleNames`, only the ADOPTABLE_ROLES exist (or, on a later attempt after the roles step, all of Madison's
 *     roles with madison_tenant), and roles.ts's ROLE_CHECK finds no power in them (superuser, createrole, createdb,
 *     BYPASSRLS, replication, a member of a role with one, or the tables' owner), nor the server's files;
 *   - no other login can reach the data (the readers query names every way it checks), but the host's own, named in
 *     `hostRoles`: every policy lets a role outside madison_tenant see every workspace. No view, foreign table, grant to
 *     PUBLIC, default privileges, publication or event trigger; no function or trigger that the migrations do not make;
 *     this login owns (or is a member of the owner of) every table, schema and the database;
 *   - drizzle's journal of applied migrations is there and is the start of `journal` (the `when` of each migration of
 *     this checkout, in order), and the schema drizzle holds no other table;
 *   - every column workspace_id, in every table and materialized view, holds `workspaceId` only (a NULL counts as
 *     another);
 *   - the tables of ADOPT_EMPTY_TABLES are empty or missing;
 *   - the rows of all tables but Postgres's and drizzle's (a partition counts in its parent) add up to `expectedRows`
 *     exactly, the number a person typed when they started the run.
 * It names tables, roles and counts only, never a value of a row. It reads in the caller's transaction: the adoption
 * locks every table against writes (SHARE ROW EXCLUSIVE) in that transaction before it runs this check, so that no
 * row changes between the check and its writes.
 */
export async function checkAdoptDatabase(
  query: Query,
  quoteIdent: (name: string) => string,
  options: AdoptCheckOptions,
): Promise<AdoptCheck> {
  assertSetupId(options.setupId);
  if (!WORKSPACE_ID_PATTERN.test(options.workspaceId))
    throw new Error('The workspace id must be lower case letters, digits, dashes and underscores');
  if (!Number.isSafeInteger(options.expectedRows) || options.expectedRows < 1)
    throw new Error('The expected rows must be a whole number above 0');
  // The guard's own catalog calls resolve in pg_catalog first and never in a schema of the database, whatever
  // search_path the database or the login sets. The caller's search_path comes back when the guard returns (the adopt
  // command goes on in the same transaction); an error aborts the transaction anyway.
  const { rows: paths } = await query(`select pg_catalog.current_setting('search_path') as path`);
  await query('set local search_path = pg_catalog, pg_temp');
  const result = await adoptChecks(query, quoteIdent, options);
  await query(`select pg_catalog.set_config('search_path', $1, true)`, [String(paths[0]?.path ?? '')]);
  return result;
}

type AdoptCheckOptions = {
  setupId: string;
  workspaceId: string;
  expectedRows: number;
  journal: readonly number[];
  roleNames: readonly string[];
  /** The login roles of the host itself (a managed Postgres's administrator and tools), by exact name: they may reach the tables. */
  hostRoles: readonly string[];
  /** The functions and triggers that this checkout's migrations make (migrationObjects()): the only ones allowed. */
  migrationObjects: { functions: readonly string[]; triggers: readonly string[] };
};

async function adoptChecks(
  query: Query,
  quoteIdent: (name: string) => string,
  { setupId, workspaceId, expectedRows, journal, roleNames, hostRoles, migrationObjects }: AdoptCheckOptions,
): Promise<AdoptCheck> {
  await query('set local row_security = off');
  const { rows: others } = await query(
    `select datname as name from pg_database
      where datname <> current_database() and not datistemplate and pg_has_role(current_user, datdba, 'member') order by 1`,
  );
  if (others.length)
    return {
      ok: false,
      reason: `the server holds other databases of this login (${others.map((row) => String(row.name)).join(', ')}), and login roles belong to the whole server`,
    };
  // A partition's rows count in its parent; a foreign table is refused below.
  const { rows: relations } = await query(
    `select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'm') and not c.relispartition and n.nspname not in ('pg_catalog', 'information_schema', 'drizzle')
        and n.nspname !~ '^pg_(toast|temp)' order by 1, 2`,
  );
  const tables = relations.map((row) => ({ schema: String(row.schema), name: String(row.name) }));
  const has = (name: string) => tables.some((table) => table.schema === 'public' && table.name === name);
  const countOf = async (text: string, values?: unknown[]) => {
    const { rows } = await query(text, values);
    // A count that does not read as a whole number counts as rows: the guard fails closed.
    const value = String(rows[0]?.count ?? '');
    return /^[0-9]{1,15}$/.test(value) ? Number(value) : Number.POSITIVE_INFINITY;
  };
  if (has(SETUP_TABLE)) {
    const { rows } = await query(`select setup_id from public.${SETUP_TABLE}`);
    const ids = rows.map((row) => String(row.setup_id));
    if (ids.length !== 1 || ids[0] !== setupId)
      return { ok: false, reason: `public.${SETUP_TABLE} does not name the setup ${setupId}: this is another setup's database` };
    const adopted =
      has('madison_workspaces') &&
      has('madison_audit') &&
      (await countOf(`select count(*)::text as count from public.madison_workspaces where id = $1`, [workspaceId])) === 1 &&
      (await countOf(`select count(*)::text as count from public.madison_audit where workspace_id = $1 and action = 'workspace.adopted'`, [
        workspaceId,
      ])) === 1;
    if (!adopted) return { ok: false, reason: `marked by the setup ${setupId}, but the workspace ${workspaceId} was not adopted in it` };
    return { ok: true, adopted: true, reason: `marked by the setup ${setupId}, and the workspace ${workspaceId} is adopted` };
  }
  const { rows: roles } = await query(`select rolname as name from pg_roles where rolname = any($1) order by 1`, [[...roleNames]]);
  const madisonNames = MADISON_ROLES.map((role) => role.name);
  const foreign = roles.filter((row) => !madisonNames.includes(String(row.name)) && row.name !== TENANT_ROLE);
  if (foreign.length)
    return {
      ok: false,
      reason: `the server already has the roles ${foreign.map((row) => String(row.name)).join(', ')}: not an install to adopt`,
    };
  // The Madison roles that exist, checked as roles.ts checks them: the old ones, and on a later attempt of the same
  // adoption the ones that its roles step made (then in cloud mode, with madison_tenant). Without madison_tenant, only
  // the old roles may exist.
  const tenant = roles.some((row) => row.name === TENANT_ROLE);
  // With madison_tenant, every role of cloud mode must be there (a missing one is a problem).
  const kept = tenant ? rolesFor(true) : MADISON_ROLES.filter((role) => roles.some((row) => row.name === role.name));
  if (!tenant && kept.some((role) => !ADOPTABLE_ROLES.includes(role.name)))
    return {
      ok: false,
      reason: `the server has ${kept.map((role) => role.name).join(', ')} without ${TENANT_ROLE}: not an install to adopt`,
    };
  if (kept.length) {
    const { rows: checked } = await query(ROLE_CHECK, [kept.map((role) => role.name)]);
    const problems = roleProblems(kept, checked as unknown as RoleCheckRow[], tenant);
    const { rows: files } = await query(
      `select r.rolname as name from pg_roles r where r.rolname = any($1) and exists (select 1 from pg_roles g
        where g.rolname in ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program') and pg_has_role(r.oid, g.oid, 'MEMBER'))`,
      [kept.map((role) => role.name)],
    );
    for (const row of files) problems.push(`${String(row.name)} may read or write the server's files`);
    if (problems.length)
      return { ok: false, reason: `the Madison login roles have powers that no Madison login may have: ${problems.join('; ')}` };
  }
  // Our schemas: every schema but Postgres's own and the host's: a schema that a host role owns (such as a managed
  // Postgres's extensions), unless this login is a member of that owner (then it is ours: a host role in `hostRoles` may be this
  // login's own owner role, such as postgres). `mine`: a role whose privileges this login has.
  const ours = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'
        and not (pg_get_userbyid(n.nspowner) = any($1::text[]) and not pg_has_role(current_user, n.nspowner, 'MEMBER'))`;
  const mine = (oid: string) => `pg_has_role(current_user, ${oid}, 'USAGE')`;
  // A login reaches the data when any role it may SET ROLE to (MEMBER, also without INHERIT) is a superuser, may
  // replicate, bypasses row-level security, may read or write the server's files, may create in the database or in a
  // schema of ours, or owns, or holds any privilege on, a table, view, column or schema of ours. Not counted: this login,
  // the Madison roles (checked above) and the host's own, named in `hostRoles`. A short-lived read role (the host's
  // query tool: valid for at most 2 hours more, or expired, a member of pg_read_all_data only, with no other power, no
  // privilege to write or to create, and owning nothing) is allowed and named in the result.
  const { rows: readers } = await query(
    `select r.rolname as name,
        (r.rolvaliduntil is not null and r.rolvaliduntil < now() + interval '2 hours'
          and not (r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls)
          and array(select g.rolname::text from pg_roles g where g.oid <> r.oid and pg_has_role(r.oid, g.oid, 'MEMBER')) = array['pg_read_all_data']
          and not exists (select 1 from pg_class c where c.relowner = r.oid)
          and not exists (select 1 from pg_namespace n where n.nspowner = r.oid)
          and not exists (select 1 from pg_proc p where p.proowner = r.oid)
          and not has_database_privilege(r.oid, current_database(), 'CREATE')
          and not exists (select 1 from pg_namespace n where ${ours} and has_schema_privilege(r.oid, n.oid, 'CREATE'))
          and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where ${ours}
            and (has_table_privilege(r.oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(r.oid, c.oid, 'INSERT, UPDATE, REFERENCES')))) as short_lived
      from pg_roles r
      where r.rolcanlogin and r.rolname <> current_user
        and not (r.rolname = any($1::text[])) and not (r.rolname = any($2::text[]))
        and exists (select 1 from pg_roles g where pg_has_role(r.oid, g.oid, 'MEMBER') and (
          g.rolsuper or g.rolreplication or g.rolbypassrls
          or g.rolname in ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program')
          or has_database_privilege(g.oid, current_database(), 'CREATE')
          or exists (select 1 from pg_namespace n where ${ours} and (n.nspowner = g.oid or has_schema_privilege(g.oid, n.oid, 'CREATE')))
          or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p', 'm', 'f', 'v') and ${ours} and (c.relowner = g.oid
              or has_table_privilege(g.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(g.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))))
      order by 1`,
    [[...hostRoles], madisonNames],
  );
  const strangers = readers.filter((row) => row.short_lived !== true).map((row) => String(row.name));
  if (strangers.length)
    return { ok: false, reason: `other logins can reach the tables (${strangers.join(', ')}): they would see every workspace's rows` };
  const shortLived = readers.filter((row) => row.short_lived === true).map((row) => String(row.name));
  // Every other way to the rows, or to change them unseen. Functions and triggers are allowed only by the names that
  // this checkout's migrations make, and a function only when this login's own role owns it. No role but this login's
  // own holds a grant on a table, column, schema or the database: Madison's roles get their reach from memberships only
  // (roles.ts), and a grant to them (TRUNCATE, REFERENCES, TRIGGER) would pass row-level security. The same goes for
  // any role a Madison role is a member of (also without INHERIT): checked through the memberships, as for other logins.
  const { rows: problems } = await query(
    `select 'a foreign table, a view or a materialized view' as problem, n.nspname || '.' || c.relname as name from pg_class c
        join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('f', 'v', 'm') and ${ours}
      union all select 'a grant to PUBLIC', n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where ${ours} and (exists (select 1 from aclexplode(c.relacl) a where a.grantee = 0)
          or exists (select 1 from pg_attribute t, aclexplode(t.attacl) a where t.attrelid = c.oid and a.grantee = 0))
      union all select 'a grant to a role other than this login''s own', n.nspname || '.' || c.relname from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where ${ours} and (exists (select 1 from aclexplode(c.relacl) a where a.grantee <> 0 and (not ${mine('a.grantee')} or pg_get_userbyid(a.grantee) = any($5::text[])))
          or exists (select 1 from pg_attribute t, aclexplode(t.attacl) a where t.attrelid = c.oid and a.grantee <> 0 and (not ${mine('a.grantee')} or pg_get_userbyid(a.grantee) = any($5::text[]))))
      union all select 'a grant to a role other than this login''s own', n.nspname from pg_namespace n
        where ${ours} and exists (select 1 from aclexplode(n.nspacl) a where a.grantee <> 0 and (not ${mine('a.grantee')} or pg_get_userbyid(a.grantee) = any($5::text[])))
      union all select 'a grant to a role other than this login''s own', d.datname from pg_database d
        where d.datname = current_database() and exists (select 1 from aclexplode(d.datacl) a where a.grantee <> 0 and (not ${mine('a.grantee')} or pg_get_userbyid(a.grantee) = any($5::text[])))
      union all select 'a Madison role that may create, or owns or holds TRUNCATE, REFERENCES or TRIGGER on a table', r.rolname
        from pg_roles r where r.rolname = any($5::text[]) and exists (select 1 from pg_roles g where pg_has_role(r.oid, g.oid, 'MEMBER') and (
          has_database_privilege(g.oid, current_database(), 'CREATE')
          or exists (select 1 from pg_namespace n where ${ours} and (n.nspowner = g.oid or has_schema_privilege(g.oid, n.oid, 'CREATE')))
          or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where ${ours} and (c.relowner = g.oid
            or has_table_privilege(g.oid, c.oid, 'TRUNCATE, REFERENCES, TRIGGER') or has_any_column_privilege(g.oid, c.oid, 'REFERENCES')))))
      union all select 'CREATE for PUBLIC', n.nspname from pg_namespace n
        where ${ours} and exists (select 1 from aclexplode(n.nspacl) a where a.grantee = 0 and a.privilege_type = 'CREATE')
      union all select 'CREATE for PUBLIC', datname from pg_database
        where datname = current_database() and exists (select 1 from aclexplode(datacl) a where a.grantee = 0 and a.privilege_type = 'CREATE')
      union all select 'a table of another owner', n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p', 'm', 'S') and ${ours} and not ${mine('c.relowner')}
      union all select 'a schema of another owner', n.nspname from pg_namespace n
        where ${ours} and not ${mine('n.nspowner')} and pg_get_userbyid(n.nspowner) <> 'pg_database_owner'
      union all select 'another table in the schema drizzle', c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'drizzle' and c.relkind in ('r', 'p', 'm', 'f', 'v') and c.relname <> '__drizzle_migrations'
      union all select 'a rule', n.nspname || '.' || c.relname || '.' || w.rulename from pg_rewrite w join pg_class c on c.oid = w.ev_class
        join pg_namespace n on n.oid = c.relnamespace where w.rulename <> '_RETURN' and ${ours}
      union all select 'a row security policy that no migration makes', n.nspname || '.' || c.relname || '.' || p.polname from pg_policy p
        join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace where ${ours} and p.polname <> $4
      union all select 'a function that no migration makes', n.nspname || '.' || p.proname from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace where ${ours}
          and not (p.proname = any($2::text[]) and ${mine('p.proowner')}
            and not exists (select 1 from pg_roles m where m.rolname = any($5::text[]) and pg_has_role(m.oid, p.proowner, 'MEMBER')))
      union all select 'a trigger that no migration makes', t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
        join pg_namespace n on n.oid = c.relnamespace where not t.tgisinternal and ${ours} and not (t.tgname = any($3::text[]))
      union all select 'a setting of the database, or of a Madison role, other than its timeouts',
          coalesce(pg_get_userbyid(nullif(s.setrole, 0)), 'every role') || ': ' || split_part(x, '=', 1)
        from pg_db_role_setting s, unnest(s.setconfig) x
        where (s.setdatabase = (select oid from pg_database where datname = current_database())
            or ((s.setrole = 0 or pg_get_userbyid(s.setrole) = any($5::text[])) and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))))
          and not (s.setrole <> 0 and pg_get_userbyid(s.setrole) = any($5::text[]) and split_part(x, '=', 1) = any($6::text[]))
      union all select 'an event trigger', evtname from pg_event_trigger
      union all select 'a publication', pubname from pg_publication
      union all select 'a replication slot', slot_name::text from pg_replication_slots where database = current_database()
      union all select 'a subscription', subname from pg_subscription where subdbid = (select oid from pg_database where datname = current_database())
      union all select 'default privileges', pg_get_userbyid(defaclrole) from pg_default_acl
      union all select 'a database of another owner', datname from pg_database where datname = current_database() and not ${mine('datdba')}
      order by 1, 2`,
    [
      [...hostRoles],
      [...migrationObjects.functions],
      [...migrationObjects.triggers],
      WORKSPACE_POLICY,
      [...madisonNames, TENANT_ROLE],
      [...new Set(MADISON_ROLES.flatMap((role) => Object.keys(role.settings)))],
    ],
  );
  if (problems.length) {
    const byProblem = new Map<string, string[]>();
    for (const row of problems) byProblem.set(String(row.problem), [...(byProblem.get(String(row.problem)) ?? []), String(row.name)]);
    return {
      ok: false,
      reason: `the database has ${[...byProblem].map(([problem, names]) => `${problem} (${names.join(', ')})`).join('; ')}`,
    };
  }
  const { rows: journalTable } = await query(`select to_regclass('drizzle.__drizzle_migrations') is not null as present`);
  if (journalTable[0]?.present !== true)
    return { ok: false, reason: 'the database has no journal of applied migrations: not an install to adopt' };
  const { rows: applied } = await query(`select created_at::text as at from drizzle.__drizzle_migrations order by id`);
  const appliedAt = applied.map((row) => String(row.at));
  if (!appliedAt.length || appliedAt.length > journal.length || appliedAt.some((at, index) => at !== String(journal[index])))
    return {
      ok: false,
      reason: `its journal of applied migrations (${appliedAt.length}) is not the start of this checkout's (${journal.length}): another version or another install`,
    };
  const { rows: tenantColumns } = await query(
    `select n.nspname as schema, c.relname as name from pg_attribute a join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      where a.attname = 'workspace_id' and a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'm') and not c.relispartition
        and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)' order by 1, 2`,
  );
  const elsewhere: string[] = [];
  for (const row of tenantColumns) {
    const name = `${quoteIdent(String(row.schema))}.${quoteIdent(String(row.name))}`;
    const count = await countOf(`select count(*)::text as count from ${name} where workspace_id is distinct from $1`, [workspaceId]);
    if (count !== 0) elsewhere.push(`${String(row.schema)}.${String(row.name)}`);
  }
  if (elsewhere.length)
    return { ok: false, reason: `${elsewhere.length} tables hold rows of another workspace than ${workspaceId}: ${elsewhere.join(', ')}` };
  const counts: Record<string, number> = {};
  for (const { schema, name } of tables)
    counts[`${schema}.${name}`] = await countOf(`select count(*)::text as count from ${quoteIdent(schema)}.${quoteIdent(name)}`);
  const filled = ADOPT_EMPTY_TABLES.filter((name) => (counts[`public.${name}`] ?? 0) !== 0);
  if (filled.length)
    return { ok: false, reason: `the tables ${filled.join(', ')} are not empty: this database was adopted or set up already`, counts };
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (total !== expectedRows)
    return {
      ok: false,
      reason: `the tables hold ${total} rows, not the ${expectedRows} typed when the run started: it changed since`,
      counts,
    };
  return {
    ok: true,
    reason: `${tables.length} tables, ${total} rows, all of the workspace ${workspaceId}; ${appliedAt.length} of ${journal.length} migrations applied${
      shortLived.length ? `; short-lived read roles of the host: ${shortLived.join(', ')}` : ''
    }`,
    counts,
  };
}

/**
 * MADISON_HOST_ROLES: the host's own login roles, by exact name and comma separated (on a managed Postgres, such as its
 * administrator, its replication login and `postgres`), which the adopt guard lets reach the tables. Empty: none.
 */
export function hostRoleNames(value = process.env.MADISON_HOST_ROLES ?? ''): string[] {
  const names = value
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of names)
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error('MADISON_HOST_ROLES must be role names, comma separated');
  return names;
}

const MIGRATION_OBJECT =
  /create\s+(?:or\s+replace\s+)?(function|(?:constraint\s+)?trigger)\s+(?:"?[a-z_][a-z0-9_]*"?\.)?"?([a-z_][a-z0-9_]*)"?/gi;

/** The names of the functions and triggers that the SQL of this checkout's migrations makes. */
export function migrationObjects(folder = new URL('../drizzle/', import.meta.url)): { functions: string[]; triggers: string[] } {
  const functions = new Set<string>();
  const triggers = new Set<string>();
  for (const file of readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort())
    // Comments out first: a name in a comment makes nothing.
    for (const [, kind, name] of readFileSync(new URL(file, folder), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\n]*/g, ' ')
      .matchAll(MIGRATION_OBJECT))
      (kind!.toLowerCase() === 'function' ? functions : triggers).add(name!.toLowerCase());
  return { functions: [...functions], triggers: [...triggers] };
}

/** The `when` of each migration in this checkout's drizzle journal, in order. */
export function journalTimes(): number[] {
  const journal = JSON.parse(readFileSync(new URL('../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: { when: number }[];
  };
  return journal.entries.map((entry) => entry.when);
}

/** The statements that write the marker of `setupId`. Run them only after checkCloudDatabase passed. */
export function markStatements(setupId: string): { text: string; values?: unknown[] }[] {
  assertSetupId(setupId);
  return [
    {
      text: `create table if not exists public.${SETUP_TABLE} (setup_id text primary key, created_at timestamptz not null default now(), adopt_checked_at timestamptz)`,
    },
    { text: `insert into public.${SETUP_TABLE} (setup_id) values ($1) on conflict do nothing`, values: [setupId] },
  ];
}

async function main(command: string | undefined, setupId = '', ...rest: string[]): Promise<void> {
  if (command !== 'check' && command !== 'mark' && command !== 'check-adopt')
    throw new Error('Usage: node packages/core/db/cloud-setup.ts check|mark <setup id>, or check-adopt <setup id> <workspace id> <rows>');
  const [workspaceId = '', rows = ''] = rest;
  if (command === 'check-adopt' && !/^[0-9]{1,12}$/.test(rows)) throw new Error('check-adopt needs the expected rows as a whole number');
  const url = process.env.MADISON_MIGRATIONS_URL;
  if (!url) throw new Error('MADISON_MIGRATIONS_URL is not set');
  const client = await connectWhenFree(
    () =>
      new pg.Client({
        connectionString: nodePostgresUrl(url),
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        application_name: 'madison-cloud-setup',
      }),
  );
  try {
    // check and mark in one transaction: mark cannot run on a database that check would refuse.
    await client.query('BEGIN');
    const query: Query = (text, values) => client.query(text, values);
    const quoteIdent = (name: string) => client.escapeIdentifier(name);
    const roleNames = [...MADISON_ROLES.map((role) => role.name), TENANT_ROLE];
    const result =
      command === 'check-adopt'
        ? await checkAdoptDatabase(query, quoteIdent, {
            setupId,
            workspaceId,
            expectedRows: Number(rows),
            journal: journalTimes(),
            roleNames,
            hostRoles: hostRoleNames(),
            migrationObjects: migrationObjects(),
          })
        : await checkCloudDatabase(query, quoteIdent, setupId, roleNames);
    // Names and numbers only: the rows of each table, so that a refusal says what is there.
    for (const [name, count] of Object.entries(result.counts ?? {})) console.log(`${name}: ${count} rows`);
    if (!result.ok) throw new Error(`Refused, nothing changed: ${result.reason}`);
    console.log(`The database may be set up: ${result.reason}`);
    if (command === 'mark') {
      for (const { text, values } of markStatements(setupId)) await client.query(text, values);
      await client.query('COMMIT');
      console.log(`Marked for the setup ${setupId}`);
    } else {
      await client.query('ROLLBACK');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main(process.argv[2], process.argv[3], ...process.argv.slice(4)).catch((error: unknown) => {
    // Only the message: a connection error can name the host and the login, never the password.
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
