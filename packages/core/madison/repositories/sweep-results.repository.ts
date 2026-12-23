import type { ReconcilePlan } from '../reconcile-findings';
import type { ChangeEvent, MadisonDb } from '../types';
import { deleteImportedSameActions, writeChanges } from './events.repository';
import { writeReconcilePlan } from './findings.repository';
import { moveChangeCursor } from './state.repository';

export interface ChangesRead {
  events: ChangeEvent[];
  /** The cursor the sweep read from; null on the very first sweep. */
  readFrom: string | null;
  cursor: string;
}

/**
 * The findings, the account changes and the cursor that marks those changes as read go in one transaction:
 * a sweep that dies leaves nothing behind and reads the same changes again, and of two sweeps that read
 * the same changes only the first one stores them (the second fails here and writes nothing). A change already
 * imported from an export gives way to the API's version of it, so the Changes list holds it once.
 */
export async function saveSweepResults(
  db: MadisonDb,
  {
    workspaceId,
    plan,
    changes,
    sweepId,
    customerId,
    now,
  }: {
    workspaceId: string;
    plan: ReconcilePlan;
    changes: ChangesRead | null;
    sweepId: string;
    customerId: string;
    now: Date;
  },
): Promise<void> {
  const nothingFound = plan.inserts.length === 0 && plan.updates.length === 0 && plan.events.length === 0;
  if (nothingFound && !changes) return;
  await db.transaction(async (tx) => {
    await writeReconcilePlan(tx, { workspaceId, plan, sweepId, customerId, now });
    if (!changes) return;
    const moved = await moveChangeCursor(tx, { workspaceId, customerId, from: changes.readFrom, to: changes.cursor });
    if (!moved) throw new Error('Another sweep already stored these account changes');
    await deleteImportedSameActions(tx, { workspaceId, events: changes.events, customerId });
    await writeChanges(tx, { workspaceId, events: changes.events, customerId, sweepId });
  });
}
