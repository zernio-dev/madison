import { getDb } from '@madison/core/db';
import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { cloudMode } from '../install-mode';
import { countLiveChatRoutines, lockChatRoutines } from '../repositories/chat-routines.repository';
import type { MadisonQueries } from '../types';
import { LIVE_ROUTINES_MAX, ROUTINE_ISSUES } from './routine-issues';

/**
 * Runs `add`, which makes or restores one routine or follow-up. A workspace of a hosted Madison has at most `LIVE_ROUTINES_MAX` of them:
 * the add and the count are one transaction under a lock of the workspace, so two adds at once count each other, and one too many is
 * undone with a 409. `add` answers null or false when it added nothing. A self-hosted Madison has no such limit.
 */
export async function addWithinRoutineLimit<T>({
  workspaceId,
  add,
}: {
  workspaceId: string;
  add: (db: MadisonQueries) => Promise<T>;
}): Promise<T> {
  if (!cloudMode()) return add(getDb());
  return getDb().transaction(async (tx) => {
    await lockChatRoutines(tx, { workspaceId });
    const added = await add(tx);
    if (added && (await countLiveChatRoutines(tx, { workspaceId })) > LIVE_ROUTINES_MAX)
      throw new ApiError({ code: ErrorCodes.USAGE_LIMIT_REACHED, status: 409, message: ROUTINE_ISSUES.tooMany });
    return added;
  });
}
