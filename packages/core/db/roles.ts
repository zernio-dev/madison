/**
 * Madison's login roles, one per caller (db/README.md › Roles). Creates each role that is missing and sets its
 * password, grants and timeouts, so running it again only brings the roles back to this file. It never takes `madison_tenant`
 * away from the app roles (README.md › Row-level security), and always from `madison_staff`. Run it on a
 * database after the baseline migration, with that database's env file (mode 600), so no password reaches the command line or
 * the shell history:
 *
 *   node --env-file <env file> packages/core/db/roles.ts
 *
 * The file holds MADISON_MIGRATIONS_URL (the `postgres` connection) and one password per role (`passwordEnv` below).
 * The roles are created by SQL, so a database host's own settings page may not show them, and `postgres` manages them. No role but `postgres` owns or alters a table: pg_read_all_data and pg_write_all_data give
 * DML on every table, present and future, and no DDL.
 */
import pg from 'pg';
import { nodePostgresUrl } from './connection-string.ts';
import { cloudMode } from '../madison/install-mode.ts';
import { TENANT_ROLE } from './workspace-setting.ts';

export interface MadisonRole {
  name: string;
  /** The env variable that holds this role's password. */
  passwordEnv: string;
  /** Predefined Postgres roles it joins. */
  memberOf: readonly string[];
  /** `ALTER ROLE ... SET` values. */
  settings: Readonly<Record<string, string>>;
  /**
   * A hosted Madison with many workspaces only: elsewhere `roles.ts` does not make it, and needs no password for it.
   */
  cloudOnly?: boolean;
  /**
   * In cloud mode, not a member of `madison_tenant`: row-level security does not hold it, so it reads every workspace's
   * rows. `tenantStatements` takes the membership away from it.
   */
  unheld?: boolean;
}

const APP_TIMEOUTS = { statement_timeout: '60s', lock_timeout: '10s', idle_in_transaction_session_timeout: '60s' };

export const MADISON_ROLES: readonly MadisonRole[] = [
  // Web app: reads and writes every Madison table.
  { name: 'madison_web', passwordEnv: 'MADISON_WEB_PASSWORD', memberOf: ['pg_read_all_data', 'pg_write_all_data'], settings: APP_TIMEOUTS },
  // Scheduler: reads and writes every Madison table.
  {
    name: 'madison_scheduler',
    passwordEnv: 'MADISON_SCHEDULER_PASSWORD',
    memberOf: ['pg_read_all_data', 'pg_write_all_data'],
    settings: APP_TIMEOUTS,
  },
  // Staff (a hosted Madison only): the admin page's reads across all workspaces and the kill switch (limits/pg.ts ›
  // getStaffDb, MADISON_STAFF_DATABASE_URL). Not held by row-level security, so it is never a member of madison_tenant.
  {
    name: 'madison_staff',
    passwordEnv: 'MADISON_STAFF_PASSWORD',
    memberOf: ['pg_read_all_data', 'pg_write_all_data'],
    settings: APP_TIMEOUTS,
    cloudOnly: true,
    unheld: true,
  },
];

/** The roles that `roles.ts` makes for an install of this mode. */
export const rolesFor = (cloud: boolean): MadisonRole[] => MADISON_ROLES.filter((role) => cloud || !role.cloudOnly);

/**
 * The statements that bring one role to its definition. Names and values come from this file; the password arrives
 * already quoted (`escapeLiteral`). Every statement can run again: CREATE ROLE only when the role is missing, and
 * GRANT, ALTER ROLE ... PASSWORD and ALTER ROLE ... SET replace what is there.
 */
export function roleStatements(role: MadisonRole, quotedPassword: string): string[] {
  return [
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role.name}') THEN CREATE ROLE ${role.name}; END IF; END $$`,
    `ALTER ROLE ${role.name} WITH LOGIN PASSWORD ${quotedPassword}`,
    `GRANT ${role.memberOf.join(', ')} TO ${role.name}`,
    ...Object.entries(role.settings).map(([key, value]) => `ALTER ROLE ${role.name} SET ${key} = '${value}'`),
  ];
}

/** The functions of migration 0020 that give a person's workspaces and a link's invite. */
const MEMBERSHIP_FUNCTIONS = 'public.madison_memberships_of(text), public.madison_invite_by_token(text)';
/** The function of migration 0022 that gives the invites that wait for a person: for the web app's login alone. */
const WAITING_INVITES = 'public.madison_invites_of_person(text)';
/** The function of migration 0024 that says whether staff stopped the whole service (limits/service-stop.ts). */
const SERVICE_STOPPED = 'public.madison_service_stopped()';

/**
 * A hosted Madison with many workspaces (MADISON_MODE=cloud in the env file): the group role `madison_tenant`, and each
 * login role a member of it, so row-level security holds them (schema-helpers.ts › workspaceRowSecurity). Without it no
 * login is held, and every role sees every row as before. An `unheld` role (staff) is taken out of it, also when a person
 * put it in.
 */
export function tenantStatements(roles: readonly MadisonRole[]): string[] {
  const held = roles.filter((role) => !role.unheld).map((role) => role.name);
  const unheld = roles.filter((role) => role.unheld).map((role) => role.name);
  return [
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${TENANT_ROLE}') THEN CREATE ROLE ${TENANT_ROLE} NOLOGIN; END IF; END $$`,
    ...(held.length > 0 ? [`GRANT ${TENANT_ROLE} TO ${held.join(', ')}`] : []),
    ...(unheld.length > 0 ? [`REVOKE ${TENANT_ROLE} FROM ${unheld.join(', ')}`] : []),
    // The two reads before a workspace is known (migration 0020), for the held logins only. Again here: the migration
    // grants it only when madison_tenant was there before it.
    `DO $$ BEGIN IF to_regprocedure('public.madison_memberships_of(text)') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION ${MEMBERSHIP_FUNCTIONS} TO ${TENANT_ROLE}; END IF; END $$`,
    `DO $$ BEGIN IF to_regprocedure('${SERVICE_STOPPED}') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION ${SERVICE_STOPPED} TO ${TENANT_ROLE}; END IF; END $$`,
    ...(held.includes('madison_web')
      ? [
          `DO $$ BEGIN IF to_regprocedure('${WAITING_INVITES}') IS NOT NULL THEN GRANT EXECUTE ON FUNCTION ${WAITING_INVITES} TO madison_web; END IF; END $$`,
        ]
      : []),
  ];
}

/** Each role's attributes and its membership of `madison_tenant` (`$1`: the names), for `roleProblems`. */
export const ROLE_CHECK = `select r.rolname as name, r.rolsuper as super, r.rolcreaterole as createrole, r.rolcreatedb as createdb,
  r.rolbypassrls as bypassrls, r.rolreplication as replication,
  exists (select 1 from pg_roles t where t.rolname = '${TENANT_ROLE}' and pg_has_role(r.oid, t.oid, 'member')) as tenant,
  exists (select 1 from pg_roles p where p.oid <> r.oid and pg_has_role(r.oid, p.oid, 'member') and (p.rolsuper or p.rolcreaterole
    or p.rolcreatedb or p.rolbypassrls or p.rolreplication
    or p.oid = (select c.relowner from pg_class c where c.relname = 'madison_state' and c.relnamespace = 'public'::regnamespace)))
    as powerful_member,
  coalesce(r.oid = (select c.relowner from pg_class c where c.relname = 'madison_state' and c.relnamespace = 'public'::regnamespace), false)
    as owner
from pg_roles r where r.rolname = any($1::text[])`;

export interface RoleCheckRow {
  name: string;
  super: boolean;
  createrole: boolean;
  createdb: boolean;
  bypassrls: boolean;
  replication: boolean;
  tenant: boolean;
  /**
   * A member (also through other roles) of a role with one of those powers, or of the tables' owner: it can `SET ROLE` to
   * it and have them.
   */
  powerful_member: boolean;
  /** The owner of the tables itself: it may change them, and row-level security does not hold it. */
  owner: boolean;
}

/**
 * What is wrong with the roles as Postgres has them, in words without a password: a missing role, a power that no login of
 * Madison may have (it would pass row-level security or make other roles), and in cloud mode a held role that is not a
 * member of `madison_tenant`, or an `unheld` one that is. `roles.ts` never grants those powers; a person may have.
 */
export function roleProblems(roles: readonly MadisonRole[], rows: readonly RoleCheckRow[], cloud: boolean): string[] {
  const problems: string[] = [];
  for (const role of roles) {
    const row = rows.find((found) => found.name === role.name);
    if (!row) {
      problems.push(`${role.name} is missing`);
      continue;
    }
    const powers = (['super', 'createrole', 'createdb', 'bypassrls', 'replication'] as const).filter((power) => row[power]);
    if (powers.length > 0) problems.push(`${role.name} has ${powers.map((power) => (power === 'super' ? 'superuser' : power)).join(', ')}`);
    if (row.powerful_member && !row.super) problems.push(`${role.name} is a member of a role with such a power, or of the tables' owner`);
    if (row.owner) problems.push(`${role.name} owns the tables`);
    if (cloud && role.unheld && row.tenant) problems.push(`${role.name} is a member of ${TENANT_ROLE}`);
    if (cloud && !role.unheld && !row.tenant) problems.push(`${role.name} is not a member of ${TENANT_ROLE}`);
  }
  return problems;
}

async function main(): Promise<void> {
  const url = process.env.MADISON_MIGRATIONS_URL;
  if (!url) throw new Error('MADISON_MIGRATIONS_URL is not set: pass an env file with --env-file');
  const cloud = cloudMode();
  const roles = rolesFor(cloud);
  const missing = roles.filter((role) => !process.env[role.passwordEnv]).map((role) => role.passwordEnv);
  if (missing.length) throw new Error(`Missing in the env file: ${missing.join(', ')}`);

  const client = new pg.Client({ connectionString: nodePostgresUrl(url) });
  await client.connect();
  try {
    for (const role of roles) {
      await client.query('BEGIN');
      for (const statement of roleStatements(role, client.escapeLiteral(process.env[role.passwordEnv]!))) {
        await client.query(statement);
      }
      await client.query('COMMIT');
      console.log(`${role.name}: up to date`);
    }
    if (cloud) {
      for (const statement of tenantStatements(roles)) await client.query(statement);
      const held = roles.filter((role) => !role.unheld).map((role) => role.name);
      console.log(`${TENANT_ROLE}: ${held.join(', ')}`);
    }
    // After the work, as Postgres has the roles: a person may have given one a power that it must not have.
    const { rows } = await client.query<RoleCheckRow>(ROLE_CHECK, [roles.map((role) => role.name)]);
    const problems = roleProblems(roles, rows, cloud);
    if (problems.length > 0)
      throw new Error(
        `The roles are not safe to use: ${problems.join('; ')}. Fix them as postgres (a membership that another role granted goes only with REVOKE ... GRANTED BY that role), then run this again`,
      );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    // Only the message: a pg error can carry the failed statement, and ALTER ROLE ... PASSWORD holds the password.
    console.error((error as Error).message);
    process.exitCode = 1;
  });
}
