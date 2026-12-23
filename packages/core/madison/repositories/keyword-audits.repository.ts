import { and, arrayContains, asc, count, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { madisonAgentJobs } from '../../db/schema/madison-agent-jobs';
import { madisonKeywordAuditItems } from '../../db/schema/madison-keyword-audit-items';
import { madisonKeywordAudits } from '../../db/schema/madison-keyword-audits';
import { type CustomerScope, inCustomers } from './customer-scope';
import type { KeywordAuditDraft } from '../build-keyword-audit';
import type {
  AgentJobRow,
  AuditAction,
  AuditVerdict,
  KeywordAuditCampaignReview,
  KeywordAuditItemRow,
  KeywordAuditRow,
  KeywordItemFilter,
  MadisonDb,
  MadisonQueries,
} from '../types';

const audits = madisonKeywordAudits;
const items = madisonKeywordAuditItems;
const jobs = madisonAgentJobs;

const INSERT_CHUNK = 200;
const UPDATE_CHUNK = 25;

/** A weekly sweep run twice replaces the week's audit and its items (the items cascade with the audit). Returns the new audit id. */
export async function replaceAudit(db: MadisonDb, { audit, items: drafts }: KeywordAuditDraft): Promise<string> {
  return db.transaction(async (tx) => {
    await tx
      .delete(audits)
      .where(
        and(eq(audits.workspaceId, audit.workspaceId), eq(audits.customerId, audit.customerId), eq(audits.weekEnding, audit.weekEnding)),
      );
    const [inserted] = await tx.insert(audits).values(audit).returning({ id: audits.id });
    for (let start = 0; start < drafts.length; start += INSERT_CHUNK) {
      await tx
        .insert(items)
        .values(
          drafts.slice(start, start + INSERT_CHUNK).map((item) => ({ ...item, workspaceId: audit.workspaceId, auditId: inserted.id })),
        );
    }
    return inserted.id;
  });
}

export async function listAudits(
  db: MadisonDb,
  { workspaceId, customerId, limit }: { workspaceId: string; customerId: string; limit: number },
): Promise<KeywordAuditRow[]> {
  return db
    .select()
    .from(audits)
    .where(and(eq(audits.workspaceId, workspaceId), eq(audits.customerId, customerId)))
    .orderBy(desc(audits.weekEnding))
    .limit(limit);
}

export async function findAudit(
  db: MadisonDb,
  { workspaceId, customerId, auditId }: { workspaceId: string; customerId: string; auditId: string },
): Promise<KeywordAuditRow | null> {
  const [row] = await db
    .select()
    .from(audits)
    .where(and(eq(audits.workspaceId, workspaceId), eq(audits.customerId, customerId), eq(audits.id, auditId)))
    .limit(1);
  return row ?? null;
}

/** The audit of the week before `weekEnding`, whatever its state; null for the first one. */
export async function findPreviousAudit(
  db: MadisonDb,
  { workspaceId, customerId, weekEnding }: { workspaceId: string; customerId: string; weekEnding: string },
): Promise<KeywordAuditRow | null> {
  const [row] = await db
    .select()
    .from(audits)
    .where(and(eq(audits.workspaceId, workspaceId), eq(audits.customerId, customerId), lt(audits.weekEnding, weekEnding)))
    .orderBy(desc(audits.weekEnding))
    .limit(1);
  return row ?? null;
}

function matching({ workspaceId, auditId, kind, campaignId, matchSource, matchType, verdict, signal }: KeywordItemFilter) {
  return and(
    eq(items.workspaceId, workspaceId),
    eq(items.auditId, auditId),
    ...(kind ? [eq(items.kind, kind)] : []),
    ...(campaignId ? [eq(items.campaignId, campaignId)] : []),
    ...(matchSource ? [eq(items.matchSource, matchSource)] : []),
    ...(matchType ? [eq(items.matchType, matchType)] : []),
    ...(verdict === 'unreviewed' ? [isNull(items.verdict)] : verdict ? [eq(items.verdict, verdict)] : []),
    ...(signal ? [arrayContains(items.signals, [signal])] : []),
  );
}

/** Biggest spenders first; `limit` null reads the whole audit, as the job input does. */
export async function listAuditItems(
  db: MadisonDb,
  { limit, offset = 0, ...filter }: KeywordItemFilter & { limit: number | null; offset?: number },
): Promise<KeywordAuditItemRow[]> {
  const query = db
    .select()
    .from(items)
    .where(matching(filter))
    .orderBy(desc(items.costMicros), desc(items.clicks), asc(items.text))
    .offset(offset);
  return limit === null ? query : query.limit(limit);
}

/** One item of an audit of these accounts by its id, with the audit's account and week. */
export async function findAuditItem(
  db: MadisonDb,
  { workspaceId, customerId, itemId }: { workspaceId: string; customerId: CustomerScope; itemId: string },
): Promise<{ item: KeywordAuditItemRow; customerId: string; weekEnding: string } | null> {
  const [row] = await db
    .select({ item: items, customerId: audits.customerId, weekEnding: audits.weekEnding })
    .from(items)
    .innerJoin(audits, and(eq(audits.id, items.auditId), eq(audits.workspaceId, items.workspaceId)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, itemId), inCustomers(audits.customerId, customerId)))
    .limit(1);
  return row ?? null;
}

export async function countAuditItems(db: MadisonDb, filter: KeywordItemFilter): Promise<number> {
  const [row] = await db.select({ total: count() }).from(items).where(matching(filter));
  return row?.total ?? 0;
}

/** How many items Madison called a mistake, per audit. */
export async function countMistakes(
  db: MadisonDb,
  { workspaceId, auditIds }: { workspaceId: string; auditIds: string[] },
): Promise<Map<string, number>> {
  if (auditIds.length === 0) return new Map();
  const rows = await db
    .select({ auditId: items.auditId, total: count() })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.auditId, auditIds), eq(items.verdict, 'mistake')))
    .groupBy(items.auditId);
  return new Map(rows.map((row) => [row.auditId, row.total]));
}

/** The items Madison called mistakes, biggest loss first. */
export async function listMistakes(
  db: MadisonDb,
  { workspaceId, auditId, limit }: { workspaceId: string; auditId: string; limit: number },
): Promise<KeywordAuditItemRow[]> {
  return db
    .select()
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.auditId, auditId), eq(items.verdict, 'mistake')))
    .orderBy(desc(sql`coalesce(${items.lostAmount}, 0)`), desc(items.costMicros))
    .limit(limit);
}

/** The newest `keyword-audit` job of each audit, found through the audit id the request carried. */
export async function listAuditJobs(
  db: MadisonQueries,
  { workspaceId, customerId, auditIds }: { workspaceId: string; customerId: string; auditIds: string[] },
): Promise<Map<string, AgentJobRow>> {
  if (auditIds.length === 0) return new Map();
  const auditIdOf = sql<string>`${jobs.params}->>'auditId'`;
  const rows = await db
    .select()
    .from(jobs)
    .where(
      and(eq(jobs.workspaceId, workspaceId), eq(jobs.customerId, customerId), eq(jobs.kind, 'keyword-audit'), inArray(auditIdOf, auditIds)),
    )
    .orderBy(desc(jobs.requestedAt), desc(jobs.id));
  const newest = new Map<string, AgentJobRow>();
  for (const row of rows) {
    const auditId = row.params.auditId;
    if (auditId && !newest.has(auditId)) newest.set(auditId, row);
  }
  return newest;
}

async function sumItemLosses(tx: MadisonQueries, { workspaceId, auditId }: { workspaceId: string; auditId: string }): Promise<number> {
  const [row] = await tx
    .select({ total: sql<number>`coalesce(round(sum(${items.lostAmount})::numeric, 2), 0)::float8` })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.auditId, auditId)));
  return row?.total ?? 0;
}

export interface ItemReview {
  itemId: string;
  verdict: AuditVerdict;
  reason: string;
  lostAmount: number | null;
  action: AuditAction | null;
}

const keptWhenClassifierJudged = <T>(column: typeof items.verdict | typeof items.lostAmount, value: T) =>
  sql<T>`case when ${items.verdictSource} = 'classifier' then ${column} else ${value} end`;

/** Her reason and action land on every item she named; her verdict and loss only where the classifier left the item to her. */
async function reviewItems(
  tx: MadisonQueries,
  { workspaceId, auditId, reviews, now }: { workspaceId: string; auditId: string; reviews: ItemReview[]; now: Date },
): Promise<number> {
  let updated = 0;
  for (let start = 0; start < reviews.length; start += UPDATE_CHUNK) {
    const written = await Promise.all(
      reviews.slice(start, start + UPDATE_CHUNK).map((review) =>
        tx
          .update(items)
          .set({
            verdict: keptWhenClassifierJudged(items.verdict, review.verdict),
            lostAmount: keptWhenClassifierJudged(items.lostAmount, review.lostAmount),
            verdictSource: sql`coalesce(${items.verdictSource}, 'madison')`,
            reason: review.reason,
            action: review.action,
            updatedAt: now,
          })
          .where(and(eq(items.workspaceId, workspaceId), eq(items.id, review.itemId), eq(items.auditId, auditId)))
          .returning({ id: items.id }),
      ),
    );
    updated += written.reduce((sum, rows) => sum + rows.length, 0);
  }
  return updated;
}

/**
 * Madison's answer on an audit: her review of each item she named (an id outside the audit is skipped), her campaign reviews
 * and summary. `lostAmount` falls back to the sum of the item losses, the classifier's and hers, when she gave no total.
 */
export async function applyAuditReview(
  db: MadisonDb,
  {
    workspaceId,
    auditId,
    customerId,
    reviews,
    campaignReviews,
    summary,
    lostAmount,
    now,
  }: {
    workspaceId: string;
    auditId: string;
    customerId: string;
    reviews: ItemReview[];
    campaignReviews: KeywordAuditCampaignReview[];
    summary: string;
    lostAmount: number | null;
    now: Date;
  },
): Promise<{ updated: number; skipped: number } | null> {
  const audit = await findAudit(db, { workspaceId, customerId, auditId });
  if (!audit) return null;
  return db.transaction(async (tx) => {
    const updated = await reviewItems(tx, { workspaceId, auditId, reviews, now });
    const total = lostAmount ?? (await sumItemLosses(tx, { workspaceId, auditId }));
    await tx
      .update(audits)
      .set({ campaignReviews, summary, lostAmount: total, reviewedAt: now, updatedAt: now })
      .where(and(eq(audits.workspaceId, workspaceId), eq(audits.id, auditId)));
    return { updated, skipped: reviews.length - updated };
  });
}

/** Deletes the audits of weeks ending before `olderThan` (a date), items included; returns how many audits. */
export async function pruneKeywordAudits(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: string },
): Promise<number> {
  const deleted = await db
    .delete(audits)
    .where(and(eq(audits.workspaceId, workspaceId), eq(audits.customerId, customerId), lt(audits.weekEnding, olderThan)))
    .returning({ id: audits.id });
  return deleted.length;
}
