import { agentEndpointFrom, type AgentEndpoint, type AgentEnv } from '@madison/core/madison/agent-transport';
import { sendAgentJob, type JobRequest } from '@madison/core/madison/jobs/send-job';
import type { MadisonDb } from '@madison/core/madison/types';
import type { SourceLogger } from './sources';

export type { AgentEnv, JobRequest };

/** Null keeps the agent off: the sweeps ran before madison-agentd existed and must keep running without it. */
export const agentEndpoint = agentEndpointFrom;

export async function requestAgentJob({
  db,
  agent,
  request,
  workspaceId,
  customerId,
  now,
  logger,
}: {
  db: MadisonDb;
  agent: AgentEndpoint;
  request: JobRequest;
  workspaceId: string;
  customerId: string;
  now: Date;
  logger: SourceLogger;
}): Promise<void> {
  await sendAgentJob({ db, agent, request, workspaceId, customerId, now, logger });
}
