import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { madisonConfig } from '../config';
import { askAgentJob } from '../jobs/ask-job';
import { askedJobRunsFor } from '../jobs/review-state';
import { findAudit, listAuditJobs } from '../repositories/keyword-audits.repository';

/** A keyword-audit job madison-agentd never answered stops counting as running after this long. */
const AUDIT_STALE_MS = 60 * 60 * 1000;

/**
 * Asks Madison to review a keyword audit, for an audit she was never asked about, refused, or has already reviewed (a fresh
 * review replaces her verdicts). 404 for an audit that is not the customer's, 409 while a review of it is still running, and 502
 * when madison-agentd does not take the job (the row stays, as not accepted).
 */
export async function requestKeywordAudit({
  workspaceId,
  auditId,
  now = new Date(),
}: {
  workspaceId: string;
  auditId: string;
  now?: Date;
}): Promise<{ jobId: string }> {
  const db = getDb();
  const customerId = madisonConfig().customerId;
  const audit = await findAudit(db, { workspaceId, customerId, auditId });
  if (!audit) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such keyword audit', param: 'id' });
  return askAgentJob({
    db,
    workspaceId,
    customerId,
    now,
    request: { kind: 'keyword-audit', params: { auditId }, sweepId: audit.sweepId, candidates: [] },
    check: async (tx) => {
      const latest = (await listAuditJobs(tx, { workspaceId, customerId, auditIds: [auditId] })).get(auditId);
      if (latest?.status === 'requested' && now.getTime() - latest.requestedAt.getTime() < askedJobRunsFor(AUDIT_STALE_MS))
        throw new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'A review of this audit is already running' });
    },
  });
}
