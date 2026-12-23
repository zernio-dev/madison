import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { listExpiredDeletedChatIds } from '../repositories/chat.repository';
import { madisonWorkspaces } from '../workspaces';
import { restorableSince } from '../config';
import { purgeChatSession } from './edit-session';

/** Chats read at a time. */
const PURGE_BATCH = 100;
/** No new chat is started past this, so a run ends inside the route's 300 s even when madison-agentd is slow (20 s a call at most). */
const PURGE_BUDGET_MS = 240_000;

export interface PurgedChats {
  purged: number;
  /** Restored while the purge ran, so kept. */
  kept: number;
  failed: number;
}

/**
 * The daily purge: every chat deleted more than `DELETED_CHAT_DAYS` days ago goes for good, on madison-agentd first (its
 * log, worktree and staged edits), then here (events, reports, row). One that fails stays, is logged, and is tried again
 * on the next run, so a second run only finishes what the first left. madison-agentd starts it once a day.
 */
export async function purgeExpiredChats({
  now = new Date(),
  budgetMs = PURGE_BUDGET_MS,
  clock = Date.now,
}: { now?: Date; budgetMs?: number; clock?: () => number } = {}): Promise<PurgedChats> {
  const db = getDb();
  const stopAt = clock() + budgetMs;
  const olderThan = restorableSince(now);
  const total: PurgedChats = { purged: 0, kept: 0, failed: 0 };
  for (const workspace of madisonWorkspaces()) {
    // The chats that stay are still the oldest: the next read leaves them out, so they never hold back the newer ones.
    const stay: string[] = [];
    let ids: string[];
    do {
      ids = await listExpiredDeletedChatIds(db, { workspaceId: workspace.id, olderThan, limit: PURGE_BATCH, skip: [...stay] });
      for (const sessionId of ids) {
        if (clock() >= stopAt) {
          logger.info('[madison/chat] purge stopped at its time budget; the rest goes on the next run', { workspaceId: workspace.id });
          ids = [];
          break;
        }
        try {
          if (await purgeChatSession({ workspaceId: workspace.id, sessionId, expiredBefore: olderThan })) {
            total.purged += 1;
            continue;
          }
          total.kept += 1;
        } catch (error) {
          total.failed += 1;
          logger.warn('[madison/chat] deleted chat not purged, tried again on the next run', {
            workspaceId: workspace.id,
            sessionId,
            error,
          });
        }
        stay.push(sessionId);
      }
    } while (ids.length === PURGE_BATCH);
  }
  logger.info('[madison/chat] deleted chats purged', { ...total, olderThan: olderThan.toISOString() });
  return total;
}
