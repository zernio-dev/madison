import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { withRequestDatabase } from '@madison/core/db/request-database';
import { consumeMessageBatch, type MessageBatch } from '../src/cloud/bindings';
import { cloudJobPorts, cloudSweepDeps, ROUTINES_CRON, runHourly, runRoutineCron, type SchedulerBindings } from '../src/cloud/entry';
import { runAgentJobWorkflow, type AgentJobParams, type JobEnd } from '../src/cloud/jobs';

/** The parts of the platform's handler arguments that the entry reads. */
interface ScheduledController {
  /** When the cron fired, in ms since the epoch. */
  readonly scheduledTime: number;
  /** Which of the crons of wrangler.jsonc fired. */
  readonly cron: string;
}
interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * The Worker entry of the scheduler in a hosted Madison with many workspaces (wrangler.jsonc `main`). Thin: the logic is
 * in src/cloud/, which the tests run with fakes. Each call gets a database of its own on Hyperdrive
 * (packages/core/db/request-database.ts): a Worker must not share a connection between calls.
 *
 * - `scheduled`: the hourly cron puts one message per (workspace, ad account) with a sweep due on the sweeps queue, then
 *   checks the global kill switch (src/cloud/kill-switch.ts). The cron of each minute starts the routines that are due.
 * - `queue`: the queue's consumer runs a message's sweeps in its workspace, one message at a time. A sweep that asks for
 *   an agent job starts one instance of the jobs' Workflow (`AgentJobWorkflow`, below).
 */
export default {
  async scheduled(controller: ScheduledController, bindings: SchedulerBindings): Promise<void> {
    const now = new Date(controller.scheduledTime);
    if (controller.cron === ROUTINES_CRON)
      return withRequestDatabase(bindings.HYPERDRIVE.connectionString, () => runRoutineCron(bindings, now));
    // The kill switch opens a scope of its own with the staff login (runHourly); the sweeps never get it.
    await withRequestDatabase(bindings.HYPERDRIVE.connectionString, () => runHourly(bindings, now));
  },

  async queue(batch: MessageBatch, bindings: SchedulerBindings, ctx: WorkerContext): Promise<void> {
    const deps = cloudSweepDeps(bindings, (work) => ctx.waitUntil(work));
    await withRequestDatabase(bindings.HYPERDRIVE.connectionString, () => consumeMessageBatch(batch, deps));
  },
};

/**
 * The Workflow of one agent job (wrangler.jsonc `workflows`, binding JOBS): a sweep's hand-off starts it with the job's row
 * id as its id. The steps are in src/cloud/jobs.ts; each database read and write gets a database of its own on Hyperdrive.
 */
export class AgentJobWorkflow extends WorkflowEntrypoint<SchedulerBindings, AgentJobParams> {
  async run(event: WorkflowEvent<AgentJobParams>, step: WorkflowStep): Promise<JobEnd> {
    const bindings = this.env;
    const ports = cloudJobPorts(bindings, (run) => withRequestDatabase(bindings.HYPERDRIVE.connectionString, run));
    return runAgentJobWorkflow({ job: event.payload, step, ports });
  }
}
