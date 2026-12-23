import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import { madisonEvents } from '../../db/schema/madison-events';
import { madisonFindingReviews } from '../../db/schema/madison-finding-reviews';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import type { MadisonConfig } from '../config';
import type { MadisonDb } from '../types';
import { pruneJobs } from './agent-jobs.repository';
import { pruneFeedItems } from './feed-items.repository';
import { pruneKeywordAudits } from './keyword-audits.repository';
import { pruneResolvedFindings } from './findings.repository';
import { pruneProposals } from './proposals.repository';
import { pruneScorecards } from './scorecards.repository';

/** Reviews were written per live finding per hour before verdicts were deduplicated, so the first prune deletes in slices. */
export const REVIEW_DELETE_BATCH = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rows the daily sweep deleted past each table's retention. */
type PrunedCounts = {
  reviews: number;
  events: number;
  resolvedFindings: number;
  hourlySweeps: number;
  reportSweeps: number;
  jobs: number;
  scorecards: number;
  feedItems: number;
  keywordAudits: number;
  /** Proposals and the inputs collected with them. */
  proposals: number;
};

async function pruneReviews(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: Date },
): Promise<number> {
  let total = 0;
  for (;;) {
    const slice = db
      .select({ id: madisonFindingReviews.id })
      .from(madisonFindingReviews)
      .where(
        and(
          eq(madisonFindingReviews.workspaceId, workspaceId),
          eq(madisonFindingReviews.customerId, customerId),
          lt(madisonFindingReviews.createdAt, olderThan),
        ),
      )
      .limit(REVIEW_DELETE_BATCH);
    const deleted = await db
      .delete(madisonFindingReviews)
      .where(and(eq(madisonFindingReviews.workspaceId, workspaceId), inArray(madisonFindingReviews.id, slice)))
      .returning({ id: madisonFindingReviews.id });
    total += deleted.length;
    if (deleted.length < REVIEW_DELETE_BATCH) return total;
  }
}

async function pruneEvents(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(madisonEvents)
    .where(and(eq(madisonEvents.workspaceId, workspaceId), eq(madisonEvents.customerId, customerId), lt(madisonEvents.at, olderThan)))
    .returning({ id: madisonEvents.id });
  return deleted.length;
}

/** Hourly sweeps carry no report, so nothing on the Reports tab goes with them. */
async function pruneHourlySweeps(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'hourly'),
        isNull(madisonSweeps.report),
        lt(madisonSweeps.startedAt, olderThan),
      ),
    )
    .returning({ id: madisonSweeps.id });
  return deleted.length;
}

/** The daily and weekly sweeps stay as long as the reports they built. */
async function pruneReportSweeps(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: string; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        inArray(madisonSweeps.kind, ['daily', 'weekly']),
        lt(madisonSweeps.startedAt, olderThan),
      ),
    )
    .returning({ id: madisonSweeps.id });
  return deleted.length;
}

/**
 * Deletes what is past each table's retention. A finding goes after the events and reviews that name it. Deleted chats
 * are not here: the web app purges them, with madison-agentd (chat/purge-chats.ts).
 */
export async function pruneHistory(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    now,
    retention,
  }: { workspaceId: string; customerId: string; now: Date; retention: MadisonConfig['retention'] },
): Promise<PrunedCounts> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
  return {
    reviews: await pruneReviews(db, { workspaceId, customerId, olderThan: before(retention.reviewDays) }),
    events: await pruneEvents(db, { workspaceId, customerId, olderThan: before(retention.eventDays) }),
    resolvedFindings: await pruneResolvedFindings(db, { workspaceId, customerId, olderThan: before(retention.resolvedFindingDays) }),
    hourlySweeps: await pruneHourlySweeps(db, { workspaceId, customerId, olderThan: before(retention.hourlySweepDays) }),
    reportSweeps: await pruneReportSweeps(db, { workspaceId, customerId, olderThan: before(retention.reportSweepDays) }),
    jobs: await pruneJobs(db, { workspaceId, customerId, olderThan: before(retention.jobDays) }),
    scorecards: await pruneScorecards(db, {
      workspaceId,
      customerId,
      olderThan: before(retention.scorecardDays).toISOString().slice(0, 10),
    }),
    feedItems: await pruneFeedItems(db, { workspaceId, customerId, olderThan: before(retention.feedItemDays) }),
    keywordAudits: await pruneKeywordAudits(db, {
      workspaceId,
      customerId,
      olderThan: before(retention.keywordAuditDays).toISOString().slice(0, 10),
    }),
    proposals: await pruneProposals(db, { workspaceId, customerId, olderThan: before(retention.proposalDays) }),
  };
}
