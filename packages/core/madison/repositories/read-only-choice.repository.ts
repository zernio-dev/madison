import { and, eq } from 'drizzle-orm';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/**
 * That an owner chose "Read only" for the Zernio login of the workspace, in one row of `madison_state`. Not in the sealed row of the login:
 * an older Madison writes that one again at each renewal, without a field that it does not know. No ad account has this id.
 */
const ROW = 'install:read-only-choice';
const t = madisonState;
const rowOf = (workspaceId: string) => and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW));

/** When it was chosen, if that was for a login of this Zernio workspace. `zernioWorkspaceId` null: Zernio did not say which one. */
export async function readReadOnlyChoice(db: MadisonDb, workspaceId: string, zernioWorkspaceId: string | null): Promise<string | null> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  const { since, zernioWorkspaceId: of } = row?.values ?? {};
  return since && (of ?? null) === zernioWorkspaceId ? since : null;
}

export async function saveReadOnlyChoice(
  db: MadisonDb,
  workspaceId: string,
  { since, zernioWorkspaceId }: { since: string; zernioWorkspaceId: string | null },
): Promise<void> {
  const pendingFindings: Record<string, string> = { since, ...(zernioWorkspaceId === null ? {} : { zernioWorkspaceId }) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings, updatedAt: new Date() } });
}

export async function removeReadOnlyChoice(db: MadisonDb, workspaceId: string): Promise<void> {
  await db.delete(t).where(rowOf(workspaceId));
}
