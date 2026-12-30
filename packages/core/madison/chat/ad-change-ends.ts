import { type AuditAction, type AuditDetail, recordAudits } from '../audit-log';
import type { AdChangeResult } from '../services/agent-client';
import { type ConfirmedChangesDb, confirmsWith, listOpenConfirms, monthBefore, type OpenConfirmRow } from './confirmed-changes';
import { reasonText } from './pushed-changes';

/** One call names at most so many; the agent service asks Zernio for fewer at a time. */
export const CONFIRMS_AT_ONCE = 500;

const ENDED = { done: 'pushed', failed: 'failed', unknown: 'unknown', not_sent: 'not_sent' } as const;
const endedAs = ({ state }: AdChangeResult) => (state in ENDED ? ENDED[state as keyof typeof ENDED] : null);

/** A confirm that has not ended, as the agent side is asked for it. */
export type AskedConfirm = { chatId: string; changeId: string; jobId: string | null; batchId: string | null };

/**
 * Asks how the confirmed ad changes of a workspace stand that have not ended, and writes each end to the audit log, once; also that one which waited
 * is with Zernio now. With none open it is one read of the database, and nobody is asked. It only reads at Zernio, and never confirms. Returns
 * how many ended.
 */
export async function keepAdChangeEnds({
  workspaceId,
  sessionId,
  inWorkspace,
  readResults,
}: {
  workspaceId: string;
  /** Only the confirms of this chat. */
  sessionId?: string;
  /** One short transaction of the workspace: none is open while Zernio is asked. */
  inWorkspace: <T>(run: (db: ConfirmedChangesDb) => Promise<T>) => Promise<T>;
  readResults: (confirms: AskedConfirm[]) => Promise<AdChangeResult[]>;
}): Promise<number> {
  const since = monthBefore(new Date());
  const open = await inWorkspace((db) => listOpenConfirms(db, { workspaceId, sessionId, since, limit: CONFIRMS_AT_ONCE }));
  const asked = open.flatMap(({ chatId, changeId, jobId, batchId }) => (chatId ? [{ chatId, changeId, jobId, batchId }] : []));
  if (asked.length === 0) return 0;
  const results = new Map((await readResults(asked)).map((result) => [result.changeId, result]));
  const ended: Row[] = [];
  const started: Row[] = [];
  for (const confirm of open) {
    const result = results.get(confirm.changeId);
    const outcome = result && endedAs(result);
    if (result && outcome) ended.push({ confirm, outcome, reason: result.reason });
    else if (result?.state === 'in_progress' && confirm.isWaiting) started.push({ confirm, outcome: 'in_progress' });
  }
  if (ended.length + started.length === 0) return 0;
  return inWorkspace(async (db) => {
    await writeOnce(db, 'ad_change.started', { workspaceId, rows: started, since });
    return writeOnce(db, 'ad_change.ended', { workspaceId, rows: ended, since });
  });
}

/** A person took these back before they were sent. */
export const keepStopped = (
  db: ConfirmedChangesDb,
  { workspaceId, confirms, since }: { workspaceId: string; confirms: OpenConfirmRow[]; since: Date },
): Promise<number> =>
  writeOnce(db, 'ad_change.ended', { workspaceId, rows: confirms.map((confirm) => ({ confirm, outcome: 'not_sent' })), since });

type Row = { confirm: OpenConfirmRow; outcome: string; reason?: string };

async function writeOnce(
  db: ConfirmedChangesDb,
  action: Extract<AuditAction, 'ad_change.ended' | 'ad_change.started'>,
  { workspaceId, rows, since }: { workspaceId: string; rows: Row[]; since: Date },
): Promise<number> {
  if (rows.length === 0) return 0;
  // Two pages can ask at the same time.
  const written = await confirmsWith(db, action, { workspaceId, ids: rows.map(({ confirm }) => confirm.id), since });
  const left = rows.filter(({ confirm }) => !written.has(confirm.id));
  await recordAudits(
    db,
    left.map((row) => ({ workspaceId, action, actorUserId: null, detail: detailOf(row) })),
  );
  return left.length;
}

const detailOf = ({ confirm, outcome, reason }: Row): AuditDetail => ({
  changeId: confirm.changeId,
  chatId: confirm.chatId,
  confirmId: confirm.id,
  outcome,
  ...(reason ? { reason: reasonText(reason) } : {}),
});
