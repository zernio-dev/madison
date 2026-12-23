import { and, eq, sql } from 'drizzle-orm';
import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb, MadisonQueries, StateRow } from '../types';

type State = Partial<Pick<StateRow, 'pendingFindings' | 'snapshot'>>;

export async function findState(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<StateRow | null> {
  const [row] = await db
    .select()
    .from(madisonState)
    .where(and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, customerId)))
    .limit(1);
  return row ?? null;
}

/** Writes only the fields given, so each sweep kind updates what it owns and leaves the rest. */
export async function saveState(
  db: MadisonDb,
  { workspaceId, customerId, state }: { workspaceId: string; customerId: string; state: State },
): Promise<void> {
  await db
    .insert(madisonState)
    .values({ workspaceId, customerId, ...state })
    .onConflictDoUpdate({ target: [madisonState.workspaceId, madisonState.customerId], set: { ...state, updatedAt: new Date() } });
}

/** Moves the change cursor only when it still stands where this sweep read from; false means another sweep moved it first. */
export async function moveChangeCursor(
  tx: MadisonQueries,
  { workspaceId, customerId, from, to }: { workspaceId: string; customerId: string; from: string | null; to: string },
): Promise<boolean> {
  const moved = await tx
    .insert(madisonState)
    .values({ workspaceId, customerId, changeEventCursor: to })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: { changeEventCursor: to, updatedAt: new Date() },
      setWhere: sql`${madisonState.changeEventCursor} is not distinct from ${from}`,
    })
    .returning({ customerId: madisonState.customerId });
  return moved.length > 0;
}
