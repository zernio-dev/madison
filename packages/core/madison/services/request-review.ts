import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { isReviewRunning, joinFindingIds, reviewRunningSince } from '../jobs/review-state';
import { askAgentJob } from '../jobs/ask-job';
import { listReviewJobs } from '../repositories/agent-jobs.repository';
import { findFeedItem } from '../repositories/feed-items.repository';
import { findFindingsByIds } from '../repositories/findings.repository';
import type { JobCandidate, MadisonDb } from '../types';
import { madisonWorkspace, workspaceCustomerIds } from '../workspaces';

const conflict = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

type LiveFinding = Awaited<ReturnType<typeof findFindingsByIds>>[number];

async function liveFindingsOf({
  db,
  workspaceId,
  findingIds,
  customerId,
}: {
  db: MadisonDb;
  workspaceId: string;
  findingIds: string[];
  customerId: string;
}): Promise<LiveFinding[]> {
  return (await findFindingsByIds(db, { workspaceId, ids: findingIds })).filter(
    (finding) => finding.customerId === customerId && finding.state !== 'resolved',
  );
}

async function startReview({
  db,
  workspaceId,
  customerId,
  findings,
  now,
  subject,
}: {
  db: MadisonDb;
  workspaceId: string;
  customerId: string;
  findings: LiveFinding[];
  now: Date;
  subject: string;
}): Promise<{ jobId: string }> {
  const findingIds = findings.map((finding) => finding.id);
  const candidates: JobCandidate[] = findings.map((finding) => ({
    findingId: finding.id,
    severity: finding.severity,
    evidence: finding.evidence,
    why: 'requested',
  }));
  return askAgentJob({
    db,
    workspaceId,
    customerId,
    now,
    request: { kind: 'hourly-triage', params: { findingIds: joinFindingIds(findingIds) }, sweepId: null, candidates },
    check: async (tx) => {
      const running = await listReviewJobs(tx, { workspaceId, customerId, since: reviewRunningSince(now) });
      if (running.some((job) => isReviewRunning({ job, findingIds, now })))
        throw conflict(`A review of this ${subject} is already running`);
    },
  });
}

/** The alert among the workspace's feed items, Google's first. */
async function findAlert(db: MadisonDb, { workspaceId, itemId }: { workspaceId: string; itemId: string }) {
  for (const { customerId } of madisonWorkspace(workspaceId).accounts) {
    const item = await findFeedItem(db, { workspaceId, itemId, customerId });
    if (item) return { item, customerId };
  }
  return null;
}

/**
 * Asks Madison to look again at the findings an alert names, whatever their severity, age or the gate's verdict. The review
 * comes back through the same path as an hourly one and rewrites the alert. 404 for an item that is not the customer's alert,
 * 409 while a review of those findings is still running, and 502 when madison-agentd does not take the job (the row stays, as not accepted).
 * The job is the alert's account's, and carries only that account's findings: one job per account, never one mixing them.
 */
export async function requestReview({
  workspaceId,
  itemId,
  now = new Date(),
}: {
  workspaceId: string;
  itemId: string;
  now?: Date;
}): Promise<{ jobId: string }> {
  const db = getDb();
  const found = await findAlert(db, { workspaceId, itemId });
  const alert = found?.item;
  const customerId = found?.customerId ?? '';
  if (!alert || alert.kind !== 'alert') {
    throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such alert', param: 'id' });
  }
  const findings = await liveFindingsOf({ db, workspaceId, findingIds: alert.findingIds, customerId });
  if (findings.length === 0) throw conflict('The signals of this alert are no longer live');
  return startReview({ db, workspaceId, customerId, findings, now, subject: 'alert' });
}

/** The same ask for one signal, for a signal no alert was raised on: the review lands on the signal itself. */
export async function requestSignalReview({
  workspaceId,
  findingId,
  now = new Date(),
}: {
  workspaceId: string;
  findingId: string;
  now?: Date;
}): Promise<{ jobId: string }> {
  const db = getDb();
  const [finding] = (await findFindingsByIds(db, { workspaceId, ids: [findingId] })).filter((found) =>
    workspaceCustomerIds(workspaceId).includes(found.customerId),
  );
  const customerId = finding?.customerId ?? '';
  if (!finding) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'No such signal', param: 'id' });
  if (finding.state === 'resolved') throw conflict('This signal is no longer live');
  return startReview({ db, workspaceId, customerId, findings: [finding], now, subject: 'signal' });
}
