import { getDb } from '@madison/core/db';
import { findChatRoutine } from '../repositories/chat-routines.repository';
import { DELETED_CHAT_DAYS, restorableSince } from '../config';
import {
  countChatSessions,
  findChatSession,
  listChatEvents,
  listChatSessions as listSessionRows,
  listDeletedChatSessions as listDeletedRows,
} from '../repositories/chat.repository';
import type { ChatEvent, ChatSession, DeletedChatSession } from './contract';
import { toChatEvent, toChatSession } from './map-rows';

export interface ChatSessionsPage {
  items: ChatSession[];
  total: number;
}

export interface ChatSessionDetail {
  session: ChatSession;
  /** Stored events after `after`, oldest first; a full page means there may be more to read from its last seq. */
  events: ChatEvent[];
  /** The server's clock at this answer: the page counts the time of a turn with it, also when the clock of the computer is wrong. */
  now: string;
}

const TURN_ENDS = ['success', 'error', 'interrupted'] as const;
/** As the open chat reads the same event: an end that it does not know is an error. */
const turnEnd = (status: string | null) => (status === null ? null : (TURN_ENDS.find((known) => known === status) ?? 'error'));

export async function listChatSessions({
  workspaceId,
  limit,
  skip,
  routineId,
}: {
  workspaceId: string;
  limit: number;
  skip: number;
  routineId?: string;
}): Promise<ChatSessionsPage> {
  const db = getDb();
  const [rows, total] = await Promise.all([
    listSessionRows(db, { workspaceId, limit, offset: skip, routineId }),
    countChatSessions(db, { workspaceId, routineId }),
  ]);
  return {
    items: rows.map(({ session, routineName, lastTurn, cardOpen }) => ({
      ...toChatSession({ row: session, routineName }),
      lastTurn: turnEnd(lastTurn),
      asks: session.status === 'waiting' || cardOpen,
    })),
    total,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** More deleted chats than staff delete in 30 days; past it, the oldest are not listed until the purge. */
const DELETED_LIST_LIMIT = 500;

/** The chats in Deleted, last deleted first: the ones deleted in the last `DELETED_CHAT_DAYS` days, which can still be restored. `mayPurge`: whether the person who looks may delete it for good. */
export async function listDeletedChatSessions({
  workspaceId,
  mayPurge,
  now = new Date(),
}: {
  workspaceId: string;
  mayPurge: (chat: { userEmail: string }) => boolean;
  now?: Date;
}): Promise<{ items: DeletedChatSession[] }> {
  const rows = await listDeletedRows(getDb(), { workspaceId, since: restorableSince(now), limit: DELETED_LIST_LIMIT });
  return {
    items: rows.flatMap(({ session, routineName }) =>
      session.deletedAt
        ? [
            {
              ...toChatSession({ row: session, routineName }),
              deletedAt: session.deletedAt.toISOString(),
              purgeAt: new Date(session.deletedAt.getTime() + DELETED_CHAT_DAYS * DAY_MS).toISOString(),
              canPurge: mayPurge(session),
            },
          ]
        : [],
    ),
  };
}

export async function readChatSession({
  workspaceId,
  sessionId,
  after,
  limit,
}: {
  workspaceId: string;
  sessionId: string;
  after: number;
  limit: number;
}): Promise<ChatSessionDetail | null> {
  const db = getDb();
  const [session, events] = await Promise.all([
    findChatSession(db, { workspaceId, sessionId }),
    listChatEvents(db, { workspaceId, sessionId, after, limit }),
  ]);
  if (!session) return null;
  const routine = session.routineId ? await findChatRoutine(db, { workspaceId, routineId: session.routineId, includeDeleted: true }) : null;
  return {
    session: toChatSession({ row: session, routineName: routine?.name ?? null }),
    events: events.map(toChatEvent),
    now: new Date().toISOString(),
  };
}
