import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import { madisonFeedItems, type MadisonFeedKind } from '../../db/schema/madison-feed-items';
import type { FeedbackStats, FeedItemInsert, FeedItemRow, MadisonDb, ReviewFeedback, StreamFilter } from '../types';

const t = madisonFeedItems;

/** A job delivered twice rewrites what Madison said and keeps what staff answered. Returns how many rows were written. */
export async function upsertFeedItems(db: MadisonDb, rows: FeedItemInsert[]): Promise<number> {
  if (rows.length === 0) return 0;
  const written = await db
    .insert(t)
    .values(rows)
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId, t.dedupeKey],
      set: {
        kind: sql`excluded.kind`,
        campaignId: sql`excluded.campaign_id`,
        title: sql`excluded.title`,
        body: sql`excluded.body`,
        actions: sql`excluded.actions`,
        importance: sql`excluded.importance`,
        findingIds: sql`excluded.finding_ids`,
        period: sql`excluded.period`,
        writeup: sql`excluded.writeup`,
        sourceJobId: sql`excluded.source_job_id`,
        publishedAt: sql`case when excluded.kind = 'alert' and excluded.importance = ${t.importance} then ${t.publishedAt} else excluded.published_at end`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: t.id });
  return written.length;
}

function matching({ workspaceId, customerId, since, kinds, importance, campaignId, showCleared }: StreamFilter) {
  return and(
    eq(t.workspaceId, workspaceId),
    inCustomers(t.customerId, customerId),
    ...(since ? [gte(t.publishedAt, since)] : []),
    ...(kinds ? [inArray(t.kind, kinds)] : []),
    ...(importance ? [eq(t.importance, importance)] : []),
    ...(campaignId ? [eq(t.campaignId, campaignId)] : []),
    ...(showCleared ? [] : [isNull(t.dismissedAt)]),
  );
}

export async function listFeedItems(
  db: MadisonDb,
  { limit, offset, ...filter }: StreamFilter & { limit: number; offset: number },
): Promise<FeedItemRow[]> {
  return db.select().from(t).where(matching(filter)).orderBy(desc(t.publishedAt), desc(t.id)).limit(limit).offset(offset);
}

/** The alerts naming any of the findings, newest first. */
export async function listAlertsForFindings(
  db: MadisonDb,
  { workspaceId, customerId, findingIds }: { workspaceId: string; customerId: CustomerScope; findingIds: string[] },
): Promise<FeedItemRow[]> {
  if (findingIds.length === 0) return [];
  const naming = findingIds.map((findingId) => sql`${t.findingIds} @> ${JSON.stringify([findingId])}::jsonb`);
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), eq(t.kind, 'alert'), or(...naming)))
    .orderBy(desc(t.publishedAt), desc(t.id));
}

export async function listExistingDedupeKeys(
  db: MadisonDb,
  { workspaceId, customerId, dedupeKeys }: { workspaceId: string; customerId: CustomerScope; dedupeKeys: string[] },
): Promise<Set<string>> {
  if (dedupeKeys.length === 0) return new Set();
  const rows = await db
    .select({ dedupeKey: madisonFeedItems.dedupeKey })
    .from(madisonFeedItems)
    .where(
      and(
        eq(madisonFeedItems.workspaceId, workspaceId),
        inCustomers(madisonFeedItems.customerId, customerId),
        inArray(madisonFeedItems.dedupeKey, dedupeKeys),
      ),
    );
  return new Set(rows.map((row) => row.dedupeKey));
}

export async function findFeedItem(
  db: MadisonDb,
  { workspaceId, itemId, customerId }: { workspaceId: string; itemId: string; customerId: CustomerScope },
): Promise<FeedItemRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, itemId), inCustomers(t.customerId, customerId)))
    .limit(1);
  return row ?? null;
}

export async function listFeedItemsByJobs(
  db: MadisonDb,
  { workspaceId, customerId, jobIds }: { workspaceId: string; customerId: CustomerScope; jobIds: string[] },
): Promise<FeedItemRow[]> {
  if (jobIds.length === 0) return [];
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), inArray(t.sourceJobId, jobIds)))
    .orderBy(desc(t.publishedAt), desc(t.id));
}

/** The newest item of a kind, by the period it covers; null before the first one. */
export async function findLatestFeedItem(
  db: MadisonDb,
  { workspaceId, customerId, kind }: { workspaceId: string; customerId: CustomerScope; kind: MadisonFeedKind },
): Promise<FeedItemRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), eq(t.kind, kind)))
    .orderBy(desc(t.period), desc(t.publishedAt))
    .limit(1);
  return row ?? null;
}

export async function countFeedItems(db: MadisonDb, filter: StreamFilter): Promise<number> {
  const [row] = await db.select({ total: count() }).from(t).where(matching(filter));
  return row?.total ?? 0;
}

/** Sets the staff verdict on an item; null when the item is not the customer's. */
export async function setFeedItemFeedback(
  db: MadisonDb,
  {
    workspaceId,
    itemId,
    customerId,
    feedback,
    note,
    actor,
    now,
  }: {
    workspaceId: string;
    itemId: string;
    customerId: CustomerScope;
    feedback: ReviewFeedback;
    note: string | null;
    actor: string;
    now: Date;
  },
): Promise<FeedItemRow | null> {
  const [row] = await db
    .update(t)
    .set({ feedback, feedbackNote: note, feedbackBy: actor, feedbackAt: now })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, itemId), inCustomers(t.customerId, customerId)))
    .returning();
  return row ?? null;
}

/** How staff rated what Madison published, overall and per kind, over the items they answered. */
export async function countFeedItemFeedback(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<FeedbackStats> {
  const rows = await db
    .select({ kind: t.kind, feedback: t.feedback, items: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), isNotNull(t.feedback)))
    .groupBy(t.kind, t.feedback);
  const stats: FeedbackStats = { reviews: 0, agree: 0, disagree: 0, byKind: {} };
  for (const row of rows) {
    if (!row.feedback) continue;
    stats.reviews += row.items;
    stats[row.feedback] += row.items;
    const kind = (stats.byKind[row.kind] ??= { agree: 0, disagree: 0 });
    kind[row.feedback] += row.items;
  }
  return stats;
}

/** Clears the items, or brings them back; returns the ids that are the customer's. */
export async function setFeedItemsDismissed(
  db: MadisonDb,
  {
    workspaceId,
    ids,
    customerId,
    dismissed,
    actor,
    now,
  }: {
    workspaceId: string;
    ids: string[];
    customerId: CustomerScope;
    dismissed: boolean;
    actor: string;
    now: Date;
  },
): Promise<string[]> {
  const rows = await db
    .update(t)
    .set(dismissed ? { dismissedAt: now, dismissedBy: actor } : { dismissedAt: null, dismissedBy: null })
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), inArray(t.id, ids)))
    .returning({ id: t.id });
  return rows.map((row) => row.id);
}

export async function pruneFeedItems(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: CustomerScope; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), lt(t.publishedAt, olderThan)))
    .returning({ id: t.id });
  return deleted.length;
}
