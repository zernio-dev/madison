import { getDb } from '@madison/core/db';
import { countFindings, countLiveFindings, listFindings } from '../repositories/findings.repository';
import { reviewRunningSince, reviewStateOf } from '../jobs/review-state';
import { listReviewJobs } from '../repositories/agent-jobs.repository';
import { listLatestReviews } from '../repositories/reviews.repository';
import type { MadisonProblemsQuery } from '../schemas';
import type { ProblemsPage } from '../types';
import { toFeedFilter, toProblem } from './map-rows';

/** Severity, check and importance narrow the list and `matching`: `live` keeps describing everything behind the dates, campaign and ad group. */
export async function listProblems({
  limit,
  skip,
  severity,
  checkKey,
  important,
  showCleared,
  openOnly,
  now = new Date(),
  ...window
}: MadisonProblemsQuery & { workspaceId: string; now?: Date }): Promise<ProblemsPage> {
  const db = getDb();
  const overview = toFeedFilter({ ...window, now });
  const filter = { ...overview, severity, checkKey, important, showCleared, openOnly };
  const [rows, total, live, matching] = await Promise.all([
    listFindings(db, { ...filter, limit, offset: skip }),
    countFindings(db, filter),
    countLiveFindings(db, overview),
    countLiveFindings(db, filter),
  ]);
  const findingIds = rows.map((row) => row.id);
  const [reviews, jobs] = await Promise.all([
    listLatestReviews(db, { workspaceId: overview.workspaceId, findingIds }),
    listReviewJobs(db, { workspaceId: overview.workspaceId, customerId: overview.customerId, since: reviewRunningSince(now) }),
  ]);
  return {
    items: rows.map((row) => {
      const review = reviews.get(row.id) ?? null;
      const reviewRequest = reviewStateOf({ subject: { findingIds: [row.id], updatedAt: review?.createdAt ?? new Date(0) }, jobs, now });
      return { ...toProblem({ row, review, now }), reviewRequest };
    }),
    total,
    live,
    matching,
  };
}
