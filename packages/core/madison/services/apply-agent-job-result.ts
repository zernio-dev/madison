import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { madisonAccount } from '../config';
import {
  agentJobKindSchema,
  agentJobSchema,
  jobResultSchema,
  type AgentJob,
  type DailyReviewResult,
  type HourlyTriageResult,
  type JobFeedItem,
  type JobResult,
  type KeywordAuditResult,
  type WeeklyReviewResult,
} from '../jobs/contract';
import { claimJob, finishJob } from '../repositories/agent-jobs.repository';
import { storedJobError } from '../stored-errors';
import { upsertMadisonNote } from '../repositories/campaign-notes.repository';
import { findFindingsByIds, listLiveProblemSeverities } from '../repositories/findings.repository';
import { confirmReview, insertReviews, listLatestReviews } from '../repositories/reviews.repository';
import { findLatestFeedItem, listExistingDedupeKeys, upsertFeedItems } from '../repositories/feed-items.repository';
import { applyAuditReview } from '../repositories/keyword-audits.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { accountClock } from '../schedule';
import type { MadisonReportWriteup, MadisonWatchlistEntry } from '../../db/schema/madison-feed-items';
import type { AgentJobKind, AgentJobRow, FeedItemInsert, MadisonDb } from '../types';
import { getAgentJob } from './agent-client';
import { findAccountJob } from './job-account';

/** When the job finished; `now` when the job gives no time or one that is not a date (it would fail the write every time). */
function finishedAt(agentJob: AgentJob, now: Date): Date {
  const at = agentJob.finishedAt ? new Date(agentJob.finishedAt) : null;
  return at && !Number.isNaN(at.getTime()) ? at : now;
}

/** Today in the time zone of the account the job belongs to. */
const jobDate = ({ job, now }: { job: AgentJobRow; now: Date }) =>
  accountClock({ now, timeZone: madisonAccount(job.customerId).timeZone }).date;

type SkipReason = 'unknown-kind' | 'not-finished' | 'unknown-job' | 'invalid-job' | 'already-applied' | 'job-failed' | 'invalid-result';

export type AgentJobOutcome =
  | { applied: true; kind: AgentJobKind; stored: number; confirmed: number; items: number; notes: number }
  | { applied: false; reason: SkipReason };
const ALREADY_APPLIED: AgentJobOutcome = { applied: false, reason: 'already-applied' };

interface Applied {
  stored: number;
  confirmed: number;
  skipped: number;
  items: number;
  notes: number;
}

/**
 * Reviews of the customer's live problems only, so a finding id Madison made up is dropped. A verdict that repeats the finding's
 * latest one (same verdict, same importance, same severity) confirms that row instead of adding another, unless staff asked for the review.
 */
async function storeReviews(
  db: MadisonDb,
  { job, reviews, now }: { job: AgentJobRow; reviews: HourlyTriageResult['findings']; now: Date },
): Promise<Pick<Applied, 'stored' | 'confirmed' | 'skipped'>> {
  const { workspaceId, customerId } = job;
  const findingIds = reviews.map((review) => review.findingId);
  const [severities, latest] = await Promise.all([
    listLiveProblemSeverities(db, { workspaceId, customerId, ids: findingIds }),
    listLatestReviews(db, { workspaceId, findingIds }),
  ]);
  let confirmed = 0;
  let skipped = 0;
  const rows = [];
  for (const review of reviews) {
    const findingSeverity = severities.get(review.findingId);
    if (!findingSeverity) {
      skipped += 1;
      continue;
    }
    const previous = latest.get(review.findingId);
    if (
      job.reason !== 'requested' &&
      previous &&
      previous.verdict === review.verdict &&
      previous.important === review.important &&
      previous.findingSeverity === findingSeverity
    ) {
      await confirmReview(db, { workspaceId, reviewId: previous.id, now });
      confirmed += 1;
      continue;
    }
    rows.push({ ...review, findingSeverity, workspaceId, customerId, sweepStartedAt: job.requestedAt, jobId: job.id });
  }
  return { stored: await insertReviews(db, rows), confirmed, skipped };
}

/**
 * An alert is keyed by the signal it is about, so it stays the same alert when that signal closes and opens again. An alert stored
 * under the id of its first finding (the key before signals had one) keeps that key, so it is rewritten and not duplicated.
 */
async function alertDedupeKeys(
  db: MadisonDb,
  { items, workspaceId, customerId }: { items: JobFeedItem[]; workspaceId: string; customerId: string },
): Promise<Map<JobFeedItem, string>> {
  const alerts = items.filter((item) => item.kind === 'alert' && item.findingIds.length > 0);
  const findings = (await findFindingsByIds(db, { workspaceId, ids: [...new Set(alerts.flatMap((item) => item.findingIds))] })).filter(
    (finding) => finding.customerId === customerId,
  );
  const keyOf = new Map(findings.map((finding) => [finding.id, finding.key]));
  const legacy = await listExistingDedupeKeys(db, {
    workspaceId,
    customerId,
    dedupeKeys: alerts.flatMap((item) => item.findingIds.map((id) => `alert:${id}`)),
  });
  return new Map(
    alerts.map((item) => {
      const current = `alert:${item.findingIds.flatMap((id) => keyOf.get(id) ?? []).sort()[0] ?? item.findingIds[0]}`;
      return [item, item.findingIds.map((id) => `alert:${id}`).find((key) => legacy.has(key)) ?? current];
    }),
  );
}

/** Two alerts that name the same signal are one row: the one with the most findings wins. */
function collapseByDedupeKey(rows: FeedItemInsert[]): FeedItemInsert[] {
  const byKey = new Map<string, FeedItemInsert>();
  for (const row of rows) {
    const kept = byKey.get(row.dedupeKey);
    if (!kept || row.findingIds.length > kept.findingIds.length) byKey.set(row.dedupeKey, row);
  }
  return [...byKey.values()];
}

const dedupeKeyOf = ({
  item,
  alertKeys,
  job,
  period,
}: {
  item: JobFeedItem;
  alertKeys: Map<JobFeedItem, string>;
  job: AgentJobRow;
  period: string;
}) => alertKeys.get(item) ?? `${item.kind}:${item.kind === 'alert' ? job.id : period}`;

/** A brief is keyed by its date and the weekly review by its week, so Madison writing again about the same period rewrites the item and keeps staff's answer. */
function toFeedItemRow({
  item,
  job,
  dedupeKey,
  period,
  now,
  writeup,
}: {
  item: JobFeedItem;
  job: AgentJobRow;
  dedupeKey: string;
  period: string;
  now: Date;
  writeup?: MadisonReportWriteup;
}): FeedItemInsert {
  return {
    workspaceId: job.workspaceId,
    customerId: job.customerId,
    kind: item.kind,
    dedupeKey,
    campaignId: item.campaignId,
    title: item.title,
    body: item.body,
    actions: item.actions,
    importance: item.importance,
    findingIds: item.findingIds,
    period,
    sourceJobId: job.id,
    publishedAt: now,
    ...(writeup ? { writeup } : {}),
  };
}

/** A campaign stays on the watchlist from the first brief that named it for that concern. */
function datedWatchlist({
  watchlist,
  previous,
  date,
}: {
  watchlist: MadisonReportWriteup['watchlist'] | DailyReviewResult['report']['watchlist'];
  previous: MadisonWatchlistEntry[];
  date: string;
}): MadisonWatchlistEntry[] {
  return watchlist.map((watch) => ({
    ...watch,
    since: previous.find((entry) => entry.campaignId === watch.campaignId && entry.concern === watch.concern)?.since ?? date,
  }));
}

async function applyDailyReview(
  db: MadisonDb,
  { job, result, now }: { job: AgentJobRow; result: DailyReviewResult; now: Date },
): Promise<Applied> {
  const date = job.params.date ?? jobDate({ job, now });
  const reviews = await storeReviews(db, { job, reviews: result.findings, now });
  const lastBrief = await findLatestFeedItem(db, { workspaceId: job.workspaceId, customerId: job.customerId, kind: 'brief' });
  const writeup = {
    ...result.report,
    watchlist: datedWatchlist({ watchlist: result.report.watchlist, previous: lastBrief?.writeup?.watchlist ?? [], date }),
  };
  const alertKeys = await alertDedupeKeys(db, { items: result.feedItems, workspaceId: job.workspaceId, customerId: job.customerId });
  const rows = result.feedItems.map((item) =>
    toFeedItemRow({
      item,
      job,
      dedupeKey: dedupeKeyOf({ item, alertKeys, job, period: date }),
      period: date,
      now,
      writeup: item.kind === 'brief' ? writeup : undefined,
    }),
  );
  const items = await upsertFeedItems(db, collapseByDedupeKey(rows));
  const notes = await storeNotes(db, { job, notes: result.notes, now });
  return { ...reviews, items, notes };
}

async function applyWeeklyReview(
  db: MadisonDb,
  { job, result, now }: { job: AgentJobRow; result: WeeklyReviewResult; now: Date },
): Promise<Applied> {
  const weekEnding = job.params.weekEnding ?? jobDate({ job, now });
  const items = await upsertFeedItems(db, [
    toFeedItemRow({
      item: result.feedItem,
      job,
      dedupeKey: `${result.feedItem.kind}:${weekEnding}`,
      period: weekEnding,
      now,
      writeup: { ...result.report, watchlist: datedWatchlist({ watchlist: result.report.watchlist, previous: [], date: weekEnding }) },
    }),
  ]);
  const notes = await storeNotes(db, { job, notes: result.notes, now });
  return { stored: 0, confirmed: 0, skipped: 0, items, notes };
}

/** Her verdicts land on the audit's items and the audit itself; an audit the job no longer names (replaced by a re-run) stores nothing. */
async function applyKeywordAudit(
  db: MadisonDb,
  { job, result, now }: { job: AgentJobRow; result: KeywordAuditResult; now: Date },
): Promise<Applied> {
  const auditId = job.params.auditId;
  const reviewed = auditId
    ? await applyAuditReview(db, {
        workspaceId: job.workspaceId,
        auditId,
        customerId: job.customerId,
        reviews: result.items,
        campaignReviews: [],
        summary: result.summary,
        lostAmount: result.lostAmount,
        now,
      })
    : null;
  if (!reviewed)
    logger.warn('[madison/jobs] keyword-audit result names an audit the app no longer has', { jobId: job.id, auditId: auditId ?? null });
  const notes = await storeNotes(db, { job, notes: result.notes, now });
  return { stored: reviewed?.updated ?? 0, confirmed: 0, skipped: reviewed?.skipped ?? result.items.length, items: 0, notes };
}

async function storeNotes(
  db: MadisonDb,
  { job, notes, now }: { job: AgentJobRow; notes: HourlyTriageResult['notes']; now: Date },
): Promise<number> {
  if (notes.length === 0) return 0;
  const snapshot = await findLatestSnapshot(db, { workspaceId: job.workspaceId, customerId: job.customerId });
  const campaignNames = new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name]));
  for (const note of notes) {
    await upsertMadisonNote(db, {
      workspaceId: job.workspaceId,
      customerId: job.customerId,
      campaignId: note.campaignId,
      campaignName: campaignNames.get(note.campaignId) ?? null,
      note: note.note,
      now,
    });
  }
  return notes.length;
}

async function applyHourlyTriage(
  db: MadisonDb,
  { job, result, now }: { job: AgentJobRow; result: HourlyTriageResult; now: Date },
): Promise<Applied> {
  const period = jobDate({ job, now });
  const reviews = await storeReviews(db, { job, reviews: result.findings, now });
  const alertKeys = await alertDedupeKeys(db, { items: result.feedItems, workspaceId: job.workspaceId, customerId: job.customerId });
  const rows = result.feedItems.map((item) =>
    toFeedItemRow({ item, job, dedupeKey: dedupeKeyOf({ item, alertKeys, job, period }), period, now }),
  );
  const items = await upsertFeedItems(db, collapseByDedupeKey(rows));
  const notes = await storeNotes(db, { job, notes: result.notes, now });
  return { ...reviews, items, notes };
}

const ERROR_MAX_LENGTH = 600;

async function close(
  db: MadisonDb,
  {
    job,
    agentJob,
    status,
    outcome,
    error,
    now,
  }: {
    job: AgentJobRow;
    agentJob: AgentJob;
    status: 'succeeded' | 'failed' | 'invalid-result';
    outcome: Applied | null;
    error?: string;
    now: Date;
  },
): Promise<void> {
  await finishJob(db, {
    workspaceId: job.workspaceId,
    jobId: job.id,
    status,
    costUsd: agentJob.costUsd,
    finishedAt: finishedAt(agentJob, now),
    outcome: outcome
      ? { stored: outcome.stored + outcome.confirmed, items: outcome.items + outcome.notes, skipped: outcome.skipped }
      : error
        ? { stored: 0, items: 0, skipped: 0, error: error.slice(0, ERROR_MAX_LENGTH) }
        : null,
  });
}

/**
 * The callback names a job and nothing else; everything stored is read back from madison-agentd, which the app authenticates, and
 * only for a job the app asked for, and onto the account that job belongs to. A failed job, or a result that does not match its kind, closes the row and stores nothing.
 */
export async function applyAgentJobResult({ jobId, now = new Date() }: { jobId: string; now?: Date }): Promise<AgentJobOutcome> {
  return applyAgentJobOutcome({ jobId, agentJob: await getAgentJob({ jobId }), now });
}

/**
 * `applyAgentJobResult` for a finished job that the caller already holds: the cloud's job Workflow, whose sandbox answered
 * the job, with no madison-agentd to read it back from. The same checks, claim and writes, and the job is checked as one
 * read from madison-agentd is (`invalid-job` when it does not parse or names another job). `workspaceId` looks for the job
 * in that workspace only. The cloud runs this in that workspace's context (`withMadisonWorkspace`), so its database is the
 * workspace's own transaction under row-level security: the transaction below is a savepoint in it, and it commits when
 * that context ends. So make this the last database work of its own context.
 */
export async function applyAgentJobOutcome({
  jobId,
  agentJob: given,
  workspaceId,
  now = new Date(),
}: {
  jobId: string;
  agentJob: AgentJob;
  workspaceId?: string;
  now?: Date;
}): Promise<AgentJobOutcome> {
  const checked = agentJobSchema.safeParse(given);
  if (!checked.success || checked.data.id !== jobId) return { applied: false, reason: 'invalid-job' };
  const agentJob = checked.data;
  const kind = agentJobKindSchema.safeParse(agentJob.kind);
  if (!kind.success) return { applied: false, reason: 'unknown-kind' };
  if (agentJob.status !== 'succeeded' && agentJob.status !== 'failed') return { applied: false, reason: 'not-finished' };
  const db = getDb();
  const found = await findAccountJob(db, { jobId, ...(workspaceId ? { workspaceId } : {}) });
  if (!found) return { applied: false, reason: 'unknown-job' };
  const { job } = found;
  // The result is written onto the row's account as the row's kind: a job of another kind is not this job's answer.
  if (job.kind !== kind.data) return { applied: false, reason: 'invalid-job' };
  const invalid = agentJob.status === 'failed' && agentJob.error?.code === 'invalid_result';
  const parsed = agentJob.status === 'succeeded' ? jobResultSchema.safeParse({ kind: kind.data, result: agentJob.result }) : null;
  const status = agentJob.status === 'failed' ? (invalid ? 'invalid-result' : 'failed') : parsed?.success ? 'succeeded' : 'invalid-result';
  // madison-agentd retries a callback it got no answer to in 30 s, so the claim decides whether the result is applied: it closes
  // the job only while it is open (requested, or not accepted: the agent may have taken a request whose answer never arrived).
  // The claim, the result and the close commit together. A retry for a closed job, or one that comes while this one still writes
  // (it waits on the job's row, at most the role's 10 s lock_timeout, then fails and is retried), gets "already-applied".
  // A write that throws, or that the function's time limit cuts off (the role ends a session idle in a transaction after 60 s),
  // rolls back with its claim, and leaves the job open to the agent's next retry.
  // Warnings are logged once the transaction commits, so a rolled-back try does not log them again.
  const warnings: Array<[message: string, context: Record<string, unknown>]> = [];
  const told = (error: string): string =>
    storedJobError({ where: `job ${jobId} (${kind.data})`, error, log: (line) => warnings.push([line, {}]) });
  const outcome = await db.transaction<AgentJobOutcome>(async (queries) => {
    // Drizzle's transaction also opens nested ones (as savepoints), which some repositories the result goes through do.
    const tx = queries as MadisonDb;
    if (!(await claimJob(tx, { workspaceId: job.workspaceId, jobId, status }))) return ALREADY_APPLIED;
    if (agentJob.status === 'failed') {
      warnings.push([`[madison/jobs] ${kind.data} job ${invalid ? 'answered with an invalid result' : 'failed'}`, { jobId }]);
      await close(tx, {
        job,
        agentJob,
        status,
        outcome: null,
        error: told(`${agentJob.error?.code ?? 'error'}: ${agentJob.error?.message ?? 'madison-agentd gave no message'}`),
        now,
      });
      return { applied: false, reason: invalid ? 'invalid-result' : 'job-failed' };
    }
    if (!parsed?.success) {
      const issues = parsed?.error.issues ?? [];
      warnings.push([`[madison/jobs] ${kind.data} result does not match the schema`, { jobId, issues: issues.slice(0, 5) }]);
      await close(tx, {
        job,
        agentJob,
        status,
        outcome: null,
        error: told(
          `The result does not fit: ${issues
            .slice(0, 3)
            .map((issue) => `${issue.path.join('.') || 'result'} ${issue.message}`)
            .join('; ')}`,
        ),
        now,
      });
      return { applied: false, reason: 'invalid-result' };
    }
    const applied = await apply(tx, { job, parsed: parsed.data, now });
    await close(tx, { job, agentJob, status: 'succeeded', outcome: applied, now });
    return {
      applied: true,
      kind: kind.data,
      stored: applied.stored,
      confirmed: applied.confirmed,
      items: applied.items,
      notes: applied.notes,
    };
  });
  for (const [message, context] of warnings) logger.warn(message, context);
  return outcome;
}

function apply(db: MadisonDb, { job, parsed, now }: { job: AgentJobRow; parsed: JobResult; now: Date }): Promise<Applied> {
  switch (parsed.kind) {
    case 'hourly-triage':
      return applyHourlyTriage(db, { job, result: parsed.result, now });
    case 'daily-review':
      return applyDailyReview(db, { job, result: parsed.result, now });
    case 'weekly-review':
      return applyWeeklyReview(db, { job, result: parsed.result, now });
    case 'keyword-audit':
      return applyKeywordAudit(db, { job, result: parsed.result, now });
  }
}
