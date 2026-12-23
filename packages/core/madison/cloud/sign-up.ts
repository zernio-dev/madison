import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import { newDatabaseId } from '../../api/database-id';
import { type Database, madisonMembers, madisonSignups, madisonUsage, madisonWorkspaceLimits, madisonWorkspaces } from '../../db';
import { WORKSPACE_SETTING } from '../../db/workspace-setting';
import { recordAudit } from '../audit-log';
import { PERSON_LOCK } from '../members/members';
import { waitingInvites } from '../members/waiting-invites';
import { windowKey } from '../../limits/counters';
import { canSignUp } from '../../limits/enforce';
import { countSignUpsToday } from '../../limits/pg';
import type { Caps } from '../../limits/policy';
import { type NewWorkspace, whenNewWorkspace } from './new-workspace';

// The abuse filter of a hosted Madison's sign-up (MADISON_MODE=cloud): Google accounts
// and Zernio logins only, Google with Turnstile before it starts (apps/web/libs/auth/cloud-auth.ts); no disposable email domain; one free
// workspace per account; at most a number of new workspaces per day, then a waitlist.

/** Who signs in: a better-auth user and the Google account behind them. */
export interface CloudPerson {
  userId: string;
  /** Google's `sub`. */
  googleSubject: string;
  /** Lower case. */
  email: string;
  name: string;
}

export type Admission =
  /** A member of a workspace that is not being deleted: the one to open. */
  | { kind: 'member'; workspaceId: string }
  /** The owner of a workspace whose delete stopped halfway, and a member of no other: only the page that finishes it opens. */
  | { kind: 'deleting'; workspaceId: string }
  /** The free workspace was made now, with this person as its owner. */
  | { kind: 'created'; workspaceId: string }
  /** In no workspace, and an invite waits: nothing is made. The person chooses at /join. */
  | { kind: 'invited' }
  /** Today's cap is reached, or the kill switch pauses sign-ups (limits/README.md): the person is on the waitlist. */
  | { kind: 'waitlist'; reason: 'signUpsPerDay' | 'killSwitch' }
  /** This Google account had its free workspace already, is no longer a member of it, and may not have the next one now. */
  | { kind: 'used'; why: Exclude<NewWorkspace, 'now'> };

/** One key for the whole service: two sign-ups at once must not both see room under the cap. */
const SIGNUP_LOCK = 0x6d6164_5355; // "madSU"

/** A workspace id that passes the rule of `madison_workspaces.id`: lower case hex. */
const newWorkspaceId = () => `w${newDatabaseId()}`;

/** One membership of a person: what `workspacesOfUser` gives, oldest first. */
interface Membership {
  workspaceId: string;
  role: string;
  createdAt: Date;
}

/**
 * The memberships of one person, in every workspace, oldest first: the one read of `madison_members` that a cloud sign-in
 * makes before a workspace is known. `madison_members` has row-level security, so it reads through the narrow function
 * `madison_memberships_of(user_id)` (migration 0020: the rows of that one person only), which the app's login may run.
 */
async function workspacesOfUser(db: Pick<Database, 'execute'>, userId: string): Promise<Membership[]> {
  const { rows } = await db.execute<{ workspace_id: string; role: string; created_at: Date | string }>(
    sql`select workspace_id, role, created_at from public.madison_memberships_of(${userId})`,
  );
  return rows.map((row) => ({ workspaceId: row.workspace_id, role: row.role, createdAt: new Date(row.created_at) }));
}

/** Of these workspaces, the ones that are not being deleted (`madison_workspaces` has no row-level security). */
async function openWorkspaces(db: Pick<Database, 'select'>, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: madisonWorkspaces.id })
    .from(madisonWorkspaces)
    .where(and(inArray(madisonWorkspaces.id, ids), ne(madisonWorkspaces.status, 'deleting')));
  return new Set(rows.map((row) => row.id));
}

/** The workspace of a person who belongs to one: the oldest membership in a workspace that is not being deleted. */
async function workspaceOf(db: Pick<Database, 'select' | 'execute'>, userId: string): Promise<string | null> {
  const memberships = await workspacesOfUser(db, userId);
  const open = await openWorkspaces(
    db,
    memberships.map((membership) => membership.workspaceId),
  );
  return memberships.find((membership) => open.has(membership.workspaceId))?.workspaceId ?? null;
}

/** The workspaces that this person belongs to and that are not being deleted, oldest first, with their role. */
export async function workspacesOfPerson(
  db: Database,
  userId: string,
): Promise<{ workspaceId: string; role: string; suspended: boolean }[]> {
  const memberships = await workspacesOfUser(db, userId);
  if (memberships.length === 0) return [];
  const w = madisonWorkspaces;
  const rows = await db
    .select({ id: w.id, status: w.status })
    .from(w)
    .where(
      inArray(
        w.id,
        memberships.map((membership) => membership.workspaceId),
      ),
    );
  const status = new Map(rows.map((row) => [row.id, row.status]));
  return memberships
    .filter(({ workspaceId }) => (status.get(workspaceId) ?? 'deleting') !== 'deleting')
    .map(({ workspaceId, role }) => ({ workspaceId, role, suspended: status.get(workspaceId) === 'suspended' }));
}

/** Whether this person may open this workspace now: a member, and the workspace is not being deleted. */
export async function isMemberOf(db: Database, userId: string, workspaceId: string): Promise<boolean> {
  const memberships = await workspacesOfUser(db, userId);
  if (!memberships.some((membership) => membership.workspaceId === workspaceId)) return false;
  return (await openWorkspaces(db, [workspaceId])).has(workspaceId);
}

/** A workspace whose delete did not end, and its name, for the owner who can finish it. */
export type UnfinishedDelete = { workspaceId: string; name: string };

/**
 * The workspace that this person owns and whose delete stopped halfway: it is `deleting` and still has its members (a delete
 * that ends removes them, workspace-exit/delete.ts). `workspaceId`: only that one. Null when there is none.
 */
export async function unfinishedDeleteOf(
  db: Pick<Database, 'select' | 'execute'>,
  userId: string,
  workspaceId?: string,
): Promise<UnfinishedDelete | null> {
  const owned = (await workspacesOfUser(db, userId))
    .filter((membership) => membership.role === 'owner' && (workspaceId === undefined || membership.workspaceId === workspaceId))
    .map((membership) => membership.workspaceId);
  if (owned.length === 0) return null;
  const [row] = await db
    .select({ workspaceId: madisonWorkspaces.id, name: madisonWorkspaces.name })
    .from(madisonWorkspaces)
    .where(and(inArray(madisonWorkspaces.id, owned), eq(madisonWorkspaces.status, 'deleting')))
    .limit(1);
  return row ?? null;
}

export type AdmitOptions = {
  /** The install's caps (limits/policy.ts `readCaps`): `signUpsPerDay` is `MADISON_CAP_SIGNUPS_PER_DAY`. */
  caps: Caps;
  /** Whether the global kill switch is on (limits/kill-switch.ts). Asked only when a new workspace may be made; a throw stops it. */
  killSwitchOn: () => Promise<boolean>;
  now?: Date;
  /** The person saw the invites that wait for them, and wants a workspace of their own. */
  declinedInvites?: boolean;
  /** The person came with the link of an invite that lets them in (members.ts `checkInvite`). */
  opensInvite?: boolean;
};

/**
 * Lets a person in at a cloud sign-in, after Google and Turnstile. A member of a workspace opens it. Anyone else gets their
 * one free workspace, made here with them as the owner, when the limits allow a sign-up (limits/enforce.ts `canSignUp`:
 * today's new workspaces under `MADISON_CAP_SIGNUPS_PER_DAY`, counted as /admin counts them, and the kill switch off). Else
 * they are put on the waitlist, and a later sign-in with room makes the workspace. A Google account whose free workspace is gone
 * gets a new one from the next UTC day, with two exceptions (`whenNewWorkspace`). The owner of a workspace whose delete stopped
 * halfway gets no new one before they finish it. Before all that, a person of no workspace for whom an invite waits is asked
 * first (`invited`): a workspace of their own would stand in the way of the one they were invited to.
 *
 * One transaction under one lock for the whole service, so the count and the insert cannot interleave with another sign-up.
 */
export async function admitCloudPerson(
  db: Database,
  person: CloudPerson,
  { caps, killSwitchOn, now = new Date(), declinedInvites = false, opensInvite = false }: AdmitOptions,
): Promise<Admission> {
  const member = await workspaceOf(db, person.userId);
  if (member) return { kind: 'member', workspaceId: member };
  if (!declinedInvites && (opensInvite || (await waitingInvites(db, person.userId)).length > 0)) {
    // First the delete that the person began: nothing else would lead them back to it.
    const unfinished = await unfinishedDeleteOf(db, person.userId);
    return unfinished ? { kind: 'deleting', workspaceId: unfinished.workspaceId } : { kind: 'invited' };
  }
  // Before the lock: it reads the spend of all workspaces through the staff login, a pool of its own.
  const killSwitch = await killSwitchOn();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SIGNUP_LOCK})`);
    // The person's own lock, as an invite's accept takes it (members.ts), so an accept cannot add a workspace meanwhile.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${PERSON_LOCK}), hashtext(${person.userId}))`);
    // Again under the lock: a second browser of the same person may have made the workspace meanwhile.
    const madeMeanwhile = await workspaceOf(tx, person.userId);
    if (madeMeanwhile) return { kind: 'member', workspaceId: madeMeanwhile } as const;
    const unfinished = await unfinishedDeleteOf(tx, person.userId);
    if (unfinished) return { kind: 'deleting', workspaceId: unfinished.workspaceId } as const;
    const [earlier] = await tx.select().from(madisonSignups).where(eq(madisonSignups.googleSubject, person.googleSubject)).limit(1);
    const { when, spentUsd, limits } = await whenNewWorkspace(tx, earlier, { caps, now });
    if (when !== 'now') return { kind: 'used', why: when } as const;

    // The transaction only reads here, as the pool would (madison_workspaces has no row-level security).
    const signUpsToday = await countSignUpsToday(tx as unknown as Database, now);
    const verdict = canSignUp({ caps, signUpsToday, killSwitchOn: killSwitch, now });
    if (!verdict.ok) {
      await tx
        .insert(madisonSignups)
        .values({ googleSubject: person.googleSubject, userId: person.userId, email: person.email, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({ target: madisonSignups.googleSubject, set: { userId: person.userId, email: person.email, updatedAt: now } });
      return { kind: 'waitlist', reason: verdict.reason === 'killSwitch' ? 'killSwitch' : 'signUpsPerDay' } as const;
    }

    const workspaceId = newWorkspaceId();
    await tx
      .insert(madisonWorkspaces)
      .values({ id: workspaceId, name: person.name || person.email, slug: workspaceId, createdAt: now, updatedAt: now });
    // The owner row is the new workspace's: with row-level security on madison_members, its policy checks this setting.
    await tx.execute(sql`select set_config(${WORKSPACE_SETTING}, ${workspaceId}, true)`);
    await tx
      .insert(madisonMembers)
      .values({ id: newDatabaseId(), organizationId: workspaceId, userId: person.userId, role: 'owner', createdAt: now, updatedAt: now });
    // For the rule above at the next delete, not for the new workspace's own limit. On the month's first day, because the kill switch
    // adds up the rows of today: only on that day it counts this spend twice.
    if (spentUsd > 0) await tx.insert(madisonUsage).values({ workspaceId, day: `${windowKey('month', now)}-01`, costUsd: spentUsd });
    if (Object.keys(limits).length > 0) {
      await tx.insert(madisonWorkspaceLimits).values({ workspaceId, caps: limits as Record<string, number> });
      // The next one after a delete reads them here.
      await recordAudit(tx, { workspaceId, action: 'limits.caps_set', actorUserId: null, detail: { before: {}, after: limits } });
    }
    const made = { userId: person.userId, email: person.email, freeWorkspaceId: workspaceId, workspaceAt: now, updatedAt: now };
    await tx
      .insert(madisonSignups)
      .values({ googleSubject: person.googleSubject, ...made, createdAt: now })
      .onConflictDoUpdate({ target: madisonSignups.googleSubject, set: made });
    return { kind: 'created', workspaceId } as const;
  });
}
