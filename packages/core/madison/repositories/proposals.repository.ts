// The tables of the removed proposals job keep their old rows until a migration drops them; retention still prunes them.
import { and, eq, lt, ne } from 'drizzle-orm';
import { madisonProposalInputs } from '../../db/schema/madison-proposal-inputs';
import { madisonProposals } from '../../db/schema/madison-proposals';
import type { MadisonDb } from '../types';

const inputs = madisonProposalInputs;
const proposals = madisonProposals;

/**
 * Deletes the proposals and the inputs collected before `olderThan`; returns how many rows went. Landing pages stay: the sitemap
 * lists them forever, and a deleted one would come back as new.
 */
export async function pruneProposals(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: Date },
): Promise<number> {
  const deletedProposals = await db
    .delete(proposals)
    .where(and(eq(proposals.workspaceId, workspaceId), eq(proposals.customerId, customerId), lt(proposals.createdAt, olderThan)))
    .returning({ id: proposals.id });
  const deletedInputs = await db
    .delete(inputs)
    .where(
      and(
        eq(inputs.workspaceId, workspaceId),
        eq(inputs.customerId, customerId),
        ne(inputs.source, 'landing'),
        lt(inputs.createdAt, olderThan),
      ),
    )
    .returning({ id: inputs.id });
  return deletedProposals.length + deletedInputs.length;
}
