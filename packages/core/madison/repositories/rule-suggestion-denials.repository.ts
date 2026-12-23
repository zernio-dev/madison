import { eq } from 'drizzle-orm';
import { madisonRuleSuggestionDenials } from '../../db/schema/madison-rule-suggestion-denials';
import type { MadisonDb } from '../types';

const t = madisonRuleSuggestionDenials;

/** The starter rules denied in the workspace, as `customerId` -> their keys. */
export async function findDeniedSuggestions(db: MadisonDb, { workspaceId }: { workspaceId: string }): Promise<Map<string, Set<string>>> {
  const rows = await db.select({ customerId: t.customerId, key: t.key }).from(t).where(eq(t.workspaceId, workspaceId));
  const denied = new Map<string, Set<string>>();
  for (const { customerId, key } of rows) denied.set(customerId, (denied.get(customerId) ?? new Set()).add(key));
  return denied;
}

/** A second denial of the same starter rule changes nothing: the first one stays. */
export async function insertDeniedSuggestion(
  db: MadisonDb,
  { workspaceId, customerId, key, deniedBy }: { workspaceId: string; customerId: string; key: string; deniedBy: string },
): Promise<void> {
  await db
    .insert(t)
    .values({ workspaceId, customerId, key, deniedBy })
    .onConflictDoNothing({ target: [t.workspaceId, t.customerId, t.key] });
}
