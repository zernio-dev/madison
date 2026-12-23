import { getDb } from '@madison/core/db';
import type { MadisonChatRoutineRow } from '../../db/schema/madison-chat-routines';
import {
  deleteChatFollowup,
  findChatRoutine,
  insertChatRoutine,
  markChatRoutineDeleted,
  updateChatRoutine as updateRoutineRow,
} from '../repositories/chat-routines.repository';
import type { ChatRoutine } from './contract';
import type { ChatRoutineDraft } from './routine-draft';
import { addWithinRoutineLimit } from './routine-limit';
import { toChatRoutine } from './map-rows';
import { nextRunAt } from './routine-message';
import { isMakerGone } from '../stored-errors';
import { changesWork } from './routine-work';

/** Saving a routine reschedules it from now; a paused or unscheduled one has no next run. */
const withNextRun = (draft: ChatRoutineDraft) => ({
  ...draft,
  nextRunAt: draft.enabled && draft.schedule ? nextRunAt(draft.schedule, new Date()) : null,
});

export async function createChatRoutine({
  workspaceId,
  draft,
  userEmail,
}: {
  workspaceId: string;
  draft: ChatRoutineDraft;
  userEmail: string;
}): Promise<ChatRoutine> {
  const routine = { ...withNextRun(draft), workspaceId, userEmail };
  return toChatRoutine(await addWithinRoutineLimit({ workspaceId, add: (tx) => insertChatRoutine(tx, routine) }));
}

/**
 * Null when the routine does not exist or is in Deleted; a follow-up is not one. Its runs act in the name of the person who last said what they do: who changes
 * the text, the scope or the schedule (`editor`) becomes that person. A new name, a pause or another thread changes nobody. `draft` can be
 * made from the row as it is under the lock; what it throws leaves the row as it is.
 */
export async function updateChatRoutine({
  workspaceId,
  routineId,
  draft,
  editor,
}: {
  workspaceId: string;
  routineId: string;
  draft: ChatRoutineDraft | ((saved: MadisonChatRoutineRow) => ChatRoutineDraft);
  editor: string;
}): Promise<ChatRoutine | null> {
  // Read and written under a lock of the row: a change that lands between would put one person's text in another's name.
  return getDb().transaction(async (tx) => {
    const saved = await findChatRoutine(tx, { workspaceId, routineId, lock: true });
    if (saved?.kind !== 'routine') return null;
    const next = typeof draft === 'function' ? draft(saved) : draft;
    const change = {
      ...withNextRun(next),
      ...(changesWork(saved, next) ? { userEmail: editor, ...(isMakerGone(saved.lastError) ? { lastError: null } : {}) } : {}),
    };
    const row = await updateRoutineRow(tx, { workspaceId, routineId, change });
    return row ? toChatRoutine(row) : null;
  });
}

/**
 * Pauses or resumes a routine and changes nothing else, so an older copy in a browser never puts an old text back. Resuming plans the next
 * run from now. Null when there is no such routine, or it is in Deleted; a follow-up is not one.
 */
export async function setChatRoutineEnabled({
  workspaceId,
  routineId,
  enabled,
}: {
  workspaceId: string;
  routineId: string;
  enabled: boolean;
}): Promise<ChatRoutine | null> {
  return getDb().transaction(async (tx) => {
    const saved = await findChatRoutine(tx, { workspaceId, routineId, lock: true });
    if (saved?.kind !== 'routine') return null;
    const change = { enabled, nextRunAt: enabled && saved.schedule ? nextRunAt(saved.schedule, new Date()) : null };
    const row = await updateRoutineRow(tx, { workspaceId, routineId, change });
    return row ? toChatRoutine(row) : null;
  });
}

/**
 * Staff delete: a routine moves to Deleted for `DELETED_CHAT_DAYS` days, paused, and can be restored; a follow-up (a
 * one-off bound to one chat, which staff cancel) goes for good. False when there is no such routine or follow-up, or the
 * routine is already in Deleted.
 */
export async function removeChatRoutine({
  workspaceId,
  routineId,
  now = new Date(),
}: {
  workspaceId: string;
  routineId: string;
  now?: Date;
}): Promise<boolean> {
  const db = getDb();
  if (await markChatRoutineDeleted(db, { workspaceId, routineId, now })) return true;
  return deleteChatFollowup(db, { workspaceId, routineId });
}
