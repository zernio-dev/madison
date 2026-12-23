import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { madisonFindingReviews } from '../../db/schema/madison-finding-reviews';
import { madisonFindings } from '../../db/schema/madison-findings';
import type { FindingRow, MadisonDb, ReviewRow } from '../types';

type ReviewInsert = typeof madisonFindingReviews.$inferInsert;

/** A verdict is confirmed (`updated_at`) by every triage that still agrees with it; one this old was not looked at for a day and a night. */
const VERDICT_TTL_MS = 30 * 60 * 60 * 1000;

/**
 * Whether the finding in the outer query belongs in the Important list: only a current "not important" verdict hides it,
 * one made at the finding's present severity within the last hours. A critical finding, or one never reviewed, always shows.
 */
export function shownAsImportant(now: Date): SQL {
  const cutoff = new Date(now.getTime() - VERDICT_TTL_MS);
  // Parenthesised whole: and() joins raw SQL as is, so a bare `or` would let every critical finding past the other filters.
  return sql`(not coalesce((
    select not r.important and r.finding_severity = ${madisonFindings.severity} and (r.updated_at >= ${cutoff} or ${madisonFindings.state} = 'resolved')
    from ${madisonFindingReviews} as r
    where r.workspace_id = ${madisonFindings.workspaceId} and r.finding_id = ${madisonFindings.id}
    order by r.sweep_started_at desc, r.created_at desc, r.id desc limit 1
  ), false) or ${madisonFindings.severity} = 'critical')`;
}

/** The same rule for one finding and its latest review: whether the verdict is still about what the finding is now. Never of a critical one. */
export function verdictStands({ review, finding, now }: { review: ReviewRow; finding: Pick<FindingRow, 'severity' | 'state'>; now: Date }) {
  const fresh = review.updatedAt.getTime() >= now.getTime() - VERDICT_TTL_MS || finding.state === 'resolved';
  return finding.severity !== 'critical' && review.findingSeverity === finding.severity && fresh;
}

export async function listLatestReviews(
  db: MadisonDb,
  { workspaceId, findingIds }: { workspaceId: string; findingIds: string[] },
): Promise<Map<string, ReviewRow>> {
  if (findingIds.length === 0) return new Map();
  const latestOfItsFinding = sql`${madisonFindingReviews.id} = (
    select latest.id from ${madisonFindingReviews} as latest
    where latest.workspace_id = ${madisonFindingReviews.workspaceId} and latest.finding_id = ${madisonFindingReviews.findingId}
    order by latest.sweep_started_at desc, latest.created_at desc, latest.id desc limit 1
  )`;
  const rows = await db
    .select()
    .from(madisonFindingReviews)
    .where(
      and(eq(madisonFindingReviews.workspaceId, workspaceId), inArray(madisonFindingReviews.findingId, findingIds), latestOfItsFinding),
    );
  return new Map(rows.map((row) => [row.findingId, row]));
}

/** The reviews a job stored, to tell which verdict an alert of that job was raised on. */
export async function listJobReviews(
  db: MadisonDb,
  { workspaceId, jobIds }: { workspaceId: string; jobIds: string[] },
): Promise<ReviewRow[]> {
  if (jobIds.length === 0) return [];
  return db
    .select()
    .from(madisonFindingReviews)
    .where(and(eq(madisonFindingReviews.workspaceId, workspaceId), inArray(madisonFindingReviews.jobId, jobIds)));
}

/** The verdict still stands: `updated_at` says when Madison last confirmed it, so the Important list keeps trusting it. */
export async function confirmReview(
  db: MadisonDb,
  { workspaceId, reviewId, now }: { workspaceId: string; reviewId: string; now: Date },
): Promise<void> {
  await db
    .update(madisonFindingReviews)
    .set({ updatedAt: now })
    .where(and(eq(madisonFindingReviews.workspaceId, workspaceId), eq(madisonFindingReviews.id, reviewId)));
}

/** A callback madison-agentd delivers twice stores each review once. Returns how many rows were new. */
export async function insertReviews(db: MadisonDb, rows: ReviewInsert[]): Promise<number> {
  if (rows.length === 0) return 0;
  const inserted = await db.insert(madisonFindingReviews).values(rows).onConflictDoNothing().returning({ id: madisonFindingReviews.id });
  return inserted.length;
}
