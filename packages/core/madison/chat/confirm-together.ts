import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { withWorkspace } from '@madison/core/db/client';
import { logger } from '../../logger';
import { type AuditDetail, recordAudits } from '../audit-log';
import type { PreparedAdChanges } from '../services/agent-client';
import { agentBackend } from './agent-backend';
import { CONFIRMS_AT_ONCE, keepStopped } from './ad-change-ends';
import { listOpenConfirms, monthBefore } from './confirmed-changes';
import { confirmedChangeDetail } from './pushed-changes';

/**
 * Several ad changes that a person confirmed with one click. The agent side sends them alone from here on (apps/server/src/ad-change-batches.ts).
 * It keeps them first and sends nothing; then the audit log gets a row for each; then it starts. So nothing goes out that has no row, and a page
 * that opens at any time reads from the rows how each one stands.
 */

type Chat = { workspaceId: string; sessionId: string };

/** The start is asked for so often. One that does not come through sends nothing: the agent side then gives the changes back by itself. */
const START_TRIES = 3;

export async function confirmTogether({
  workspaceId,
  sessionId,
  changes,
  user,
}: Chat & {
  changes: { changeId: string; seen: string }[];
  user: { id: string; email: string };
}): Promise<{ oneByOne: true } | { oneByOne: false; sent: string[]; refused: PreparedAdChanges['refused'] }> {
  const backend = agentBackend();
  const prepared = await backend.prepareAdChanges({ sessionId, changes, userEmail: user.email, userId: user.id, owner: true });
  if (!prepared) return { oneByOne: true };
  const { batchId, accepted, refused } = prepared;
  const sent = accepted.map(({ change }) => change.id);
  if (sent.length === 0) return { oneByOne: false, sent, refused };
  const detailOf = ({ change, waits }: PreparedAdChanges['accepted'][number]): AuditDetail => ({
    changeId: change.id,
    decision: 'approve',
    chatId: sessionId,
    status: 202,
    outcome: 'in_progress',
    batchId,
    ...(waits ? { waits: true } : {}),
    ...confirmedChangeDetail(change),
  });
  try {
    await withWorkspace(workspaceId, (db) =>
      recordAudits(
        db,
        accepted.map((one) => ({ workspaceId, action: 'ad_change.decided', actorUserId: user.id, detail: detailOf(one) })),
      ),
    );
  } catch (error) {
    logger.error(`[ad-changes/together] the audit rows were not written: ${error instanceof Error ? error.name : 'unknown'}`);
    // Without a start nothing is sent. This lets the person confirm them again at once.
    await backend.stopAdChanges({ confirms: sent.map((changeId) => ({ chatId: sessionId, changeId, batchId })) }).catch(() => []);
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'Madison could not write down who confirmed these changes, so nothing was sent. Try again in a minute.',
    });
  }
  for (let left = START_TRIES; left > 0; left -= 1) {
    try {
      await backend.startAdChanges({ batchId });
      break;
    } catch (error) {
      logger.error(`[ad-changes/together] the start got no answer: ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }
  return { oneByOne: false, sent, refused };
}

/** Takes back the confirmed changes of a chat that Madison did not send yet: they are staged as before. Their ids. */
export async function stopWaiting({ workspaceId, sessionId }: Chat): Promise<string[]> {
  const since = monthBefore(new Date());
  const ids: string[] = [];
  const asked: string[] = [];
  // More than one click can wait, and one look has at most `CONFIRMS_AT_ONCE`. Each change is asked for once: those of a full look that Zernio
  // has already do not hide the others.
  for (;;) {
    const together = await listOpenConfirms(getDb(), {
      workspaceId,
      sessionId,
      since,
      limit: CONFIRMS_AT_ONCE,
      together: { except: asked },
    });
    // Nobody is asked for a chat with none on its way. One in progress counts too: Madison can still hold it, when Zernio does not give its values.
    if (!together.some(({ isOnItsWay }) => isOnItsWay)) return ids;
    const confirms = together.map(({ changeId, batchId }) => ({ chatId: sessionId, changeId, batchId: batchId! }));
    const stopped = new Set(await agentBackend().stopAdChanges({ confirms }));
    const rows = together.filter(({ changeId }) => stopped.has(changeId));
    await withWorkspace(workspaceId, (db) => keepStopped(db, { workspaceId, confirms: rows, since }));
    ids.push(...rows.map(({ changeId }) => changeId));
    if (together.length < CONFIRMS_AT_ONCE) return ids;
    asked.push(...together.map(({ changeId }) => changeId));
  }
}
