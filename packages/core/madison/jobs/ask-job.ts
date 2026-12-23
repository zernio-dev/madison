import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { newDatabaseId } from '../../api/database-id';
import { logger } from '../../logger';
import { cloudMode } from '../install-mode';
import { insertJob } from '../repositories/agent-jobs.repository';
import { requireSignedInAgent } from '../services/agent-client';
import { requireModel } from '../services/require-model';
import type { MadisonDb, MadisonQueries } from '../types';
import { sendAgentJob, type JobRequest } from './send-job';

/**
 * A job that a person asked for. Self-hosted: madison-agentd gets it now, and a 502 says that it did not take it. In the cloud only its
 * row is written here, in the workspace's transaction: the scheduler starts it within a minute (apps/scheduler/src/cloud/asked-jobs.ts).
 * With no model it is refused before anything is written (`requireModel`). `check` throws when the same is asked already; in the cloud it runs under a lock of the workspace, so two at once ask one job.
 */
export async function askAgentJob({
  db,
  workspaceId,
  customerId,
  now,
  request,
  check,
}: {
  db: MadisonDb;
  workspaceId: string;
  customerId: string;
  now: Date;
  request: Omit<JobRequest, 'reason'>;
  check: (db: MadisonQueries) => Promise<void>;
}): Promise<{ jobId: string }> {
  await requireModel({ workspaceId });
  const asked: JobRequest = { ...request, reason: 'requested' };
  if (cloudMode()) {
    const jobId = newDatabaseId();
    await db.transaction(async (tx) => {
      await (tx as MadisonQueries & Pick<NodePgDatabase, 'execute'>).execute(
        sql`select pg_advisory_xact_lock(hashtext('madison_asked_jobs'), hashtext(${workspaceId}))`,
      );
      await check(tx);
      await insertJob(tx, { id: jobId, workspaceId, customerId, requestedAt: now, ...asked });
    });
    return { jobId };
  }
  await check(db);
  const agent = await requireSignedInAgent();
  const { jobId, error } = await sendAgentJob({ db, agent, workspaceId, customerId, now, logger, request: asked });
  if (error) throw new ApiError({ code: ErrorCodes.INTERNAL_ERROR, status: 502, message: error });
  return { jobId };
}
