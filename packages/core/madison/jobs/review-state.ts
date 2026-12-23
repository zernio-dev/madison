import { cloudMode } from '../install-mode';
import { jobErrorText } from '../stored-errors';
import type { AgentJobRow, AlertReview } from '../types';

/** A request madison-agentd never answered stops counting as a review in progress after this long. */
const REVIEW_STALE_MS = 30 * 60 * 1000;
/**
 * In the cloud a job waits for the workspace's sandbox and its caps, at times until the next day, and its Workflow or the scheduler closes
 * its row: an open row is a job that comes. The page still stops to wait after this long; the scheduler looks at the row for longer.
 */
const ASKED_JOB_OPEN_MS = 3 * 24 * 60 * 60 * 1000;
/** How long a job that a person asked for counts as running with no answer; `selfHosted`: the limit where madison-agentd runs it. */
export const askedJobRunsFor = (selfHosted: number): number => (cloudMode() ? ASKED_JOB_OPEN_MS : selfHosted);
const FAILED_STATUSES: ReadonlyArray<AgentJobRow['status']> = ['not-accepted', 'failed', 'invalid-result'];

/** The findings a job was asked about: `findingIds` travels as a comma-separated string because job params are query strings. */
export function findingIdsOfJob(job: Pick<AgentJobRow, 'params'>): string[] {
  return job.params.findingIds?.split(',').filter(Boolean) ?? [];
}

export const joinFindingIds = (findingIds: string[]) => findingIds.join(',');

const overlaps = (a: string[], b: string[]) => a.some((id) => b.includes(id));

/** Whether a review job on any of the findings is still waiting for madison-agentd's answer. */
export function isReviewRunning({ job, findingIds, now }: { job: AgentJobRow; findingIds: string[]; now: Date }): boolean {
  return (
    job.status === 'requested' &&
    now.getTime() - job.requestedAt.getTime() < askedJobRunsFor(REVIEW_STALE_MS) &&
    overlaps(findingIdsOfJob(job), findingIds)
  );
}

/** The oldest moment a review job can still be running, or have come back recently enough to say so, to bound the query that reads them. */
export const reviewRunningSince = (now: Date) => new Date(now.getTime() - askedJobRunsFor(REVIEW_STALE_MS));

const cameBackRecently = ({ job, now }: { job: AgentJobRow; now: Date }) =>
  job.status === 'succeeded' && job.finishedAt !== null && now.getTime() - job.finishedAt.getTime() < REVIEW_STALE_MS;

/**
 * Where the newest review asked for on the subject's findings (an alert's, or one signal's) stands. One that came back says so for
 * half an hour, whether or not it rewrote the subject. A failure only counts while nothing newer was written: `updatedAt` is when the
 * subject last changed (the alert rewritten, the signal's latest review).
 */
export function reviewStateOf({
  subject,
  jobs,
  now,
}: {
  subject: { findingIds: string[]; updatedAt: Date };
  jobs: AgentJobRow[];
  now: Date;
}): AlertReview | null {
  const latest = jobs.find((job) => overlaps(findingIdsOfJob(job), subject.findingIds));
  if (!latest) return null;
  if (isReviewRunning({ job: latest, findingIds: subject.findingIds, now })) return { status: 'running', error: null, finishedAt: null };
  if (cameBackRecently({ job: latest, now })) return { status: 'done', error: null, finishedAt: latest.finishedAt?.toISOString() ?? null };
  if (!FAILED_STATUSES.includes(latest.status) || latest.requestedAt <= subject.updatedAt) return null;
  const error = latest.outcome?.error;
  return { status: 'failed', error: error ? jobErrorText(error) : 'Madison could not review it', finishedAt: null };
}
