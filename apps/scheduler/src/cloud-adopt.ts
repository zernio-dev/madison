/**
 * The adopt mode of cloud-db-setup (.github/workflows/cloud-db-setup.yml), after the migrations and the roles:
 *
 *   pnpm cloud-adopt adopt <setup id> <workspace id> <rows>
 *   pnpm cloud-adopt verify <setup id>
 *
 * adopt: one transaction as the migrations login (MADISON_MIGRATIONS_URL). It locks every table this login owns against
 * writes (waiting 10 seconds at most), runs the adopt guard again (checkAdoptDatabase, now after the migrations and the
 * roles), adopts the workspace (@madison/core/madison/cloud/adopt: its owner is the user at ADOPT_OWNER_EMAIL, its name
 * ADOPT_WORKSPACE_NAME, and every stored user must be on the list ADOPT_ALLOWED_EMAILS), writes the setup's marker and commits. If the guard or the adoption fails, nothing is kept.
 * When the marker and the adopted workspace are there already, it changes nothing.
 *
 * verify: checks every adopted workspace as the owner and as madison_web (MADISON_WEB_PASSWORD), which row-level
 * security holds (verifyAdopted), until one check has passed; with none, it passes. madison_web's login is named as the migrations login is: see
 * `roleLoginUrl`. cloud-db-setup runs it in both modes, before the Hyperdrive configs.
 *
 * Both print names and counts only, never an address or a password (`safeMessage`; a failed connection's message can
 * name the host).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { checkAdoptDatabase, hostRoleNames, journalTimes, markStatements, migrationObjects } from '@madison/core/db/cloud-setup';
import { nodePostgresUrl } from '@madison/core/db/connection-string';
import { MADISON_ROLES } from '@madison/core/db/roles';
import { TENANT_ROLE } from '@madison/core/db/workspace-setting';
import { type AdoptReport, adoptWorkspace, verifyAdopted } from '@madison/core/madison/cloud/adopt';

type Env = Record<string, string | undefined>;

const CONNECT_TIMEOUT_MS = 10_000;

/**
 * The URL of another role's login on the server of `databaseUrl`. Some hosted Postgres servers route a connection by
 * its login name, `<role>.<branch>`: each role's login then takes the migrations login's suffix, everything from its
 * first dot (as scripts/cloud/hyperdrive.mjs does for the Hyperdrive configs).
 */
export function roleLoginUrl(databaseUrl: string, role: string, password: string): string {
  const url = new URL(databaseUrl);
  const login = decodeURIComponent(url.username);
  const dot = login.indexOf('.');
  url.username = encodeURIComponent(`${role}${dot > 0 ? login.slice(dot) : ''}`);
  url.password = encodeURIComponent(password);
  return url.toString();
}

export type AdoptOptions = {
  setupId: string;
  workspaceId: string;
  expectedRows: number;
  name: string;
  ownerEmail: string;
  /** Who may join: the older install's allowedEmails. */
  allowedEmails: readonly string[];
  /** The Madison role names the guard checks (roles.ts's, and madison_tenant). */
  roleNames: readonly string[];
  /** The host's own roles, by exact name (MADISON_HOST_ROLES). */
  hostRoles: readonly string[];
};

/**
 * The adoption on a connected client, in one transaction that it commits only when everything passed. Returns null
 * when the database is adopted already (nothing changed), else the adoption's report.
 */
export async function adoptInTransaction(client: pg.Client, options: AdoptOptions): Promise<AdoptReport | null> {
  // READ COMMITTED whatever the login's or the server's default: each statement sees what the locks hold still.
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    await client.query(`set local lock_timeout = '10s'`);
    // Every table this login owns, in any schema but the server's own: no other session writes until the commit.
    const { rows: tables } = await client.query<{ schema: string; name: string }>(
      `select n.nspname as schema, c.relname as name from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'
          and pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
        order by 1, 2`,
    );
    if (tables.length > 0)
      await client.query(
        `lock table ${tables.map((table) => `${client.escapeIdentifier(table.schema)}.${client.escapeIdentifier(table.name)}`).join(', ')} in share row exclusive mode`,
      );
    const check = await checkAdoptDatabase(
      (text, values) => client.query(text, values),
      (name) => client.escapeIdentifier(name),
      {
        setupId: options.setupId,
        workspaceId: options.workspaceId,
        expectedRows: options.expectedRows,
        journal: journalTimes(),
        roleNames: options.roleNames,
        hostRoles: options.hostRoles,
        migrationObjects: migrationObjects(),
      },
    );
    if (!check.ok) throw new Error(`Refused, nothing changed: ${check.reason}`);
    if (check.adopted) {
      await client.query('ROLLBACK');
      return null;
    }
    // The adoption names the tables without a schema: only public and the server's own may resolve them.
    await client.query('set local search_path = pg_catalog, public');
    const report = await adoptWorkspace(drizzle(client, { casing: 'snake_case' }), {
      workspaceId: options.workspaceId,
      name: options.name,
      ownerEmail: options.ownerEmail,
      allowedEmails: options.allowedEmails,
    });
    for (const { text, values } of markStatements(options.setupId)) await client.query(text, values);
    await client.query('COMMIT');
    return report;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

function connect(url: string): pg.Client {
  return new pg.Client({
    connectionString: nodePostgresUrl(url),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: 'madison-cloud-adopt',
  });
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** ADOPT_ALLOWED_EMAILS: the full address of each person who may join, with a comma, a space or a new line between them. No `@domain`. */
export function allowedEmailsOf(env: Env): string[] {
  const entries = required(env, 'ADOPT_ALLOWED_EMAILS')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  const wrong = entries.filter((entry) => !/^[^@\s]+@[^@\s]+$/.test(entry)).length;
  if (wrong > 0) throw new Error(`${wrong} entries of ADOPT_ALLOWED_EMAILS are not a full address`);
  return entries;
}

async function adopt(env: Env, [setupId = '', workspaceId = '', rows = '']: string[]): Promise<void> {
  if (!/^[0-9]{1,12}$/.test(rows)) throw new Error('adopt needs the expected rows as a whole number');
  const client = connect(required(env, 'MADISON_MIGRATIONS_URL'));
  await client.connect();
  try {
    const report = await adoptInTransaction(client, {
      setupId,
      workspaceId,
      expectedRows: Number(rows),
      name: required(env, 'ADOPT_WORKSPACE_NAME'),
      ownerEmail: required(env, 'ADOPT_OWNER_EMAIL'),
      allowedEmails: allowedEmailsOf(env),
      roleNames: [...MADISON_ROLES.map((role) => role.name), TENANT_ROLE],
      hostRoles: hostRoleNames(env.MADISON_HOST_ROLES ?? ''),
    });
    if (!report) {
      console.log(`The workspace ${workspaceId} is adopted already (the marker of the setup ${setupId}): nothing changed`);
      return;
    }
    console.log(
      `Adopted the workspace ${workspaceId}: ${report.tables} tables, ${report.rows} rows, ${report.members} members (${report.marked} marked), ` +
        `${report.sessionsDeleted} sessions and ${report.verificationsDeleted} verifications of the older login deleted; marked for the setup ${setupId}`,
    );
  } finally {
    await client.end();
  }
}

/**
 * Checks the adopted workspaces (their 'workspace.adopted' audit rows), in either mode of cloud-db-setup, until one check
 * has passed: a run without the adopt input after an adoption whose check failed makes no config either. A pass is kept
 * on the setup's marker (adopt_checked_at), because later the hosted service has other workspaces and users, which the
 * check of the adoption would refuse: the runs after it (a rotation of the passwords) skip it. A database that no
 * adoption made passes with nothing to check, and the madison_web login is then not used.
 */
export type AdoptChecksDue = { workspaceIds: string[]; reason: string };

/**
 * The adopted workspaces whose check is still due, on the owner's connection: none when no adoption was made, or when
 * a check passed already (adopt_checked_at on the setup's marker). Adopted workspaces without the marker fail.
 */
export async function adoptChecksDue(owner: pg.Client, setupId: string): Promise<AdoptChecksDue> {
  const { rows } = await owner.query<{ id: string }>(
    `select distinct workspace_id as id from public.madison_audit where action = 'workspace.adopted' order by 1`,
  );
  if (rows.length === 0) return { workspaceIds: [], reason: 'No adopted workspace: nothing to check' };
  // The marker's table has the column since markStatements made it, in the adopt transaction: no DDL here.
  const { rows: marks } = await owner.query<{ checked: boolean }>(
    'select adopt_checked_at is not null as checked from public.madison_cloud_setup where setup_id = $1',
    [setupId],
  );
  if (marks.length !== 1) throw new Error(`The database has adopted workspaces but no marker of the setup ${setupId}`);
  if (marks[0]!.checked)
    return { workspaceIds: [], reason: `The adoption passed its check already (the marker of the setup ${setupId}): nothing to check` };
  return { workspaceIds: rows.map((row) => row.id), reason: `${rows.length} adopted workspaces to check` };
}

/** Keeps on the setup's marker that the adoption's check passed: later runs skip it (adoptChecksDue). */
export async function markAdoptChecked(owner: pg.Client, setupId: string): Promise<void> {
  const { rowCount } = await owner.query('update public.madison_cloud_setup set adopt_checked_at = now() where setup_id = $1', [setupId]);
  if (rowCount !== 1) throw new Error(`No marker of the setup ${setupId} to keep the check on`);
}

async function verify(vars: Env, setupId: string): Promise<void> {
  const url = required(vars, 'MADISON_MIGRATIONS_URL');
  const owner = connect(url);
  await owner.connect();
  try {
    await owner.query('set search_path = pg_catalog, public');
    const due = await adoptChecksDue(owner, setupId);
    if (due.workspaceIds.length === 0) {
      console.log(due.reason);
      return;
    }
    const allowedEmails = allowedEmailsOf(vars);
    const held = connect(roleLoginUrl(url, 'madison_web', required(vars, 'MADISON_WEB_PASSWORD')));
    await held.connect();
    try {
      for (const id of due.workspaceIds) {
        const result = await verifyAdopted(drizzle(owner, { casing: 'snake_case' }), drizzle(held, { casing: 'snake_case' }), {
          workspaceId: id,
          allowedEmails,
        });
        console.log(`The adopted workspace ${id} checks out as the owner and as madison_web: ${result.tables} tables, ${result.rows} rows`);
      }
    } finally {
      await held.end();
    }
    await markAdoptChecked(owner, setupId);
  } finally {
    await owner.end();
  }
}

/**
 * What a failure may print. Drizzle's query error carries the query's parameters in its message (an address, for one),
 * so only its cause's message is kept, with the constraint's name: for the writes here (text columns, no RAISE)
 * Postgres puts a row's values in `detail`, not in the message. Other errors name tables, roles and counts; a connection error can name the host, never a password.
 */
export function safeMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'an error that is not an Error';
  if (!('params' in error) && !('query' in error)) return error.message;
  const cause = error.cause as (Error & { constraint?: string }) | undefined;
  if (!(cause instanceof Error)) return 'a query failed';
  return cause.constraint ? `${cause.message} (constraint ${cause.constraint})` : cause.message;
}

async function main(env: Env, [command, ...args]: string[]): Promise<void> {
  if (command === 'adopt') return adopt(env, args);
  if (command === 'verify' && args.length === 1) return verify(env, args[0]!);
  throw new Error('Usage: pnpm cloud-adopt adopt <setup id> <workspace id> <rows>, or verify <setup id>');
}

// As rotate-keys.ts: under tsx, import.meta.main is not set.
if (process.argv[1]?.endsWith('cloud-adopt.ts')) {
  main(process.env, process.argv.slice(2)).catch((error: unknown) => {
    console.error(safeMessage(error));
    process.exitCode = 1;
  });
}
