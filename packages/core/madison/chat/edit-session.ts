import { getDb } from '@madison/core/db';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { restorableSince } from '../config';
import {
  findChatSession,
  markChatSessionDeleted,
  purgeChatSession as purgeSessionRows,
  renameChatSession as renameSessionRow,
  restoreChatSession as restoreSessionRow,
} from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';
import { stopWaiting } from './confirm-together';

/** Longer than any restore takes: a chat deleted this long before the purge's cut-off has no restore running. */
const RESTORE_SETTLED_MS = 24 * 60 * 60 * 1000;

const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404;

/** False when the chat does not exist. */
export async function renameChatSession({
  workspaceId,
  sessionId,
  title,
}: {
  workspaceId: string;
  sessionId: string;
  title: string;
}): Promise<boolean> {
  return renameSessionRow(getDb(), { workspaceId, sessionId, title });
}

/**
 * Closes the session on madison-agentd, then moves the chat to Deleted. Nothing is removed: madison-agentd keeps its log and
 * staged edits, and the events stay stored, until the purge `DELETED_CHAT_DAYS` later. A session the service no longer knows
 * is as closed as it gets, so its 404 does not keep the chat in the list. False when the chat does not exist.
 *
 * The confirmed ad changes that Madison still holds are taken back first: nobody could see or stop them any more. Without an answer to that, the chat stays.
 */
export async function removeChatSession({
  workspaceId,
  sessionId,
  now = new Date(),
}: {
  workspaceId: string;
  sessionId: string;
  now?: Date;
}): Promise<boolean> {
  const db = getDb();
  if (!(await findChatSession(db, { workspaceId, sessionId }))) return false;
  await stopWaiting({ workspaceId, sessionId });
  await agentBackend()
    .closeSession({ sessionId })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
    });
  return markChatSessionDeleted(db, { workspaceId, sessionId, now });
}

/**
 * Brings a deleted chat back from Deleted as it was: its messages, its reports and its staged edits. madison-agentd reopens
 * it first; if it no longer has the chat, the chat cannot work again and stays in Deleted (409). False when there is no
 * chat deleted in the last `DELETED_CHAT_DAYS` days.
 */
export async function restoreDeletedChatSession({
  workspaceId,
  sessionId,
  now = new Date(),
}: {
  workspaceId: string;
  sessionId: string;
  now?: Date;
}): Promise<boolean> {
  const db = getDb();
  const since = restorableSince(now);
  const session = await findChatSession(db, { workspaceId, sessionId, includeDeleted: true });
  if (!session?.deletedAt || session.deletedAt < since) return false;
  await agentBackend()
    .reopenSession({ sessionId })
    .catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      throw new ApiError({
        code: ErrorCodes.INVALID_RESOURCE_STATE,
        status: 409,
        message: 'Madison no longer has this conversation, so it cannot be restored. Delete it for good instead.',
      });
    });
  // If this write fails, madison-agentd holds the chat open while it stays in Deleted. That is left as it is: closing it
  // again could break a chat whose write landed after all (a client timeout), and the daily purge removes an open session
  // of a chat still in Deleted a day after its 30 days.
  return restoreSessionRow(db, { workspaceId, sessionId, since });
}

/**
 * Deletes a chat in Deleted for good, now: madison-agentd first (log, worktree, staged edits), then its events, reports and row here.
 * A session the service no longer knows is already gone there. False when no such chat is in Deleted: a chat in the list is never
 * removed for good in one step. `allow` says whether this person may, and throws when not; it is asked before anything goes.
 * madison-agentd refuses (409) a session that is open again, so a restore that lands meanwhile wins. A hosted workspace cannot refuse: a
 * restore that lands while its messages are deleted keeps the chat's row and its reports, not its messages.
 *
 * `expiredBefore` is the daily purge: only a chat still deleted before then goes, and nobody is asked. A chat past it by more than `RESTORE_SETTLED_MS` cannot have a restore running, so it
 * is purged even if madison-agentd holds it open (a restore whose answer was lost): it is never left behind.
 */
export async function purgeChatSession({
  workspaceId,
  sessionId,
  expiredBefore,
  allow,
}: { workspaceId: string; sessionId: string } & (
  | { expiredBefore: Date; allow?: undefined }
  | { expiredBefore?: undefined; allow: (chat: { userEmail: string }) => Promise<void> }
)): Promise<boolean> {
  const db = getDb();
  const session = await findChatSession(db, { workspaceId, sessionId, includeDeleted: true });
  if (!session?.deletedAt) return false;
  if (expiredBefore && session.deletedAt >= expiredBefore) return false;
  await allow?.(session);
  const ifClosed = !expiredBefore || session.deletedAt.getTime() >= expiredBefore.getTime() - RESTORE_SETTLED_MS;
  const restored = await agentBackend()
    .purgeSession({ sessionId, ifClosed })
    .then(
      () => false,
      (error: unknown) => {
        if (isNotFound(error)) return false;
        if (expiredBefore && error instanceof ApiError && error.status === 409) return true;
        throw error;
      },
    );
  if (restored) return false;
  return purgeSessionRows(db, { workspaceId, sessionId, expiredBefore });
}
