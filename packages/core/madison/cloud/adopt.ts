import { eq, sql } from 'drizzle-orm';

import { newDatabaseId } from '../../api/database-id';
import type { Database } from '../../db/client';
import { ROLE_CHECK, type RoleCheckRow, roleProblems, rolesFor } from '../../db/roles';
import { madisonAdoptedUsers } from '../../db/schema/madison-adopted-users';
import { madisonAuthSessions, madisonAuthUsers, madisonAuthVerifications } from '../../db/schema/madison-auth';
import { madisonMembers, madisonWorkspaceSettings, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { WORKSPACE_ID_PATTERN, WORKSPACE_POLICY, WORKSPACE_SETTING } from '../../db/workspace-setting';
import { onAllowList } from '../allowed-emails';
import { recordAudit } from '../audit-log';
import { parseCompanyConfig } from '../company-schema';

/**
 * The adoption of an older Madison's database by a hosted Madison (MADISON_MODE=cloud): the rows that are already there
 * (all with one workspace_id) become one workspace of the cloud, and the people who signed in there become its members.
 * cloud-setup.ts calls `adoptWorkspace` in its own transaction, as the tables' owner, after the migrations and the roles,
 * and then `verifyAdopted`. Neither prints an address or a secret: an error names tables, roles and counts only.
 */

export class AdoptError extends Error {
  override name = 'AdoptError';
}

export interface AdoptReport {
  /** Every user of the older Madison, now a member of the workspace. */
  members: number;
  /** The same users, marked so a Google sign-in at the same verified address links to them once (cloud-auth.ts). */
  marked: number;
  /** The older sign-in's sessions and verifications, of another site and with no workspace: they cannot be used here. */
  sessionsDeleted: number;
  verificationsDeleted: number;
  /** The tables with workspace_id, and their rows: all of the workspace. */
  tables: number;
  rows: number;
}

/** The tables that have a workspace_id column, in name order. */
async function workspaceTables(db: Database): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(
    sql`select c.relname as name from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
          and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
        order by c.relname`,
  );
  return rows.map((row) => row.name);
}

const countRows = async (db: Database, table: string, where = sql``): Promise<number> => {
  const { rows } = await db.execute<{ count: number }>(sql`select count(*)::int as count from ${sql.identifier(table)} ${where}`);
  return rows[0]?.count ?? 0;
};

const normalEmail = (email: string) => email.trim().toLowerCase();

/**
 * The people who come with the database: each has a verified address, and that address is on the list, in full. A list for an adoption
 * has no `@domain`, so a person named everyone who joins. What is wrong when a stored user is not one of them, with their number only, or
 * null. Their rows hold a login that a hosted Madison accepts.
 */
function peopleProblem(users: readonly { email: string; emailVerified: boolean }[], allowedEmails: readonly string[]): string | null {
  const allowed = onAllowList(allowedEmails.filter((entry) => !entry.startsWith('@')));
  const off = users.filter((user) => !allowed(user.email)).length;
  const unverified = users.filter((user) => allowed(user.email) && !user.emailVerified).length;
  if (off + unverified === 0) return null;
  return `${off} of the ${users.length} users are not on the list of allowed addresses, and ${unverified} on it have no verified address`;
}

/**
 * Makes the workspace `workspaceId` of the rows that are there: its row, its settings (its name, and no ad account yet:
 * an owner chooses them in the app with the workspace's Zernio key, and the rows of the same ad account ids are its
 * history), every user as a member (the one at `ownerEmail` the owner, the others members), each marked for one link of
 * a Google sign-in, and an audit row. It deletes the older sign-in's sessions and verifications. Run it as the tables'
 * owner, in the transaction of the caller. It refuses, and changes nothing that the caller commits, when a row has
 * another workspace_id, the workspace exists already, no user has `ownerEmail`, or a user is not on `allowedEmails` with a
 * verified address: it takes over no login of a person who may not join.
 */
export async function adoptWorkspace(
  tx: Database,
  {
    workspaceId,
    name,
    ownerEmail,
    allowedEmails,
    now = new Date(),
  }: { workspaceId: string; name: string; ownerEmail: string; allowedEmails: readonly string[]; now?: Date },
): Promise<AdoptReport> {
  if (!WORKSPACE_ID_PATTERN.test(workspaceId)) throw new AdoptError('not a workspace id');
  if (!name.trim()) throw new AdoptError('the workspace needs a name');
  if (!/^[^@\s]+@[^@\s]+$/.test(ownerEmail.trim())) throw new AdoptError('the owner address is not an address');

  const [existing] = await tx.select({ id: madisonWorkspaces.id }).from(madisonWorkspaces).limit(1);
  if (existing) throw new AdoptError('the database has a workspace already: only a database with none is adopted');

  const tables = await workspaceTables(tx);
  let rows = 0;
  for (const table of tables) {
    const others = await countRows(tx, table, sql`where workspace_id is distinct from ${workspaceId}`);
    if (others > 0) throw new AdoptError(`${table} has ${others} rows of another workspace, or none`);
    rows += await countRows(tx, table);
  }

  const users = await tx
    .select({ id: madisonAuthUsers.id, email: madisonAuthUsers.email, emailVerified: madisonAuthUsers.emailVerified })
    .from(madisonAuthUsers);
  const owners = users.filter((user) => normalEmail(user.email) === normalEmail(ownerEmail));
  if (owners.length !== 1)
    throw new AdoptError(`${owners.length} users have the owner address: it must be exactly one of the ${users.length}`);
  const problem = peopleProblem(users, allowedEmails);
  if (problem)
    throw new AdoptError(
      `${problem}: put the address of each person who may join on the list. Delete everyone else from madison_auth_users: their logins go with them. A person on the list with no verified address verifies it in Zernio and logs in to the older Madison once more, which the owner must do; or delete them too, and invite them after the adoption. Then start again with the new number of rows`,
    );

  await tx.insert(madisonWorkspaces).values({ id: workspaceId, name: name.trim(), slug: workspaceId, createdAt: now, updatedAt: now });
  const settings = { workspace: { id: workspaceId, name: name.trim() }, accounts: [] };
  parseCompanyConfig({ raw: settings, source: `the settings of workspace ${workspaceId}` });
  await tx.insert(madisonWorkspaceSettings).values({ workspaceId, settings, createdAt: now, updatedAt: now });

  for (const user of users) {
    // The address a Google sign-in looks up (better-auth finds a user by the address in lower case).
    if (user.email !== normalEmail(user.email))
      await tx
        .update(madisonAuthUsers)
        .set({ email: normalEmail(user.email), updatedAt: now })
        .where(eq(madisonAuthUsers.id, user.id));
    await tx.insert(madisonMembers).values({
      id: newDatabaseId(),
      organizationId: workspaceId,
      userId: user.id,
      role: user.id === owners[0]!.id ? 'owner' : 'member',
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(madisonAdoptedUsers).values({ userId: user.id, email: normalEmail(user.email), createdAt: now, updatedAt: now });
  }

  const sessionsDeleted = (await tx.delete(madisonAuthSessions).returning({ id: madisonAuthSessions.id })).length;
  const verificationsDeleted = (await tx.delete(madisonAuthVerifications).returning({ id: madisonAuthVerifications.id })).length;

  await recordAudit(tx, {
    workspaceId,
    action: 'workspace.adopted',
    actorUserId: null,
    detail: { members: users.length, tables: tables.length, rows, sessionsDeleted, verificationsDeleted },
  });
  return { members: users.length, marked: users.length, sessionsDeleted, verificationsDeleted, tables: tables.length, rows };
}

export class VerifyError extends Error {
  override name = 'VerifyError';
}

/** The same check as db/client.ts assertHeldLogin: every table with workspace_id has row-level security and its one policy. */
const UNHELD_TABLES = sql`select c.relname as name from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
    and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
    and (not c.relrowsecurity
      or not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = ${WORKSPACE_POLICY})
      or (select count(*) from pg_policy p where p.polrelid = c.oid) <> 1)
  order by c.relname`;

/** A workspace id that no workspace has: the policy must show it nothing. */
const NO_SUCH_WORKSPACE = '_adopt-check';

/**
 * Checks an adopted database (`adoptWorkspace`) and fails, naming tables, roles and counts, on the first thing wrong:
 * - as the owner (`db`): every table with workspace_id has row-level security and its policy, and only rows of the workspace;
 *   the roles of a hosted Madison as roles.ts wants them; one owner and every user a member, each marked once, and on the
 *   list of allowed addresses with a verified one;
 * - as the web app's login (`heldDb`, madison_web, which row-level security holds): no row with no workspace set, every row
 *   with the workspace set, none with another workspace; and `madison_memberships_of` finds the owner's workspace.
 * It writes nothing: each check is a read in a transaction of its own.
 */
export async function verifyAdopted(
  db: Database,
  heldDb: Database,
  { workspaceId, allowedEmails }: { workspaceId: string; allowedEmails: readonly string[] },
): Promise<{ tables: number; rows: number }> {
  const unheld = (await db.execute<{ name: string }>(UNHELD_TABLES)).rows.map((row) => row.name);
  if (unheld.length > 0) throw new VerifyError(`no row-level security or not its one policy: ${unheld.join(', ')}`);

  const roles = rolesFor(true);
  const { rows: roleRows } = await db.execute<RoleCheckRow & Record<string, unknown>>(
    // The names are roles.ts's own constants, not input.
    sql.raw(ROLE_CHECK.replace('any($1::text[])', `any(array[${roles.map((role) => `'${role.name}'`).join(', ')}]::text[])`)),
  );
  const problems = roleProblems(roles, roleRows, true);
  if (problems.length > 0) throw new VerifyError(`roles: ${problems.join('; ')}`);

  const tables = await workspaceTables(db);
  const counts = new Map<string, number>();
  for (const table of tables) {
    const others = await countRows(db, table, sql`where workspace_id is distinct from ${workspaceId}`);
    if (others > 0) throw new VerifyError(`${table}: ${others} rows of another workspace, or none`);
    counts.set(table, await countRows(db, table));
  }

  const [people] = (
    await db.execute<{ users: number; members: number; owners: number; marked: number }>(
      sql`select (select count(*)::int from madison_auth_users) as users,
            (select count(*)::int from madison_members where workspace_id = ${workspaceId}) as members,
            (select count(*)::int from madison_members where workspace_id = ${workspaceId} and role = 'owner') as owners,
            (select count(*)::int from madison_adopted_users) as marked`,
    )
  ).rows;
  if (!people || people.owners !== 1 || people.members !== people.users || people.marked !== people.users)
    throw new VerifyError(
      `members: ${people?.users ?? 0} users, ${people?.members ?? 0} members, ${people?.owners ?? 0} owners, ${people?.marked ?? 0} marked`,
    );

  const problem = peopleProblem(
    await db.select({ email: madisonAuthUsers.email, emailVerified: madisonAuthUsers.emailVerified }).from(madisonAuthUsers),
    allowedEmails,
  );
  if (problem)
    throw new VerifyError(`${problem}: correct the list, or delete those people from madison_auth_users, and run the check again`);

  const seenBy = async (setting: string | null) =>
    heldDb.transaction(async (tx) => {
      if (setting !== null) await tx.execute(sql`select set_config(${WORKSPACE_SETTING}, ${setting}, true)`);
      const seen = new Map<string, number>();
      for (const table of tables) seen.set(table, await countRows(tx as unknown as Database, table));
      return seen;
    });
  for (const [setting, expected] of [
    [null, () => 0],
    [workspaceId, (table: string) => counts.get(table) ?? 0],
    [NO_SUCH_WORKSPACE, () => 0],
  ] as const) {
    const seen = await seenBy(setting);
    for (const table of tables) {
      const want = expected(table);
      if (seen.get(table) !== want)
        throw new VerifyError(
          `${table}: the web login sees ${seen.get(table)} rows ${setting === null ? 'with no workspace set' : setting === workspaceId ? 'in the workspace' : 'in another workspace'}, not ${want}`,
        );
    }
  }

  const [owner] = await db.select({ userId: madisonMembers.userId }).from(madisonMembers).where(eq(madisonMembers.role, 'owner')).limit(1);
  const { rows: memberships } = await heldDb.execute<{ workspace_id: string }>(
    sql`select workspace_id from public.madison_memberships_of(${owner?.userId ?? ''})`,
  );
  if (!memberships.some((row) => row.workspace_id === workspaceId))
    throw new VerifyError('madison_memberships_of does not find the owner in the workspace through the web login');

  return { tables: tables.length, rows: [...counts.values()].reduce((sum, count) => sum + count, 0) };
}
