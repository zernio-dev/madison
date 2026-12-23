import { getDb } from '@madison/core/db';
import {
  countRecentJobs,
  findLastFailedJob,
  findLatestSweepJob,
  listJobCosts,
  listRecentJobs,
} from '../repositories/agent-jobs.repository';
import type { MadisonListQuery } from '../schemas';
import type { AgentJobRow, JobsPage, JobsStatus, JobSummary, MadisonDb, SweepKind, SweepReviewJob } from '../types';
import { jobErrorText } from '../stored-errors';
import { accountTag, toFeedFilter } from './map-rows';

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back the spend sums and the last failure reach; the Runs list takes its own window. */
const JOBS_DAYS = 30;

function toJobSummary(row: AgentJobRow): JobSummary {
  return {
    id: row.id,
    platform: accountTag(row.customerId).platform,
    kind: row.kind,
    reason: row.reason,
    candidates: row.candidates.filter(({ leftOut }) => !leftOut).length,
    status: row.status,
    costUsd: row.costUsd,
    requestedAt: row.requestedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    sweepId: row.sweepId,
    error: row.outcome?.error ? jobErrorText(row.outcome.error) : null,
  };
}

/** A page of the jobs in the window (today, the last `days` days of `timeZone`, see `toFeedFilter`, or all kept), newest first. */
export async function listJobs({
  workspaceId,
  days,
  platform,
  timeZone,
  limit,
  skip,
  now = new Date(),
}: {
  workspaceId: string;
  days: MadisonListQuery['days'];
  platform?: MadisonListQuery['platform'];
  timeZone?: MadisonListQuery['timeZone'];
  limit: number;
  skip: number;
  now?: Date;
}): Promise<JobsPage> {
  const db = getDb();
  const filter = toFeedFilter({ workspaceId, days, platform, timeZone, now });
  const { customerId } = filter;
  const since = filter.since ?? new Date(0);
  const [rows, total] = await Promise.all([
    listRecentJobs(db, { workspaceId, customerId, since, limit, offset: skip }),
    countRecentJobs(db, { workspaceId, customerId, since }),
  ]);
  return { items: rows.map(toJobSummary), total };
}

async function spent(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: string; since: Date },
): Promise<{ count: number; costUsd: number }> {
  const perKind = await listJobCosts(db, { workspaceId, customerId, since });
  return perKind.reduce((sum, kind) => ({ count: sum.count + kind.jobs, costUsd: Math.round((sum.costUsd + kind.costUsd) * 100) / 100 }), {
    count: 0,
    costUsd: 0,
  });
}

export async function readJobsStatus(
  db: MadisonDb,
  { workspaceId, customerId, now }: { workspaceId: string; customerId: string; now: Date },
): Promise<JobsStatus> {
  const monthAgo = new Date(now.getTime() - JOBS_DAYS * DAY_MS);
  const [last24h, last30d, failed] = await Promise.all([
    spent(db, { workspaceId, customerId, since: new Date(now.getTime() - DAY_MS) }),
    spent(db, { workspaceId, customerId, since: monthAgo }),
    findLastFailedJob(db, { workspaceId, customerId, since: monthAgo }),
  ]);
  return {
    last24h,
    last30d,
    lastFailed: failed ? { id: failed.id, kind: failed.kind, status: failed.status, requestedAt: failed.requestedAt.toISOString() } : null,
  };
}

/** The job each sweep kind hands Madison when it has something for her. */
const REVIEW_KIND = { hourly: 'hourly-triage', daily: 'daily-review', weekly: 'weekly-review' } as const;

/** How Madison's review of each sweep kind ended last time, or that it is still running; null before her first. */
export async function readLastSweepReviews(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<Record<SweepKind, SweepReviewJob | null>> {
  const kinds = Object.keys(REVIEW_KIND) as SweepKind[];
  const rows = await Promise.all(kinds.map((kind) => findLatestSweepJob(db, { workspaceId, customerId, kind: REVIEW_KIND[kind] })));
  return Object.fromEntries(
    kinds.map((kind, index) => {
      const row = rows[index];
      return [
        kind,
        row
          ? {
              kind: row.kind,
              status: row.status,
              error: row.outcome?.error ? jobErrorText(row.outcome.error) : null,
              finishedAt: row.finishedAt?.toISOString() ?? null,
            }
          : null,
      ];
    }),
  ) as Record<SweepKind, SweepReviewJob | null>;
}
