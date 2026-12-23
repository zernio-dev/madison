import { and, eq, inArray, sql } from 'drizzle-orm';
import { madisonSearchIntents } from '../../db/schema/madison-search-intents';
import { normalizeTerm } from '../detectors/aggregate-search-terms';
import type { MadisonDb, SearchIntentInsert, SearchIntentRow } from '../types';

const t = madisonSearchIntents;

/**
 * The classifier's answers on `texts` for one workspace, keyed by normalized text; a text the classifier was never asked about is absent.
 * Per workspace, not shared: the classifier judges a text against the workspace's own product and competitors.
 */
export async function listSearchIntents(
  db: MadisonDb,
  { workspaceId, texts }: { workspaceId: string; texts: string[] },
): Promise<Map<string, SearchIntentRow>> {
  const normalized = [...new Set(texts.map(normalizeTerm))];
  if (normalized.length === 0) return new Map();
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inArray(t.text, normalized)));
  return new Map(rows.map((row) => [row.text, row]));
}

/** A newer answer on a text replaces the older one, whichever model gave it. */
export async function saveSearchIntents(db: MadisonDb, rows: SearchIntentInsert[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(t)
    .values(rows)
    .onConflictDoUpdate({
      target: [t.workspaceId, t.text],
      set: {
        intent: sql`excluded.intent`,
        confidence: sql`excluded.confidence`,
        probabilities: sql`excluded.probabilities`,
        model: sql`excluded.model`,
        updatedAt: sql`now()`,
      },
    });
}
