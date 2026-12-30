import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, type SQL, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { madisonAuthAccounts, madisonAuthUsers } from '../../db/schema/madison-auth';
import { madisonInvites, madisonMembers, type MadisonMemberRole, madisonWorkspaces } from '../../db/schema/madison-tenancy';
import { WORKSPACE_SETTING } from '../../db/workspace-setting';
import { recordAudit } from '../audit-log';
import type { MadisonQueries } from '../types';
import { type AccessLevel, hasRight, levelOf, type Right, ROLE_OF_LEVEL } from './levels';

/**
 * The people of a workspace in a hosted Madison with many workspaces: its members (one owner, and teammates with an access level,
 * levels.ts) and the invites that the owner sent. Row-level security holds both tables, so every read and write here runs in the workspace's transaction
 * (`withMadisonWorkspace`), and the two reads before a workspace is known go through the narrow functions of the migration:
 * `madison_memberships_of` (the workspaces of one person) and `madison_invite_by_token` (the one invite of a link).
 */

type Queries = Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;
/** A database in one workspace: `withWorkspace` gives one. */
export interface MembersDb extends Queries {
  transaction<T>(run: (tx: Queries) => Promise<T>): Promise<T>;
}
/** Opens the workspace's transaction (db/client.ts › withWorkspace). */
export type OpenWorkspace = <T>(workspaceId: string, run: (db: MembersDb) => Promise<T>) => Promise<T>;

/** Why a change cannot be made: the route turns each into a fixed answer. */
export type MembersProblem =
  | 'not-owner'
  | 'bad-email'
  | 'already-member'
  | 'too-many'
  | 'too-many-today'
  | 'not-found'
  | 'expired'
  | 'used'
  | 'unverified'
  | 'other-email'
  | 'other-workspace'
  | 'own-used'
  | 'last-owner'
  | 'owner-level'
  | 'bad-level';

export class MembersError extends Error {
  constructor(readonly problem: MembersProblem) {
    super(`members: ${problem}`);
    this.name = 'MembersError';
  }
}

/** How long an invite link works. */
const INVITE_DAYS = 7;
/** At most this many people per workspace, members and open invites together. */
const MAX_PEOPLE = 20;
/** At most this many new invites per workspace in 24 hours, the canceled ones too: each one makes a row and shows at a login. */
const MAX_INVITES_A_DAY = 50;

/** The token of an invite link: 32 random bytes, base64url. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const EMAIL_PATTERN = /^[^@\s]{1,64}@[^@\s]{1,255}$/;

/** The id of an invite: the SHA-256 of its link's token. The table never holds the token, so a read of it opens no invite. */
export const inviteIdOf = (token: string): string => createHash('sha256').update(token).digest('hex');

export type Member = { userId: string; name: string; email: string; role: MadisonMemberRole; since: Date };
export type Invite = { id: string; email: string; role: MadisonMemberRole; expiresAt: Date; invitedBy: string };
export type Person = { id: string; email: string; emailVerified: boolean };

/** The role of `userId` in the workspace, or null for no member. `db` is the workspace's (row-level security). */
export async function roleOf(db: Pick<Queries, 'select'>, workspaceId: string, userId: string): Promise<MadisonMemberRole | null> {
  const m = madisonMembers;
  const [row] = await db
    .select({ role: m.role })
    .from(m)
    .where(and(eq(m.organizationId, workspaceId), eq(m.userId, userId)))
    .limit(1);
  return row?.role ?? null;
}

/** The role of the person with this address in the workspace, or null for no member. `db` is the workspace's (row-level security). */
export async function roleOfEmail(db: Pick<Queries, 'select'>, workspaceId: string, email: string): Promise<MadisonMemberRole | null> {
  const m = madisonMembers;
  const u = madisonAuthUsers;
  const [row] = await db
    .select({ role: m.role })
    .from(m)
    .innerJoin(u, eq(u.id, m.userId))
    .where(and(eq(m.organizationId, workspaceId), eq(sql`lower(${u.email})`, email.trim().toLowerCase())))
    .limit(1);
  return row?.role ?? null;
}

/** Whether this person is in the workspace now and has the right (levels.ts). `who`: their user id, or their address. */
export async function memberHasRight(
  db: Pick<Queries, 'select'>,
  workspaceId: string,
  who: { userId: string } | { email: string },
  right: Right,
): Promise<boolean> {
  return hasRight(await ('email' in who ? roleOfEmail(db, workspaceId, who.email) : roleOf(db, workspaceId, who.userId)), right);
}

async function requireOwner(db: Queries, workspaceId: string, userId: string): Promise<void> {
  if ((await roleOf(db, workspaceId, userId)) !== 'owner') throw new MembersError('not-owner');
}

/** The members of the workspace, oldest first, and the invites that still work. Any member may read them. */
export async function listPeople(
  db: MembersDb,
  workspaceId: string,
  userId: string,
  now = new Date(),
): Promise<{ you: MadisonMemberRole; members: Member[]; invites: Invite[] }> {
  const you = await roleOf(db, workspaceId, userId);
  if (!you) throw new MembersError('not-found');
  const m = madisonMembers;
  const u = madisonAuthUsers;
  const members = await db
    .select({ userId: m.userId, name: u.name, email: u.email, role: m.role, since: m.createdAt })
    .from(m)
    .innerJoin(u, eq(u.id, m.userId))
    .where(eq(m.organizationId, workspaceId))
    .orderBy(asc(m.createdAt), asc(m.userId));
  const i = madisonInvites;
  const invites = await db
    .select({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt, invitedBy: i.inviterId })
    .from(i)
    .where(and(eq(i.organizationId, workspaceId), eq(i.status, 'pending'), gt(i.expiresAt, now)))
    .orderBy(asc(i.createdAt), asc(i.id));
  return { you, members, invites: invites.map((invite) => ({ ...invite, role: invite.role ?? 'member' })) };
}

/** The ways that each member of the workspace has signed in with (`google`, `zernio`), by user id. The route shows them to an owner only. */
export async function signInWaysOf(db: Pick<Queries, 'select'>, workspaceId: string): Promise<Map<string, string[]>> {
  const m = madisonMembers;
  const a = madisonAuthAccounts;
  const rows = await db
    .select({ userId: a.userId, way: a.providerId })
    .from(a)
    .innerJoin(m, eq(m.userId, a.userId))
    .where(eq(m.organizationId, workspaceId))
    .orderBy(asc(a.providerId));
  const ways = new Map<string, string[]>();
  for (const { userId, way } of rows) ways.set(userId, [...(ways.get(userId) ?? []), way]);
  return ways;
}

/**
 * An owner invites an address, with the access level that the person gets when they join. The answer holds the link's token once: the table keeps only its SHA-256. An
 * open invite to the same address is canceled: the new link replaces it.
 */
export async function createInvite(
  db: MembersDb,
  { workspaceId, inviterId, email, level }: { workspaceId: string; inviterId: string; email: string; level: AccessLevel },
  now = new Date(),
): Promise<{ invite: Invite; token: string }> {
  const role = ROLE_OF_LEVEL[level];
  if (!role) throw new MembersError('bad-level');
  const address = email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(address)) throw new MembersError('bad-email');
  return db.transaction(async (tx) => {
    // One change of the workspace's people at a time: the count below stays true until the end.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_people'), hashtext(${workspaceId}))`);
    await requireOwner(tx, workspaceId, inviterId);
    const m = madisonMembers;
    const u = madisonAuthUsers;
    const [member] = await tx
      .select({ userId: m.userId })
      .from(m)
      .innerJoin(u, eq(u.id, m.userId))
      .where(and(eq(m.organizationId, workspaceId), eq(u.email, address)))
      .limit(1);
    if (member) throw new MembersError('already-member');
    const i = madisonInvites;
    const open = and(eq(i.organizationId, workspaceId), eq(i.status, 'pending'), gt(i.expiresAt, now));
    await tx
      .update(i)
      .set({ status: 'canceled', updatedAt: now })
      .where(and(open, eq(i.email, address)));
    const [members] = await tx.select({ count: count() }).from(m).where(eq(m.organizationId, workspaceId));
    const [invites] = await tx.select({ count: count() }).from(i).where(open);
    if ((members?.count ?? 0) + (invites?.count ?? 0) >= MAX_PEOPLE) throw new MembersError('too-many');
    const since = new Date(now.getTime() - 86_400_000);
    const [made] = await tx
      .select({ count: count() })
      .from(i)
      .where(and(eq(i.organizationId, workspaceId), gt(i.createdAt, since)));
    if ((made?.count ?? 0) >= MAX_INVITES_A_DAY) throw new MembersError('too-many-today');
    const token = randomBytes(32).toString('base64url');
    const invite: Invite = {
      id: inviteIdOf(token),
      email: address,
      role,
      expiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000),
      invitedBy: inviterId,
    };
    await tx.insert(i).values({
      id: invite.id,
      organizationId: workspaceId,
      email: address,
      role,
      status: 'pending',
      expiresAt: invite.expiresAt,
      inviterId,
      createdAt: now,
      updatedAt: now,
    });
    await recordAudit(tx, { workspaceId, action: 'member.invited', actorUserId: inviterId, detail: { role } });
    return { invite, token };
  });
}

/** An owner cancels an open invite of the workspace. */
export async function cancelInvite(
  db: MembersDb,
  { workspaceId, actorId, inviteId }: { workspaceId: string; actorId: string; inviteId: string },
  now = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    await requireOwner(tx, workspaceId, actorId);
    const i = madisonInvites;
    const canceled = await tx
      .update(i)
      .set({ status: 'canceled', updatedAt: now })
      .where(and(eq(i.id, inviteId), eq(i.organizationId, workspaceId), eq(i.status, 'pending')))
      .returning({ id: i.id });
    if (canceled.length === 0) throw new MembersError('not-found');
  });
}

/**
 * An owner sets the access level of a teammate. It counts at the person's next action: every check reads the role then. The owner has no
 * level, so nobody makes a second owner here, and the owner stays. A level that the person has already changes nothing.
 */
export async function setLevel(
  db: MembersDb,
  { workspaceId, actorId, userId, level }: { workspaceId: string; actorId: string; userId: string; level: AccessLevel },
  now = new Date(),
): Promise<void> {
  const next = ROLE_OF_LEVEL[level];
  if (!next) throw new MembersError('bad-level');
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_people'), hashtext(${workspaceId}))`);
    await requireOwner(tx, workspaceId, actorId);
    const role = await roleOf(tx, workspaceId, userId);
    if (!role) throw new MembersError('not-found');
    if (role === 'owner') throw new MembersError('owner-level');
    if (levelOf(role) === level) return;
    const m = madisonMembers;
    await tx
      .update(m)
      .set({ role: next, updatedAt: now })
      .where(and(eq(m.organizationId, workspaceId), eq(m.userId, userId)));
    await recordAudit(tx, {
      workspaceId,
      action: 'member.role_changed',
      actorUserId: actorId,
      detail: { userId, from: role, to: next },
    });
  });
}

/** An owner removes a member. The last owner stays: a workspace always has one. */
export async function removeMember(
  db: MembersDb,
  { workspaceId, actorId, userId }: { workspaceId: string; actorId: string; userId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_people'), hashtext(${workspaceId}))`);
    await requireOwner(tx, workspaceId, actorId);
    const m = madisonMembers;
    const role = await roleOf(tx, workspaceId, userId);
    if (!role) throw new MembersError('not-found');
    if (role === 'owner') {
      const owners = await tx
        .select({ userId: m.userId })
        .from(m)
        .where(and(eq(m.organizationId, workspaceId), eq(m.role, 'owner')));
      if (owners.length <= 1) throw new MembersError('last-owner');
    }
    await tx.delete(m).where(and(eq(m.organizationId, workspaceId), eq(m.userId, userId)));
    await recordAudit(tx, { workspaceId, action: 'member.removed', actorUserId: actorId, detail: { role } });
  });
}

/** The lock of one person's memberships, by user id: taken before a workspace's own lock, and by the sign-up after its own. */
export const PERSON_LOCK = 'madison_person';

/** A database that runs one statement and answers its rows: the app's (node-postgres), or PGlite's in tests. */
type RunsStatements = { execute: (query: SQL) => PromiseLike<{ rows: unknown[] }> };

type FoundInvite = { workspace_id: string; email: string; status: string; expired: boolean };
type FoundMembership = { workspace_id: string; role: string };
/**
 * The person's own workspace that a join replaces, and how it goes: inside the join's transaction, false when it may not
 * (`removeUnusedWorkspace` of unused-workspace.ts).
 */
export type Replaced = { workspaceId: string; remove: (tx: MadisonQueries & RunsStatements, now: Date) => Promise<boolean> };

/** The workspaces of a person that are not being deleted: one that a failed delete left behind keeps nobody out. */
const membershipsOf = (userId: string) =>
  sql`select m.workspace_id, m.role from madison_memberships_of(${userId}) m join madison_workspaces w on w.id = m.workspace_id and w.status <> 'deleting'`;

/**
 * A person who signed in with an invite link joins its workspace. The address must be the invite's; the
 * invite must be open. A person who already belongs to another workspace does not join: Madison has no workspace switch. With
 * `replace` (the page asked, and the person said yes) their own workspace goes first, when nobody ever used it
 * (unused-workspace.ts), in the same transaction as the join: both happen, or none.
 * Runs before a workspace is known: `db` is the app's database, and the write runs in the invite's workspace (`open`).
 * The answer is the workspace joined.
 */
export async function acceptInvite(
  db: RunsStatements,
  { token, person }: { token: string; person: Person },
  open: OpenWorkspace,
  now = new Date(),
): Promise<{ workspaceId: string }> {
  if (!INVITE_TOKEN_PATTERN.test(token)) throw new MembersError('not-found');
  return acceptInviteById(db, { inviteId: inviteIdOf(token), person, link: true }, open, now);
}

/**
 * The person's own workspace that a join replaces, or null for a person of no other one. A person of another workspace joins
 * only when they own it, it is their only one, and it is the one they agreed to replace.
 */
function ownToReplace(memberships: readonly FoundMembership[], joining: string, replace: Replaced | null): Replaced | null {
  const others = memberships.filter((row) => row.workspace_id !== joining);
  if (others.length === 0) return null;
  const [own] = others;
  if (others.length > 1 || own!.role !== 'owner' || own!.workspace_id !== replace?.workspaceId) throw new MembersError('other-workspace');
  return replace;
}

/** The id of an invite: the SHA-256 of its link's token, in hex. */
export const INVITE_ID_PATTERN = /^[0-9a-f]{64}$/;

/** The open invite of this id, when it is for this person's address. `link`: they showed the token of the link. */
async function findInvite(
  db: RunsStatements,
  { inviteId: id, person, link }: { inviteId: string; person: Person; link: boolean },
  now: Date,
): Promise<FoundInvite> {
  if (!INVITE_ID_PATTERN.test(id)) throw new MembersError('not-found');
  const { rows } = await db.execute(
    sql`select workspace_id, email, status, expires_at <= (${now.toISOString()}::timestamptz at time zone 'utc') as expired from madison_invite_by_token(${id})`,
  );
  const found = rows[0] as FoundInvite | undefined;
  if (!found) throw new MembersError('not-found');
  if (found.status !== 'pending') throw new MembersError('used');
  if (!link && !person.emailVerified) throw new MembersError('unverified');
  if (found.email !== person.email.trim().toLowerCase()) throw new MembersError('other-email');
  // Before the person's own workspace: a link that ended says so, whoever opens it.
  if (found.expired) throw new MembersError('expired');
  return found;
}

/**
 * Whether the link of an invite lets this person in, by the invite's id, for the sign-in: it throws the reason when not, and joins
 * nobody. The person joins on the page /join, which shows whose workspace it is.
 */
export async function checkInvite(db: RunsStatements, invite: { inviteId: string; person: Person }, now = new Date()): Promise<void> {
  const { workspace_id: workspaceId } = await findInvite(db, { ...invite, link: true }, now);
  // madison_workspaces has no row-level security. One that is being deleted takes no one.
  const { rows } = await db.execute(sql`select 1 from madison_workspaces where id = ${workspaceId} and status <> 'deleting'`);
  if (rows.length === 0) throw new MembersError('not-found');
}

/**
 * `acceptInvite` by the invite's id (`inviteIdOf` of the token), for the page /join: of the link that the person opened, or of an
 * invite that waits for them (`waitingInvites`). The id alone lets nobody in: the address must be the invite's, and the person must
 * have the link (`link`) or the mark `email_verified`.
 */
export async function acceptInviteById(
  db: RunsStatements,
  {
    inviteId: id,
    person,
    replace = null,
    link = false,
  }: {
    inviteId: string;
    person: Person;
    replace?: Replaced | null;
    /** The person showed the token of the link, not only the id. */
    link?: boolean;
  },
  open: OpenWorkspace,
  now = new Date(),
): Promise<{ workspaceId: string }> {
  const found = await findInvite(db, { inviteId: id, person, link }, now);
  const workspaceId = found.workspace_id;
  const { rows: memberships } = await db.execute(membershipsOf(person.id));
  ownToReplace(memberships as FoundMembership[], workspaceId, replace);
  return open(workspaceId, (workspaceDb) =>
    workspaceDb.transaction(async (tx) => {
      // The person first, as the sign-up does (cloud/sign-up.ts): two invites, or an invite and a free workspace, at once
      // cannot both find the person in no other workspace. Then the workspace's people.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PERSON_LOCK}), hashtext(${person.id}))`);
      const { rows: current } = await tx.execute(membershipsOf(person.id));
      const own = ownToReplace(current as FoundMembership[], workspaceId, replace);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('madison_people'), hashtext(${workspaceId}))`);
      const i = madisonInvites;
      // The lookup above told the workspace only: the invite is read again here, locked, in its own workspace.
      const [invite] = await tx
        .select({ email: i.email, role: i.role, status: i.status, expiresAt: i.expiresAt })
        .from(i)
        .where(and(eq(i.id, id), eq(i.organizationId, workspaceId)))
        .for('update')
        .limit(1);
      if (!invite || invite.email !== found.email) throw new MembersError('not-found');
      if (invite.status !== 'pending') throw new MembersError('used');
      if (invite.expiresAt.getTime() <= now.getTime()) throw new MembersError('expired');
      // A workspace being deleted takes no one, as the sign-up skips it (cloud/sign-up.ts); a suspended one still does, as
      // its members still sign in. madison_workspaces has no row-level security.
      const [workspace] = await tx
        .select({ status: madisonWorkspaces.status })
        .from(madisonWorkspaces)
        .where(eq(madisonWorkspaces.id, workspaceId))
        .limit(1);
      if (!workspace || workspace.status === 'deleting') throw new MembersError('not-found');
      if (own) {
        // An error from here on ends the whole transaction: the person then still has their own workspace.
        if (!(await own.remove(tx as unknown as MadisonQueries & RunsStatements, now))) throw new MembersError('own-used');
        await tx.execute(sql`select set_config(${WORKSPACE_SETTING}, ${workspaceId}, true)`);
      }
      // The level that the owner chose. An invite makes no owner: a workspace has one.
      const role = invite.role && invite.role !== 'owner' ? invite.role : 'member';
      const joined = await tx
        .insert(madisonMembers)
        .values({ id: randomUUID(), organizationId: workspaceId, userId: person.id, role, createdAt: now, updatedAt: now })
        .onConflictDoNothing()
        .returning({ id: madisonMembers.id });
      await tx.update(i).set({ status: 'accepted', updatedAt: now }).where(eq(i.id, id));
      if (joined.length > 0) await recordAudit(tx, { workspaceId, action: 'member.joined', actorUserId: person.id, detail: { role } });
      return { workspaceId };
    }),
  );
}
