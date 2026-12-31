import type { MadisonConfig } from '@madison/core/madison/config';
import { findJob, listRecentJobs } from '@madison/core/madison/repositories/agent-jobs.repository';
import { secretSavedAt } from '@madison/core/madison/repositories/secrets.repository';
import { KEY_ROW } from '@madison/core/madison/setup/had-model';
import type { MadisonDb } from '@madison/core/madison/types';
import type { JobModel } from '@madison/core/madison/workspace-job-rpc';
import type { AgentJobParams } from './jobs';

/** The page says for two hours after the request that the report comes, and a run takes 25 minutes at most. */
const LATEST_START_MS = 95 * 60 * 1000;
/**
 * The same for a run that a restart cut off, with all that the object does around those 25 minutes: 2 for the check of the limits and 19.25 for
 * the set-up, the copies and the stop. The last start then ends 116.25 minutes after the request.
 */
export const LATEST_START_AFTER_CUT_MS = 70 * 60 * 1000;

/**
 * Whether a job that found its model busy, or that a restart cut off (`cut`), may still run once more, asked just before: its row waits for a
 * result, its ad account is on, no newer job of the kind came for the account (that one would write the same report), the key is the one of the
 * first run, and the page still says that the report comes.
 */
export async function mayRunAgain(
  db: MadisonDb,
  {
    job,
    model,
    cut = false,
    accounts,
    now = new Date(),
  }: {
    job: AgentJobParams;
    model: JobModel;
    cut?: boolean;
    accounts: ReadonlyArray<Pick<MadisonConfig, 'customerId' | 'enabled'>>;
    now?: Date;
  },
): Promise<boolean> {
  const { workspaceId, customerId, jobId, kind } = job;
  if (!accounts.some((account) => account.customerId === customerId && account.enabled)) return false;
  const latest = cut ? LATEST_START_AFTER_CUT_MS : LATEST_START_MS;
  const row = await findJob(db, { workspaceId, jobId, customerId });
  if (row?.status !== 'requested' || now.getTime() - row.requestedAt.getTime() > latest) return false;
  const jobs = await listRecentJobs(db, { workspaceId, customerId, kind, since: row.requestedAt, limit: 2 });
  if (jobs.some(({ id }) => id !== jobId)) return false;
  const saved = await secretSavedAt(db, { workspaceId, name: KEY_ROW[model.provider] });
  return saved !== null && saved <= row.requestedAt;
}
