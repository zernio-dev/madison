import { newDatabaseId } from '../../api/database-id';
import { errorForLog } from '@madison/errors';
import { agentFetch, type AgentEndpoint } from '../agent-transport';
import { insertJob, markJobNotAccepted } from '../repositories/agent-jobs.repository';
import { storedJobError } from '../stored-errors';
import type { AgentJobKind, AgentJobReason, JobCandidate, MadisonDb } from '../types';

const REQUEST_TIMEOUT_MS = 10_000;

/** What to ask madison-agentd to look at and why; stored on the job row before the request goes out. */
export interface JobRequest {
  kind: AgentJobKind;
  params: Record<string, string>;
  sweepId: string | null;
  reason: AgentJobReason;
  candidates: JobCandidate[];
}

export interface JobLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

/**
 * Records the job, then asks madison-agentd for it; the result comes back to the app, not here. A request agentd refuses, or one
 * that never reaches it, closes the row as not accepted, so the next sweep's gate does not count it as a look at those findings.
 * `error` is why the job was not accepted, in words for the person, null when it was.
 */
export async function sendAgentJob({
  db,
  agent,
  request,
  workspaceId,
  customerId,
  now,
  logger,
}: {
  db: MadisonDb;
  workspaceId: string;
  agent: AgentEndpoint;
  request: JobRequest;
  customerId: string;
  now: Date;
  logger: JobLogger;
}): Promise<{ jobId: string; error: string | null }> {
  const { kind, params, sweepId, reason, candidates } = request;
  const jobId = newDatabaseId();
  await insertJob(db, { id: jobId, workspaceId, customerId, kind, sweepId, params, reason, candidates, requestedAt: now });
  const context = { kind, jobId, sweepId, reason, candidates: candidates.filter(({ leftOut }) => !leftOut).length };
  let refusal: string;
  try {
    const response = await agentFetch(agent, {
      path: '/jobs',
      method: 'POST',
      body: { id: jobId, kind, params, ...(agent.callbackApp ? { app: agent.callbackApp } : {}) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) {
      logger.info('Agent job requested', context);
      return { jobId, error: null };
    }
    refusal = `madison-agentd refused the job (HTTP ${response.status})`;
    logger.warn('Agent job not accepted', { ...context, status: response.status });
  } catch (failure) {
    refusal = `The request did not reach madison-agentd: ${errorForLog(failure)}`;
    logger.warn('Agent job request failed', context);
  }
  const error = storedJobError({ where: `job ${jobId} (${kind})`, error: refusal, log: (line) => logger.warn(line) });
  await markJobNotAccepted(db, { workspaceId, jobId, now: new Date(), error });
  return { jobId, error };
}
