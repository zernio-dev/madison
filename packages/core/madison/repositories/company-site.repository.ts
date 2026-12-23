import { and, eq } from 'drizzle-orm';
import { madisonState } from '../../db/schema/madison-state';
import { COMPANY_SITE, STORY_ROW } from '../setup/story';
import type { MadisonDb } from '../types';

/** The company's website, as a person typed it in the set-up; null when nobody did. Never one that the agent wrote. */
export async function readCompanySite(db: MadisonDb, { workspaceId }: { workspaceId: string }): Promise<string | null> {
  const [row] = await db
    .select({ map: madisonState.pendingFindings })
    .from(madisonState)
    .where(and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, STORY_ROW)))
    .limit(1);
  return row?.map?.[COMPANY_SITE] || null;
}
