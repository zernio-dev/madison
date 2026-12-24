import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/** The rules of its own that Madison deleted at Zernio, by their id there, in one row of `madison_state`. No ad account has this id. */
const ROW = 'install:removed-rules';
const t = madisonState;
const kept = sql`coalesce(${t.pendingFindings}, '{}'::jsonb)`;

const removedRule = z.object({
  customerId: z.string(),
  check: z.string(),
  at: z.string(),
  /** `asked`: the delete has no clear answer yet. `making`: Madison asked Zernio to make it again. `back`: it is there again, with a new id. */
  state: z.enum(['asked', 'deleted', 'making', 'back']),
  /** All that Zernio said of the rule. */
  rule: z.record(z.string(), z.unknown()),
});
export type RemovedRule = z.infer<typeof removedRule>;

const rowOf = (workspaceId: string) => and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW));

export async function readRemovedRules(db: MadisonDb, workspaceId: string): Promise<Map<string, RemovedRule>> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  return new Map(Object.entries(row?.values ?? {}).map(([id, text]) => [id, removedRule.parse(JSON.parse(text))]));
}

export async function noteRemovedRule(db: MadisonDb, workspaceId: string, ruleId: string, removed: RemovedRule): Promise<void> {
  const values = { [ruleId]: JSON.stringify(removed) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { pendingFindings: sql`(${kept} || ${JSON.stringify(values)}::jsonb)`, updatedAt: new Date() },
    });
}

/** The rule stays at Zernio after all. */
export async function forgetRemovedRule(db: MadisonDb, workspaceId: string, ruleId: string): Promise<void> {
  await db
    .update(t)
    .set({ pendingFindings: sql`${kept} - ${ruleId}::text` })
    .where(rowOf(workspaceId));
}
