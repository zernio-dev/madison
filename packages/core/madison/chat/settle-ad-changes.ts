import { withRequestWorkspace, withWorkspace } from '@madison/core/db/client';
import { logger } from '../../logger';
import { recordAudit } from '../audit-log';
import { findLastNote } from '../repositories/chat.repository';
import { agentBackend } from './agent-backend';
import { keepAdChangeEnds } from './ad-change-ends';
import { listNews, stateOfConfirmed } from './confirmed-changes';

/**
 * Reads how the confirmed ad changes ended whose end nobody has read yet, and keeps it (`ad_change.ended`). Zernio has the truth, so it is asked
 * when a person looks, and no page waits for it: the callers run this after their answer.
 */

/** `sessionId`: only the confirms of this chat. Never throws: a result that is not read now is read at the next look. */
export async function settleAdChanges(which: { workspaceId: string; sessionId?: string }): Promise<void> {
  try {
    // Also outside a request: the object of a hosted Madison is the one of the workspace that is open.
    await withRequestWorkspace(which.workspaceId, () => settle(which));
  } catch (error) {
    logger.error(`[ad-changes/settle] the results were not read: ${error instanceof Error ? error.name : 'unknown'}`);
  }
}

const settle = ({ workspaceId, sessionId }: { workspaceId: string; sessionId?: string }) =>
  keepAdChangeEnds({
    workspaceId,
    sessionId,
    inWorkspace: (run) => withWorkspace(workspaceId, run),
    readResults: (confirms) => agentBackend().adChangeResults({ confirms }),
  });

/** Takes a failed or unknown confirm out of the list of its chat, for everybody. One that waits or runs stays: nobody knows its end yet. */
export async function dismissAdChange({
  workspaceId,
  sessionId,
  changeId,
  userId,
}: {
  workspaceId: string;
  sessionId: string;
  changeId: string;
  userId: string;
}): Promise<'dismissed' | 'in_progress' | 'not_found'> {
  return withWorkspace(workspaceId, async (db) => {
    const state = await stateOfConfirmed(db, { workspaceId, sessionId, changeId });
    if (state === 'in_progress' || state === 'waiting') return 'in_progress';
    if (state !== 'failed' && state !== 'unknown') return state === 'dismissed' ? 'dismissed' : 'not_found';
    await recordAudit(db, { workspaceId, action: 'ad_change.dismissed', actorUserId: userId, detail: { changeId, chatId: sessionId } });
    return 'dismissed';
  });
}

/** How long a message waits for the results of now. */
const NOTE_WAIT_MS = 4_000;
/** A chat that was never told anything hears the news of so many days. */
const FIRST_NEWS_MS = 3 * 24 * 60 * 60 * 1000;
const NEWS_MAX = 100;
/** A note that is longer is refused by the agent service, and cut by the object of a hosted workspace. */
const NOTE_MAX = 9_000;
/** The news go back this long before the last message that had some; what it said is not said again. */
const OVERLAP_MS = 60_000;

/** A name or a reason inside a line of Madison's own: one line, with no bracket that could end it. */
const inLine = (text: string, max: number) => {
  const plain = text.replace(/[[\]\s\p{Cc}]+/gu, ' ').trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
};

/** The object of a hosted workspace knows the lines of an end by these words (`withoutHeard` in infra/worker/src/replay.ts). */
const NEWS: Record<string, (reason: string | null) => string> = {
  pushed: () => 'done. It is on the ad network.',
  failed: (reason) => `failed. ${reason ? inLine(reason, 600) : 'No reason is known.'}`,
  unknown: () => 'the result is not known. Check the ad account before you stage it again.',
  in_progress: () => 'in progress. Zernio still writes it. Do not stage it again.',
  waiting: () => 'waiting. Madison sends it after the others. Do not stage it again.',
  not_sent: (reason) => `not sent. ${reason ? `${inLine(reason, 600)} ` : ''}It is staged as before.`,
};

/** Told with every message. */
const GOES_ON = ['in_progress', 'waiting'];

/**
 * What came of the ad changes that a person confirmed in this chat, for the agent's next message: each end once, and each one that still runs
 * with every message. Null when there is nothing to tell. It is not told to the person, and starts no turn.
 */
export async function adChangeNews({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      settleAdChanges({ workspaceId, sessionId }),
      new Promise<void>((resolve) => (timer = setTimeout(resolve, NOTE_WAIT_MS))),
    ]);
    const { last, rows } = await withWorkspace(workspaceId, async (db) => {
      const last = await findLastNote(db, { workspaceId, sessionId });
      // An end can be written while the last message was on its way.
      const since = new Date(last ? last.at.getTime() - OVERLAP_MS : Date.now() - FIRST_NEWS_MS);
      return { last, rows: await listNews(db, { workspaceId, sessionId, since, limit: NEWS_MAX + 1 }) };
    });
    const lines = rows.flatMap(({ changeId, state, reason, change }) => {
      const named = change?.targetName ?? change?.diff.find(({ field }) => /(?:^|\.)name$/.test(field))?.after;
      const name = typeof named === 'string' && named ? `"${inLine(named, 120)}" (change ${changeId})` : `Change ${changeId}`;
      const line = `- ${name}: ${NEWS[state]?.(reason) ?? NEWS.unknown!(null)}`;
      return !GOES_ON.includes(state) && last?.note.includes(line) ? [] : [line];
    });
    if (lines.length === 0) return null;
    let length = 0;
    const told = lines.slice(0, NEWS_MAX).filter((line) => (length += line.length + 1) <= NOTE_MAX);
    if (told.length < lines.length || rows.length > NEWS_MAX)
      told.push('- More changes ended. Ask the person to look at the list of the ad changes of this chat.');
    return `[Madison: how the ad changes stand that a person confirmed in this chat.]\n${told.join('\n')}`;
  } catch (error) {
    // A message goes to the agent also when nobody can say how the changes stand.
    logger.error(`[ad-changes/news] not read: ${error instanceof Error ? error.name : 'unknown'}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
