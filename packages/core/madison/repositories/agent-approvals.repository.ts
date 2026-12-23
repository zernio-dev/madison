import { and, eq, gt, isNull } from 'drizzle-orm';
import { madisonAgentApprovals, type MadisonAgentApprovalRow } from '../../db/schema/madison-agent-approvals';
import type { MadisonDb } from '../types';

const t = madisonAgentApprovals;

export type AgentApprovalInsert = Pick<
  MadisonAgentApprovalRow,
  'workspaceId' | 'sessionId' | 'toolUseId' | 'toolName' | 'inputHash' | 'approvedBy' | 'approvedAt'
>;

/** Records an Allow; a second Allow for the same tool call (a double click) keeps the first. True when this call inserted it. */
export async function insertAgentApproval(db: MadisonDb, approval: AgentApprovalInsert): Promise<boolean> {
  const rows = await db
    .insert(t)
    .values(approval)
    .onConflictDoNothing({ target: [t.workspaceId, t.sessionId, t.toolUseId] })
    .returning({ id: t.id });
  return rows.length > 0;
}

export async function findAgentApproval(
  db: MadisonDb,
  { workspaceId, sessionId, toolUseId }: { workspaceId: string; sessionId: string; toolUseId: string },
): Promise<MadisonAgentApprovalRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.sessionId, sessionId), eq(t.toolUseId, toolUseId)))
    .limit(1);
  return row ?? null;
}

/** Removes an unused approval: staff denied the call, or the Allow never reached madison-agentd. */
export async function deleteUnusedAgentApproval(
  db: MadisonDb,
  { workspaceId, sessionId, toolUseId }: { workspaceId: string; sessionId: string; toolUseId: string },
): Promise<void> {
  await db.delete(t).where(and(eq(t.workspaceId, workspaceId), eq(t.sessionId, sessionId), eq(t.toolUseId, toolUseId), isNull(t.usedAt)));
}

/**
 * Marks the approval used, only if it is still unused, for this tool and input, and not older than `approvedAfter`.
 * One statement, so two writes racing on one approval cannot both get it. Null when none matched.
 */
export async function useAgentApproval(
  db: MadisonDb,
  {
    workspaceId,
    sessionId,
    toolUseId,
    toolName,
    inputHash,
    approvedAfter,
    now,
  }: {
    workspaceId: string;
    sessionId: string;
    toolUseId: string;
    toolName: string;
    inputHash: string;
    approvedAfter: Date;
    now: Date;
  },
): Promise<MadisonAgentApprovalRow | null> {
  const [row] = await db
    .update(t)
    .set({ usedAt: now })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.sessionId, sessionId),
        eq(t.toolUseId, toolUseId),
        eq(t.toolName, toolName),
        eq(t.inputHash, inputHash),
        isNull(t.usedAt),
        gt(t.approvedAt, approvedAfter),
      ),
    )
    .returning();
  return row ?? null;
}
