import { and, count, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { madisonChatRoutines, type MadisonChatRoutineRow } from '../../db/schema/madison-chat-routines';
import { FOLLOWUP_MISSED } from '../stored-errors';
import type { MadisonDb, MadisonQueries } from '../types';

const t = madisonChatRoutines;

export type ChatRoutineFields = Pick<MadisonChatRoutineRow, 'name' | 'prompt' | 'scope' | 'schedule' | 'thread' | 'enabled' | 'nextRunAt'>;
export type ChatRoutineInsert = Partial<ChatRoutineFields> &
  Pick<MadisonChatRoutineRow, 'workspaceId' | 'name' | 'prompt' | 'userEmail'> &
  Partial<Pick<MadisonChatRoutineRow, 'kind' | 'threadSessionId'>>;
export type ChatRoutineRunState = Partial<
  Pick<MadisonChatRoutineRow, 'enabled' | 'nextRunAt' | 'lastRunAt' | 'lastSessionId' | 'lastError' | 'runCount' | 'threadSessionId'>
>;

/** Not in Deleted: every read and write below, except the Deleted view, restore and purge, sees only these. */
const live = isNull(t.deletedAt);

/** The sidebar's routines; follow-ups are listed by their chat instead. */
export async function listChatRoutines(db: MadisonDb, { workspaceId }: { workspaceId: string }): Promise<MadisonChatRoutineRow[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.kind, 'routine'), live))
    .orderBy(asc(t.name), asc(t.id));
}

/** The follow-ups of one chat that are still to run, soonest first, and those that did not run at their time. */
export async function listChatFollowups(
  db: MadisonDb,
  { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
): Promise<MadisonChatRoutineRow[]> {
  return db
    .select()
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.kind, 'followup'),
        eq(t.threadSessionId, sessionId),
        or(eq(t.enabled, true), inArray(t.lastError, [...FOLLOWUP_MISSED])),
        live,
      ),
    )
    .orderBy(asc(t.nextRunAt), asc(t.id));
}

/**
 * A routine in Deleted is found only with `includeDeleted` (a chat a deleted routine opened still shows its name). `lock`: nobody else
 * changes the row until the transaction ends.
 */
export async function findChatRoutine(
  db: MadisonQueries,
  {
    workspaceId,
    routineId,
    includeDeleted = false,
    lock = false,
  }: { workspaceId: string; routineId: string; includeDeleted?: boolean; lock?: boolean },
): Promise<MadisonChatRoutineRow | null> {
  const query = db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), includeDeleted ? undefined : live))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row ?? null;
}

/** Adds to the routines of one workspace wait for each other until the transaction of `db` ends. */
export async function lockChatRoutines(db: MadisonQueries, { workspaceId }: { workspaceId: string }): Promise<void> {
  await (db as MadisonQueries & Pick<NodePgDatabase, 'execute'>).execute(
    sql`select pg_advisory_xact_lock(hashtext('madison_chat_routines'), hashtext(${workspaceId}))`,
  );
}

/** The routines that are not in Deleted, the paused ones too, and the follow-ups that are still to run. */
export async function countLiveChatRoutines(db: MadisonQueries, { workspaceId }: { workspaceId: string }): Promise<number> {
  const [row] = await db
    .select({ found: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), or(eq(t.kind, 'routine'), eq(t.enabled, true)), live));
  return row?.found ?? 0;
}

export async function countDeletedChatRoutines(db: MadisonQueries, { workspaceId }: { workspaceId: string }): Promise<number> {
  const [row] = await db
    .select({ found: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), isNotNull(t.deletedAt)));
  return row?.found ?? 0;
}

export async function insertChatRoutine(db: MadisonQueries, routine: ChatRoutineInsert): Promise<MadisonChatRoutineRow> {
  const [row] = await db.insert(t).values(routine).returning();
  return row;
}

/**
 * Null when there is no such routine, or it is in Deleted. So a run that ends after its routine was deleted records
 * nothing, and cannot schedule it again. With `userEmail`, also null when it runs in the name of another person by now.
 */
export async function updateChatRoutine(
  db: MadisonQueries,
  {
    workspaceId,
    routineId,
    userEmail,
    change,
  }: {
    workspaceId: string;
    routineId: string;
    userEmail?: string;
    change: (Partial<ChatRoutineFields> & { userEmail?: string; lastError?: null }) | ChatRoutineRunState;
  },
): Promise<MadisonChatRoutineRow | null> {
  const [row] = await db
    .update(t)
    .set(change)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), userEmail === undefined ? undefined : eq(t.userEmail, userEmail), live))
    .returning();
  return row ?? null;
}

/** For good, now: a follow-up staff cancel. False when there is no such follow-up. A routine goes to Deleted instead. */
export async function deleteChatFollowup(
  db: MadisonDb,
  { workspaceId, routineId }: { workspaceId: string; routineId: string },
): Promise<boolean> {
  const deleted = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), eq(t.kind, 'followup')))
    .returning({ id: t.id });
  return deleted.length > 0;
}

/**
 * Moves a routine to Deleted, paused with no next run, so the scheduler neither lists nor claims it. Null when there
 * is no such routine (a follow-up is not one) or it is already in Deleted.
 */
export async function markChatRoutineDeleted(
  db: MadisonDb,
  { workspaceId, routineId, now }: { workspaceId: string; routineId: string; now: Date },
): Promise<MadisonChatRoutineRow | null> {
  const [row] = await db
    .update(t)
    .set({ deletedAt: now, enabled: false, nextRunAt: null })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), eq(t.kind, 'routine'), live))
    .returning();
  return row ?? null;
}

/** The routines in Deleted since `since`, last deleted first. */
export async function listDeletedChatRoutines(
  db: MadisonDb,
  { workspaceId, since, limit }: { workspaceId: string; since: Date; limit: number },
): Promise<MadisonChatRoutineRow[]> {
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.kind, 'routine'), gte(t.deletedAt, since)))
    .orderBy(desc(t.deletedAt), desc(t.id))
    .limit(limit);
}

/** Back from Deleted, still paused: staff resume it. False when it is not in Deleted, or was deleted before `since`. */
export async function restoreChatRoutine(
  db: MadisonQueries,
  { workspaceId, routineId, since }: { workspaceId: string; routineId: string; since: Date },
): Promise<boolean> {
  const restored = await db
    .update(t)
    .set({ deletedAt: null, enabled: false, nextRunAt: null })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), gte(t.deletedAt, since)))
    .returning({ id: t.id });
  return restored.length > 0;
}

/** Staff "Delete forever": removes a routine for good only if it is in Deleted (the check is in the DELETE). False when nothing matched. */
export async function purgeChatRoutine(
  db: MadisonDb,
  { workspaceId, routineId }: { workspaceId: string; routineId: string },
): Promise<boolean> {
  const purged = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, routineId), isNotNull(t.deletedAt)))
    .returning({ id: t.id });
  return purged.length > 0;
}

/** How many routines `purgeExpiredChatRoutines` would remove. */
export async function countExpiredChatRoutines(
  db: MadisonDb,
  { workspaceId, olderThan }: { workspaceId: string; olderThan: Date },
): Promise<number> {
  const rows = await db
    .select({ found: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.kind, 'routine'), lt(t.deletedAt, olderThan)));
  return rows[0]?.found ?? 0;
}

/** The daily purge: every routine deleted before `olderThan` goes for good, in one statement, so one restored meanwhile stays. Returns how many. */
export async function purgeExpiredChatRoutines(
  db: MadisonDb,
  { workspaceId, olderThan }: { workspaceId: string; olderThan: Date },
): Promise<number> {
  const purged = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.kind, 'routine'), lt(t.deletedAt, olderThan)))
    .returning({ id: t.id });
  return purged.length;
}

/** What the scheduler reads of a due routine before it claims it: not the text, which the claim gives. */
export type DueChatRoutine = Pick<MadisonChatRoutineRow, 'id' | 'kind' | 'schedule' | 'nextRunAt' | 'lastError'>;
/** The last routine of a page: the next page starts after it. */
export type DueChatRoutineCursor = { id: string; nextRunAt: Date };

const due = ({ workspaceId, now }: { workspaceId: string; now: Date }) =>
  and(eq(t.workspaceId, workspaceId), eq(t.enabled, true), lte(t.nextRunAt, now), live);

/** At most `limit` due routines, the longest due first, from the one after `after`. */
export async function listDueChatRoutines(
  db: MadisonDb,
  { workspaceId, now, after, limit }: { workspaceId: string; now: Date; after?: DueChatRoutineCursor; limit: number },
): Promise<DueChatRoutine[]> {
  return db
    .select({ id: t.id, kind: t.kind, schedule: t.schedule, nextRunAt: t.nextRunAt, lastError: t.lastError })
    .from(t)
    .where(
      and(
        due({ workspaceId, now }),
        after ? or(gt(t.nextRunAt, after.nextRunAt), and(eq(t.nextRunAt, after.nextRunAt), gt(t.id, after.id))) : undefined,
      ),
    )
    .orderBy(asc(t.nextRunAt), asc(t.id))
    .limit(limit);
}

/** Whether a routine of the workspace is due. */
export async function hasDueChatRoutine(db: MadisonDb, { workspaceId, now }: { workspaceId: string; now: Date }): Promise<boolean> {
  const rows = await db.select({ id: t.id }).from(t).where(due({ workspaceId, now })).limit(1);
  return rows.length > 0;
}

/**
 * Moves the routine's next run on, only if it still holds the `dueAt` this caller read: of two overlapping crons only
 * one gets the row back, and only that one runs it. Null when another caller claimed it first. `change` goes with it, in the same write.
 */
export async function claimChatRoutine(
  db: MadisonDb,
  {
    workspaceId,
    routineId,
    dueAt,
    nextRunAt,
    userEmail,
    change = {},
  }: {
    workspaceId: string;
    routineId: string;
    dueAt: Date;
    nextRunAt: Date | null;
    /** Only while it runs in the name of this person. */
    userEmail?: string;
    change?: Omit<ChatRoutineRunState, 'nextRunAt'>;
  },
): Promise<MadisonChatRoutineRow | null> {
  const [row] = await db
    .update(t)
    .set({ ...change, nextRunAt })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.id, routineId),
        eq(t.enabled, true),
        eq(t.nextRunAt, dueAt),
        userEmail === undefined ? undefined : eq(t.userEmail, userEmail),
        live,
      ),
    )
    .returning();
  return row ?? null;
}
