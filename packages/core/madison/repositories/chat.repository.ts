import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, notInArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { madisonChatEvents, type MadisonChatEventRow } from '../../db/schema/madison-chat-events';
import { madisonChatRoutines } from '../../db/schema/madison-chat-routines';
import { madisonChatSessions, type MadisonChatSessionRow } from '../../db/schema/madison-chat-sessions';
import type { AgentEvent } from '../chat/contract';
import type { MadisonDb } from '../types';

const ACK_SCAN_LIMIT = 1000;

export type ChatSessionState = Partial<Pick<MadisonChatSessionRow, 'sdkSessionId' | 'model' | 'permissionMode' | 'status' | 'title'>>;

export async function insertChatSession(
  db: MadisonDb,
  session: Pick<MadisonChatSessionRow, 'workspaceId' | 'userEmail' | 'permissionMode' | 'model' | 'title'> &
    Partial<Pick<MadisonChatSessionRow, 'routineId'>>,
): Promise<MadisonChatSessionRow> {
  const [row] = await db.insert(madisonChatSessions).values(session).returning();
  return row;
}

/** How many chats of the workspace were made since `since`, the deleted ones too. */
export async function countNewChatSessions(db: MadisonDb, { workspaceId, since }: { workspaceId: string; since: Date }): Promise<number> {
  const s = madisonChatSessions;
  const [row] = await db
    .select({ found: count() })
    .from(s)
    .where(and(eq(s.workspaceId, workspaceId), gte(s.createdAt, since)));
  return row?.found ?? 0;
}

export async function deleteChatSession(
  db: MadisonDb,
  { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
): Promise<void> {
  await db.delete(madisonChatSessions).where(and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId)));
}

/** A chat staff deleted still takes its callbacks, so its record stays whole until the purge; every staff read leaves it out. */
export async function findChatSession(
  db: MadisonDb,
  { workspaceId, sessionId, includeDeleted = false }: { workspaceId: string; sessionId: string; includeDeleted?: boolean },
): Promise<MadisonChatSessionRow | null> {
  const [row] = await db
    .select()
    .from(madisonChatSessions)
    .where(
      and(
        eq(madisonChatSessions.workspaceId, workspaceId),
        eq(madisonChatSessions.id, sessionId),
        includeDeleted ? undefined : isNull(madisonChatSessions.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The titles of those chats of the workspace that are not deleted. */
export async function findChatTitles(
  db: MadisonDb,
  { workspaceId, sessionIds }: { workspaceId: string; sessionIds: string[] },
): Promise<Array<{ id: string; title: string | null }>> {
  if (sessionIds.length === 0) return [];
  return db
    .select({ id: madisonChatSessions.id, title: madisonChatSessions.title })
    .from(madisonChatSessions)
    .where(
      and(
        eq(madisonChatSessions.workspaceId, workspaceId),
        inArray(madisonChatSessions.id, sessionIds),
        isNull(madisonChatSessions.deletedAt),
      ),
    );
}

/**
 * The one read by id alone: madison-agentd's callback names only the session. The id is generated and unique in the whole
 * database, and the row's `workspaceId` then scopes every write of the callback. Deleted chats included, as above.
 */
export async function findChatSessionForCallback(
  db: MadisonDb,
  { sessionId }: { sessionId: string },
): Promise<MadisonChatSessionRow | null> {
  const [row] = await db.select().from(madisonChatSessions).where(eq(madisonChatSessions.id, sessionId)).limit(1);
  return row ?? null;
}

const listedSessions = (workspaceId: string, routineId?: string) =>
  and(
    eq(madisonChatSessions.workspaceId, workspaceId),
    isNull(madisonChatSessions.deletedAt),
    routineId ? eq(madisonChatSessions.routineId, routineId) : undefined,
  );

/** After the end of a turn come a few events only (its status, what is staged): the end is looked for in so many of the last ones. */
const LAST_EVENTS = 50;

/**
 * How the last turn of each listed chat ended: the status in its `turn.completed`, or null when a message or an edit came after it. The
 * index on (workspace, chat, seq) finds it, and a chat that has many events and no such end reads its last ones only.
 */
const lastTurnOf = sql<string | null>`(
  select case when ${madisonChatEvents.type} = 'turn.completed' then coalesce(${madisonChatEvents.payload} ->> 'status', 'error') end
  from ${madisonChatEvents}
  where ${madisonChatEvents.workspaceId} = ${madisonChatSessions.workspaceId}
    and ${madisonChatEvents.sessionId} = ${madisonChatSessions.id}
    and ${madisonChatEvents.seq} > ${madisonChatSessions.lastSeq} - ${sql.raw(String(LAST_EVENTS))}
    and ${madisonChatEvents.type} in ('turn.completed', 'user.message', 'session.rewound')
  order by ${madisonChatEvents.seq} desc
  limit 1
)`;

/**
 * Whether a card of the open turn waits for a person while the status still says `running`: hosted, the status comes only after the run
 * has put its files away. Only a chat that runs is looked at.
 */
const cardOpen = sql<boolean>`(${madisonChatSessions.status} = 'running' and exists (
  select 1 from ${madisonChatEvents} as opened
  where opened.workspace_id = ${madisonChatSessions.workspaceId}
    and opened.session_id = ${madisonChatSessions.id}
    and opened.seq > ${madisonChatSessions.lastSeq} - ${sql.raw(String(LAST_EVENTS))}
    and opened.type = 'request.opened'
    and not exists (
      select 1 from ${madisonChatEvents} as later
      where later.workspace_id = opened.workspace_id
        and later.session_id = opened.session_id
        and later.seq > opened.seq
        and (later.type = 'turn.completed'
          or (later.type = 'request.resolved' and later.payload ->> 'requestId' = opened.payload ->> 'requestId'))
    )
))`;

/** `routineId` narrows the list to the chats that routine's runs opened. */
export async function listChatSessions(
  db: MadisonDb,
  { workspaceId, limit, offset, routineId }: { workspaceId: string; limit: number; offset: number; routineId?: string },
): Promise<Array<{ session: MadisonChatSessionRow; routineName: string | null; lastTurn: string | null; cardOpen: boolean }>> {
  return db
    .select({ session: madisonChatSessions, routineName: madisonChatRoutines.name, lastTurn: lastTurnOf, cardOpen })
    .from(madisonChatSessions)
    .leftJoin(
      madisonChatRoutines,
      and(eq(madisonChatRoutines.workspaceId, madisonChatSessions.workspaceId), eq(madisonChatRoutines.id, madisonChatSessions.routineId)),
    )
    .where(listedSessions(workspaceId, routineId))
    .orderBy(desc(madisonChatSessions.updatedAt), desc(madisonChatSessions.id))
    .limit(limit)
    .offset(offset);
}

export async function countChatSessions(
  db: MadisonDb,
  { workspaceId, routineId }: { workspaceId: string; routineId?: string },
): Promise<number> {
  const [row] = await db.select({ total: count() }).from(madisonChatSessions).where(listedSessions(workspaceId, routineId));
  return row?.total ?? 0;
}

/** False when the chat does not exist or is already deleted. */
export async function markChatSessionDeleted(
  db: MadisonDb,
  { workspaceId, sessionId, now }: { workspaceId: string; sessionId: string; now: Date },
): Promise<boolean> {
  const marked = await db
    .update(madisonChatSessions)
    .set({ deletedAt: now, status: 'closed' })
    .where(
      and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId), isNull(madisonChatSessions.deletedAt)),
    )
    .returning({ id: madisonChatSessions.id });
  return marked.length > 0;
}

/** The chats staff deleted at or after `since`, last deleted first: the ones they can still restore. */
export async function listDeletedChatSessions(
  db: MadisonDb,
  { workspaceId, since, limit }: { workspaceId: string; since: Date; limit: number },
): Promise<Array<{ session: MadisonChatSessionRow; routineName: string | null }>> {
  return db
    .select({ session: madisonChatSessions, routineName: madisonChatRoutines.name })
    .from(madisonChatSessions)
    .leftJoin(
      madisonChatRoutines,
      and(eq(madisonChatRoutines.workspaceId, madisonChatSessions.workspaceId), eq(madisonChatRoutines.id, madisonChatSessions.routineId)),
    )
    .where(and(eq(madisonChatSessions.workspaceId, workspaceId), gte(madisonChatSessions.deletedAt, since)))
    .orderBy(desc(madisonChatSessions.deletedAt), desc(madisonChatSessions.id))
    .limit(limit);
}

/**
 * Brings back a chat deleted at or after `since`, idle, as madison-agentd has it after its reopen. False when there is no
 * such chat: it is not deleted, or it was deleted before `since` and waits for the purge.
 */
export async function restoreChatSession(
  db: MadisonDb,
  { workspaceId, sessionId, since }: { workspaceId: string; sessionId: string; since: Date },
): Promise<boolean> {
  const restored = await db
    .update(madisonChatSessions)
    .set({ deletedAt: null, status: 'idle' })
    .where(
      and(
        eq(madisonChatSessions.workspaceId, workspaceId),
        eq(madisonChatSessions.id, sessionId),
        gte(madisonChatSessions.deletedAt, since),
      ),
    )
    .returning({ id: madisonChatSessions.id });
  return restored.length > 0;
}

/**
 * Removes a chat in Deleted for good: its row, which takes its reports with it, then its events and its follow-ups, which no screen shows
 * without it. With `expiredBefore` (the daily purge) only one deleted before then goes. The delete itself checks that the chat is in
 * Deleted, so a restore that lands first keeps the chat whole. False when no chat was removed.
 */
export async function purgeChatSession(
  db: MadisonDb,
  { workspaceId, sessionId, expiredBefore }: { workspaceId: string; sessionId: string; expiredBefore?: Date },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const purged = await tx
      .delete(madisonChatSessions)
      .where(
        and(
          eq(madisonChatSessions.workspaceId, workspaceId),
          eq(madisonChatSessions.id, sessionId),
          expiredBefore ? lt(madisonChatSessions.deletedAt, expiredBefore) : isNotNull(madisonChatSessions.deletedAt),
        ),
      )
      .returning({ id: madisonChatSessions.id });
    if (purged.length === 0) return false;
    await tx
      .delete(madisonChatEvents)
      .where(and(eq(madisonChatEvents.workspaceId, workspaceId), eq(madisonChatEvents.sessionId, sessionId)));
    const { workspaceId: ofWorkspace, kind, threadSessionId } = madisonChatRoutines;
    await tx.delete(madisonChatRoutines).where(and(eq(ofWorkspace, workspaceId), eq(kind, 'followup'), eq(threadSessionId, sessionId)));
    return true;
  });
}

/** The chats staff deleted before `olderThan`, oldest first, without those of `skip`: the ones the daily purge removes for good. */
export async function listExpiredDeletedChatIds(
  db: MadisonDb,
  { workspaceId, olderThan, limit, skip = [] }: { workspaceId: string; olderThan: Date; limit: number; skip?: string[] },
): Promise<string[]> {
  const rows = await db
    .select({ id: madisonChatSessions.id })
    .from(madisonChatSessions)
    .where(
      and(
        eq(madisonChatSessions.workspaceId, workspaceId),
        lt(madisonChatSessions.deletedAt, olderThan),
        skip.length > 0 ? notInArray(madisonChatSessions.id, skip) : undefined,
      ),
    )
    .orderBy(asc(madisonChatSessions.deletedAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * The ids of the workspaces that have a chat (`listExpiredDeletedChatIds`) or a routine (`purgeExpiredChatRoutines`) deleted before
 * `olderThan`: one question for all of them, before a workspace is known (migration 0025). Only the scheduler's login may ask it. The
 * SQL there and those two must mean the same rows (apps/scheduler/src/cloud/purge-deleted-database.test.ts).
 */
export async function listWorkspacesWithDueDeletes(
  db: Pick<NodePgDatabase, 'execute'>,
  { olderThan }: { olderThan: Date },
): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select workspace_id as id from public.madison_workspaces_with_due_deletes(${olderThan.toISOString()}::timestamp)`,
  );
  return rows.map((row) => row.id);
}

/** False when the chat does not exist or is deleted. */
export async function renameChatSession(
  db: MadisonDb,
  { workspaceId, sessionId, title }: { workspaceId: string; sessionId: string; title: string },
): Promise<boolean> {
  const renamed = await db
    .update(madisonChatSessions)
    .set({ title })
    .where(
      and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId), isNull(madisonChatSessions.deletedAt)),
    )
    .returning({ id: madisonChatSessions.id });
  return renamed.length > 0;
}

export async function updateChatSession(
  db: MadisonDb,
  { workspaceId, sessionId, state }: { workspaceId: string; sessionId: string; state: ChatSessionState },
): Promise<void> {
  await db
    .update(madisonChatSessions)
    .set(state)
    .where(and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId)));
}

/** Only while the session still holds `from`, so a rename made in the meantime wins. */
export async function replaceChatTitle(
  db: MadisonDb,
  { workspaceId, sessionId, from, to }: { workspaceId: string; sessionId: string; from: string; to: string },
): Promise<void> {
  await db
    .update(madisonChatSessions)
    .set({ title: to })
    .where(
      and(eq(madisonChatSessions.workspaceId, workspaceId), eq(madisonChatSessions.id, sessionId), eq(madisonChatSessions.title, from)),
    );
}

/** The newest stored event of `type` in a chat, or with `seq` the one at that seq if it has that type; null when there is none. */
export async function findLastChatEvent(
  db: MadisonDb,
  { workspaceId, sessionId, type, seq }: { workspaceId: string; sessionId: string; type: string; seq?: number },
): Promise<MadisonChatEventRow | null> {
  const [row] = await db
    .select()
    .from(madisonChatEvents)
    .where(
      and(
        eq(madisonChatEvents.workspaceId, workspaceId),
        eq(madisonChatEvents.sessionId, sessionId),
        eq(madisonChatEvents.type, type),
        seq === undefined ? undefined : eq(madisonChatEvents.seq, seq),
      ),
    )
    .orderBy(desc(madisonChatEvents.seq))
    .limit(1);
  return row ?? null;
}

/**
 * What the app last told the agent with a message of this chat (its `note`), and when; null when it never did. The agent does not know a message
 * that a rewind cut out of the chat: one with a later `session.rewound` that cuts at it or before it.
 */
export async function findLastNote(
  db: Pick<MadisonDb, 'select'>,
  { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
): Promise<{ note: string; at: Date } | null> {
  const [row] = await db
    .select({ note: sql<string>`${madisonChatEvents.payload} ->> 'note'`, at: madisonChatEvents.createdAt })
    .from(madisonChatEvents)
    .where(
      and(
        eq(madisonChatEvents.workspaceId, workspaceId),
        eq(madisonChatEvents.sessionId, sessionId),
        eq(madisonChatEvents.type, 'user.message'),
        sql`${madisonChatEvents.payload} ->> 'note' is not null`,
        sql`not exists (select 1 from ${madisonChatEvents} cut where cut.workspace_id = ${workspaceId} and cut.session_id = ${sessionId}
          and cut.type = 'session.rewound' and cut.seq > ${madisonChatEvents.seq} and (cut.payload ->> 'seq')::int <= ${madisonChatEvents.seq})`,
      ),
    )
    .orderBy(desc(madisonChatEvents.seq))
    .limit(1);
  return row ?? null;
}

export async function listChatEvents(
  db: MadisonDb,
  { workspaceId, sessionId, after, limit }: { workspaceId: string; sessionId: string; after: number; limit: number },
): Promise<MadisonChatEventRow[]> {
  return db
    .select()
    .from(madisonChatEvents)
    .where(
      and(eq(madisonChatEvents.workspaceId, workspaceId), eq(madisonChatEvents.sessionId, sessionId), gt(madisonChatEvents.seq, after)),
    )
    .orderBy(asc(madisonChatEvents.seq))
    .limit(limit);
}

/** The last message to Madison that is still in this chat: not one that a rewind cut out (as in `findLastNote`). Null in a chat with none. */
export async function findLastQuestion(
  db: Pick<MadisonDb, 'select'>,
  { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
): Promise<MadisonChatEventRow | null> {
  const [row] = await db
    .select()
    .from(madisonChatEvents)
    .where(
      and(
        eq(madisonChatEvents.workspaceId, workspaceId),
        eq(madisonChatEvents.sessionId, sessionId),
        eq(madisonChatEvents.type, 'user.message'),
        sql`not exists (select 1 from ${madisonChatEvents} cut where cut.workspace_id = ${workspaceId} and cut.session_id = ${sessionId}
          and cut.type = 'session.rewound' and cut.seq > ${madisonChatEvents.seq} and (cut.payload ->> 'seq')::int <= ${madisonChatEvents.seq})`,
      ),
    )
    .orderBy(desc(madisonChatEvents.seq))
    .limit(1);
  return row ?? null;
}

/** One message to Madison by its id, also one that a rewind cut out. Null while it is not stored. */
export async function findQuestion(
  db: Pick<MadisonDb, 'select'>,
  { workspaceId, sessionId, messageId }: { workspaceId: string; sessionId: string; messageId: string },
): Promise<MadisonChatEventRow | null> {
  const [row] = await db
    .select()
    .from(madisonChatEvents)
    .where(
      and(
        eq(madisonChatEvents.workspaceId, workspaceId),
        eq(madisonChatEvents.sessionId, sessionId),
        eq(madisonChatEvents.type, 'user.message'),
        sql`${madisonChatEvents.payload} ->> 'messageId' = ${messageId}`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Which of these chats an app started, through the MCP address: an app writes only there. */
export async function listChatsOfApps(
  db: MadisonDb,
  { workspaceId, sessionIds }: { workspaceId: string; sessionIds: string[] },
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db
    .select({ id: madisonChatEvents.sessionId })
    .from(madisonChatEvents)
    .where(
      and(
        eq(madisonChatEvents.workspaceId, workspaceId),
        inArray(madisonChatEvents.sessionId, sessionIds),
        eq(madisonChatEvents.type, 'user.message'),
        sql`${madisonChatEvents.payload} ->> 'fromApp' is not null`,
      ),
    )
    .groupBy(madisonChatEvents.sessionId);
  return new Set(rows.map(({ id }) => id));
}

/** The end of the unbroken run of seqs that starts right after `from`; a gap stops it, so the sender resends from there. */
export function contiguousAck({ from, seqs }: { from: number; seqs: number[] }): number {
  let ack = from;
  for (const seq of seqs) {
    if (seq !== ack + 1) break;
    ack = seq;
  }
  return ack;
}

/**
 * Stores a callback batch and moves the session's ack in one transaction, so a batch that dies half way is resent whole.
 * A seq already stored is overwritten with the same event, which is what makes a resend harmless. Null, and nothing stored, when the chat is
 * gone: its row is locked first, so a purge at the same time either waits for this batch and removes it too, or was before it.
 */
export async function storeChatEvents(
  db: MadisonDb,
  {
    session,
    events,
    state,
  }: {
    session: Pick<MadisonChatSessionRow, 'workspaceId' | 'id' | 'lastSeq'>;
    events: AgentEvent[];
    state: ChatSessionState;
  },
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const [chat] = await tx
      .select({ id: madisonChatSessions.id })
      .from(madisonChatSessions)
      .where(and(eq(madisonChatSessions.workspaceId, session.workspaceId), eq(madisonChatSessions.id, session.id)))
      .for('update');
    if (!chat) return null;
    if (events.length > 0) {
      await tx
        .insert(madisonChatEvents)
        .values(
          events.map((event) => ({
            workspaceId: session.workspaceId,
            sessionId: session.id,
            seq: event.seq,
            type: event.type,
            payload: event.payload,
            ts: new Date(event.ts),
          })),
        )
        .onConflictDoUpdate({
          target: [madisonChatEvents.workspaceId, madisonChatEvents.sessionId, madisonChatEvents.seq],
          set: { type: sql`excluded.type`, payload: sql`excluded.payload`, ts: sql`excluded.ts` },
        });
    }
    const stored = await tx
      .select({ seq: madisonChatEvents.seq })
      .from(madisonChatEvents)
      .where(
        and(
          eq(madisonChatEvents.workspaceId, session.workspaceId),
          eq(madisonChatEvents.sessionId, session.id),
          gt(madisonChatEvents.seq, session.lastSeq),
        ),
      )
      .orderBy(asc(madisonChatEvents.seq))
      .limit(ACK_SCAN_LIMIT);
    const lastSeq = contiguousAck({ from: session.lastSeq, seqs: stored.map((row) => row.seq) });
    await tx
      .update(madisonChatSessions)
      .set({ ...state, lastSeq })
      .where(and(eq(madisonChatSessions.workspaceId, session.workspaceId), eq(madisonChatSessions.id, session.id)));
    return lastSeq;
  });
}
