import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { DELETED_CHAT_DAYS, restorableSince } from '../config';
import {
  findChatRoutine,
  listDeletedChatRoutines as listDeletedRows,
  purgeChatRoutine,
  purgeExpiredChatRoutines,
  restoreChatRoutine,
} from '../repositories/chat-routines.repository';
import { madisonWorkspaces } from '../workspaces';
import type { DeletedChatRoutine } from './contract';
import { toChatRoutine } from './map-rows';
import { addWithinRoutineLimit } from './routine-limit';

const DAY_MS = 24 * 60 * 60 * 1000;
/** More than staff delete in 30 days; the list is a safety net, not a page. */
const DELETED_LIST_LIMIT = 500;

/** The routines in Deleted: deleted in the last `DELETED_CHAT_DAYS` days, last deleted first. `mayPurge`: whether the person who looks may delete it for good. */
export async function listDeletedChatRoutines({
  workspaceId,
  mayPurge,
  now = new Date(),
}: {
  workspaceId: string;
  mayPurge: (routine: { userEmail: string }) => boolean;
  now?: Date;
}): Promise<{ items: DeletedChatRoutine[] }> {
  const rows = await listDeletedRows(getDb(), { workspaceId, since: restorableSince(now), limit: DELETED_LIST_LIMIT });
  return {
    items: rows.flatMap((row) =>
      row.deletedAt
        ? [
            {
              ...toChatRoutine(row),
              deletedAt: row.deletedAt.toISOString(),
              purgeAt: new Date(row.deletedAt.getTime() + DELETED_CHAT_DAYS * DAY_MS).toISOString(),
              canPurge: mayPurge(row),
            },
          ]
        : [],
    ),
  };
}

/**
 * Brings a routine back from Deleted, paused with no next run: a routine deleted weeks ago does not start to run by
 * itself, so staff resume it. False when it was not deleted in the last `DELETED_CHAT_DAYS` days.
 */
export async function restoreDeletedChatRoutine({
  workspaceId,
  routineId,
  now = new Date(),
}: {
  workspaceId: string;
  routineId: string;
  now?: Date;
}): Promise<boolean> {
  const since = restorableSince(now);
  return addWithinRoutineLimit({ workspaceId, fromDeleted: true, add: (tx) => restoreChatRoutine(tx, { workspaceId, routineId, since }) });
}

/**
 * Staff "Delete forever" in Deleted. False when the routine is not in Deleted: a routine in the list is never removed for good in one step.
 * `allow` says whether this person may, and throws when not.
 */
export async function purgeDeletedChatRoutine({
  workspaceId,
  routineId,
  allow,
}: {
  workspaceId: string;
  routineId: string;
  allow: (routine: { userEmail: string }) => Promise<void>;
}): Promise<boolean> {
  const db = getDb();
  const routine = await findChatRoutine(db, { workspaceId, routineId, includeDeleted: true });
  if (!routine?.deletedAt) return false;
  await allow(routine);
  return purgeChatRoutine(db, { workspaceId, routineId });
}

/** The daily purge (with the chats'): every routine deleted more than `DELETED_CHAT_DAYS` days ago goes for good. */
export async function purgeExpiredRoutines({ now = new Date() }: { now?: Date } = {}): Promise<{ purged: number }> {
  const db = getDb();
  const olderThan = restorableSince(now);
  let purged = 0;
  for (const workspace of madisonWorkspaces()) purged += await purgeExpiredChatRoutines(db, { workspaceId: workspace.id, olderThan });
  logger.info('[madison/chat] deleted routines purged', { purged, olderThan: olderThan.toISOString() });
  return { purged };
}
