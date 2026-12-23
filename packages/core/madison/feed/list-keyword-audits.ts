import { getDb } from '@madison/core/db';
import { madisonConfig } from '../config';
import { countMistakes, listAuditJobs, listAudits } from '../repositories/keyword-audits.repository';
import type { MadisonKeywordAuditsQuery } from '../schemas';
import type { AgentJobRow, KeywordAuditRow, KeywordAuditsPage, KeywordAuditState, KeywordAuditSummary } from '../types';
import { jobErrorText } from '../stored-errors';

/** Reviewed stays reviewed once the job row is gone; otherwise the job says whether Madison is still on it, failed, or was never asked. */
export function auditStateOf({
  audit,
  job,
}: {
  audit: Pick<KeywordAuditRow, 'reviewedAt'>;
  job: Pick<AgentJobRow, 'status'> | null;
}): KeywordAuditState {
  if (audit.reviewedAt) return 'reviewed';
  if (!job || job.status === 'not-accepted') return 'not-asked';
  if (job.status === 'requested') return 'waiting';
  return 'failed';
}

function toAuditSummary({
  audit,
  job,
  mistakes,
}: {
  audit: KeywordAuditRow;
  job: AgentJobRow | null;
  mistakes: number;
}): KeywordAuditSummary {
  return {
    id: audit.id,
    weekEnding: audit.weekEnding,
    fromDate: audit.fromDate,
    toDate: audit.toDate,
    sweepId: audit.sweepId,
    totals: audit.totals,
    campaigns: audit.campaigns,
    campaignReviews: audit.campaignReviews ?? [],
    summary: audit.summary,
    lostAmount: audit.lostAmount,
    reviewedAt: audit.reviewedAt?.toISOString() ?? null,
    state: auditStateOf({ audit, job }),
    job: job
      ? {
          id: job.id,
          status: job.status,
          requestedAt: job.requestedAt.toISOString(),
          error: job.outcome?.error ? jobErrorText(job.outcome.error) : null,
        }
      : null,
    mistakes,
    createdAt: audit.createdAt.toISOString(),
  };
}

/** The latest audits, newest week first, each with where Madison's review stands. */
export async function listKeywordAudits({
  workspaceId,
  limit,
}: MadisonKeywordAuditsQuery & { workspaceId: string }): Promise<KeywordAuditsPage> {
  const db = getDb();
  const customerId = madisonConfig().customerId;
  const audits = await listAudits(db, { workspaceId, customerId, limit });
  const auditIds = audits.map((audit) => audit.id);
  const [jobs, mistakes] = await Promise.all([
    listAuditJobs(db, { workspaceId, customerId, auditIds }),
    countMistakes(db, { workspaceId, auditIds }),
  ]);
  return {
    items: audits.map((audit) => toAuditSummary({ audit, job: jobs.get(audit.id) ?? null, mistakes: mistakes.get(audit.id) ?? 0 })),
  };
}
