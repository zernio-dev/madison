import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lt, ne, or, sum } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import {
  madisonAgentJobs,
  type MadisonAgentJobKind,
  type MadisonAgentJobStatus,
  type MadisonJobOutcome,
} from '../../db/schema/madison-agent-jobs';
import type { AgentJobInsert, AgentJobRow, MadisonDb, MadisonQueries } from '../types';

const t = madisonAgentJobs;

/** The row goes in before the POST to madison-agentd, so a job that never answers is still on record. A second try with the same id writes nothing. */
export async function insertJob(db: MadisonQueries, row: AgentJobInsert): Promise<void> {
  await db
    .insert(t)
    .values({ ...row, status: 'requested' })
    .onConflictDoNothing({ target: t.id });
}

/** Only a job still requested: when agentd took a request whose answer never came, its callback may already have closed the job. */
export async function markJobNotAccepted(
  db: MadisonDb,
  { workspaceId, jobId, now, error }: { workspaceId: string; jobId: string; now: Date; error: string },
): Promise<void> {
  await db
    .update(t)
    .set({ status: 'not-accepted', finishedAt: now, outcome: { stored: 0, items: 0, skipped: 0, error } })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, jobId), eq(t.status, 'requested')));
}

/** A job still waiting for its result: requested, or not accepted although agentd may have taken it. */
const OPEN_STATUSES: MadisonAgentJobStatus[] = ['requested', 'not-accepted'];
type ClosedStatus = Extract<MadisonAgentJobStatus, 'succeeded' | 'failed' | 'invalid-result'>;

/**
 * Closes an open job as `status` in one conditional update, and says whether it did: false when the job is already closed.
 * Run it in the transaction that stores the result: the row stays locked until it commits, so a second callback for the
 * same job waits, then finds it closed; and a write that fails or never ends rolls the claim back with it.
 */
export async function claimJob(
  db: MadisonQueries,
  { workspaceId, jobId, status }: { workspaceId: string; jobId: string; status: ClosedStatus },
): Promise<boolean> {
  const rows = await db
    .update(t)
    .set({ status })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, jobId), inArray(t.status, OPEN_STATUSES)))
    .returning({ id: t.id });
  return rows.length > 0;
}

/** Records how the job ended; null when the app has no such job. */
export async function finishJob(
  db: MadisonQueries,
  {
    workspaceId,
    jobId,
    status,
    costUsd,
    finishedAt,
    outcome,
  }: {
    workspaceId: string;
    jobId: string;
    status: ClosedStatus;
    costUsd: number | null;
    finishedAt: Date;
    outcome: MadisonJobOutcome | null;
  },
): Promise<AgentJobRow | null> {
  const [row] = await db
    .update(t)
    .set({ status, costUsd, finishedAt, outcome })
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, jobId)))
    .returning();
  return row ?? null;
}

export async function findJob(
  db: MadisonDb,
  { workspaceId, jobId, customerId }: { workspaceId: string; jobId: string; customerId: CustomerScope },
): Promise<AgentJobRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.id, jobId), inCustomers(t.customerId, customerId)))
    .limit(1);
  return row ?? null;
}

export async function listRecentJobs(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    since,
    limit,
    offset = 0,
    kind,
  }: { workspaceId: string; customerId: CustomerScope; since: Date; limit: number; offset?: number; kind?: MadisonAgentJobKind },
): Promise<AgentJobRow[]> {
  return db
    .select()
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        inCustomers(t.customerId, customerId),
        gte(t.requestedAt, since),
        ...(kind ? [eq(t.kind, kind)] : []),
      ),
    )
    .orderBy(desc(t.requestedAt), desc(t.id))
    .limit(limit)
    .offset(offset);
}

/** Whether a sweep ever got an hourly review of this account: one that a person asked for does not count, nor one that never started. */
export async function hadHourlyReview(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<boolean> {
  const rows = await db
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.customerId, customerId),
        eq(t.kind, 'hourly-triage'),
        ne(t.reason, 'requested'),
        ne(t.status, 'not-accepted'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function countRecentJobs(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), gte(t.requestedAt, since)));
  return row?.total ?? 0;
}

/** The jobs the given sweeps asked for, to join what Madison wrote to the report of the same run. */
export async function listJobsBySweeps(
  db: MadisonDb,
  { workspaceId, customerId, sweepIds }: { workspaceId: string; customerId: CustomerScope; sweepIds: string[] },
): Promise<AgentJobRow[]> {
  if (sweepIds.length === 0) return [];
  return db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), inArray(t.sweepId, sweepIds)))
    .orderBy(desc(t.requestedAt));
}

/** The newest job of `kind` a sweep asked for (a review staff asked for on an alert is not one); null before the first. */
export async function findLatestSweepJob(
  db: MadisonDb,
  { workspaceId, customerId, kind }: { workspaceId: string; customerId: CustomerScope; kind: MadisonAgentJobKind },
): Promise<AgentJobRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), eq(t.kind, kind), isNotNull(t.sweepId)))
    .orderBy(desc(t.requestedAt), desc(t.id))
    .limit(1);
  return row ?? null;
}

/** The reviews staff asked for on an alert since `since`, newest first. */
export async function listReviewJobs(
  db: MadisonQueries,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<AgentJobRow[]> {
  return db
    .select()
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        inCustomers(t.customerId, customerId),
        eq(t.kind, 'hourly-triage'),
        eq(t.reason, 'requested'),
        gte(t.requestedAt, since),
      ),
    )
    .orderBy(desc(t.requestedAt), desc(t.id));
}

/** What the cloud's scheduler reads of a job that a person asked for: enough to start it. */
export type AskedJob = Pick<AgentJobRow, 'id' | 'customerId' | 'kind' | 'params' | 'requestedAt'>;

/** At most `limit` of the jobs that a person asked for since `since` (and before `before`) with no result yet, oldest first, from the one after `after`. */
export async function listAskedJobs(
  db: MadisonDb,
  { workspaceId, since, before, after, limit }: { workspaceId: string; since: Date; before?: Date; after?: AskedJob; limit: number },
): Promise<AskedJob[]> {
  return db
    .select({ id: t.id, customerId: t.customerId, kind: t.kind, params: t.params, requestedAt: t.requestedAt })
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.reason, 'requested'),
        eq(t.status, 'requested'),
        gte(t.requestedAt, since),
        before ? lt(t.requestedAt, before) : undefined,
        after ? or(gt(t.requestedAt, after.requestedAt), and(eq(t.requestedAt, after.requestedAt), gt(t.id, after.id))) : undefined,
      ),
    )
    .orderBy(asc(t.requestedAt), asc(t.id))
    .limit(limit);
}

const FAILED_STATUSES: MadisonAgentJobStatus[] = ['not-accepted', 'failed', 'invalid-result'];

/** The newest job that did not deliver since `since`: refused by agentd, failed there, or answered with a result the app could not store. */
export async function findLastFailedJob(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<AgentJobRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        inCustomers(t.customerId, customerId),
        gte(t.requestedAt, since),
        inArray(t.status, FAILED_STATUSES),
      ),
    )
    .orderBy(desc(t.requestedAt), desc(t.id))
    .limit(1);
  return row ?? null;
}

/** Jobs and dollars per kind since `since`; a job with no cost yet counts as a job and zero dollars. */
export async function listJobCosts(
  db: MadisonDb,
  { workspaceId, customerId, since }: { workspaceId: string; customerId: CustomerScope; since: Date },
): Promise<Array<{ kind: MadisonAgentJobKind; jobs: number; costUsd: number }>> {
  const rows = await db
    .select({ kind: t.kind, jobs: count(), costUsd: sum(t.costUsd) })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), gte(t.requestedAt, since)))
    .groupBy(t.kind)
    .orderBy(t.kind);
  return rows.map((row) => ({ kind: row.kind, jobs: row.jobs, costUsd: Number(row.costUsd ?? 0) }));
}

export async function pruneJobs(
  db: MadisonDb,
  { workspaceId, customerId, olderThan }: { workspaceId: string; customerId: CustomerScope; olderThan: Date },
): Promise<number> {
  const deleted = await db
    .delete(t)
    .where(and(eq(t.workspaceId, workspaceId), inCustomers(t.customerId, customerId), lt(t.requestedAt, olderThan)))
    .returning({ id: t.id });
  return deleted.length;
}
