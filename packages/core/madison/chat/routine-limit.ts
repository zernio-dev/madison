import { getDb } from '@madison/core/db';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { cloudMode } from '../install-mode';
import { countDeletedChatRoutines, countLiveChatRoutines, lockChatRoutines } from '../repositories/chat-routines.repository';
import type { MadisonQueries } from '../types';
import { DELETED_ROUTINES_MAX, LIVE_ROUTINES_MAX, ROUTINE_ISSUES } from './routine-issues';

/**
 * Runs `add`, which makes or restores one routine or follow-up. A workspace of a hosted Madison has at most `LIVE_ROUTINES_MAX` of them:
 * the add and the count are one transaction under a lock of the workspace, so two adds at once count each other, and one too many is
 * undone with a 409. The same when `DELETED_ROUTINES_MAX` of them are in Deleted: a delete always works, and the next new one waits. A restore (`fromDeleted`) does not: it makes Deleted smaller. `add` answers null or false when it added nothing. A self-hosted Madison has no such limit.
 */
export async function addWithinRoutineLimit<T>({
  workspaceId,
  add,
  fromDeleted = false,
}: {
  workspaceId: string;
  fromDeleted?: boolean;
  add: (db: MadisonQueries) => Promise<T>;
}): Promise<T> {
  if (!cloudMode()) return add(getDb());
  return getDb().transaction(async (tx) => {
    await lockChatRoutines(tx, { workspaceId });
    const added = await add(tx);
    if (!added) return added;
    const refuse = (message: string) => new ApiError({ code: ErrorCodes.USAGE_LIMIT_REACHED, status: 409, message });
    if ((await countLiveChatRoutines(tx, { workspaceId })) > LIVE_ROUTINES_MAX) throw refuse(ROUTINE_ISSUES.tooMany);
    if (!fromDeleted && (await countDeletedChatRoutines(tx, { workspaceId })) >= DELETED_ROUTINES_MAX)
      throw refuse(ROUTINE_ISSUES.tooManyDeleted);
    return added;
  });
}
