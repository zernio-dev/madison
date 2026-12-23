import { MAX_BATCH, type SweepMessage, type SweepQueue } from './queue';
import { dueKinds, hourStartOf, type WorkspaceSchedules } from './sweep-kinds';

/** What the dispatcher needs of a workspace: its schedules and its ad accounts. */
export interface CloudWorkspace {
  id: string;
  schedules: WorkspaceSchedules;
  accounts: ReadonlyArray<{ customerId: string; enabled: boolean }>;
}

export interface DispatchLogger {
  info(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

/** The messages of one hour: one per enabled ad account of each workspace that has a sweep due in that hour. */
export function sweepMessages(workspaces: readonly CloudWorkspace[], hour: Date): SweepMessage[] {
  return workspaces.flatMap((workspace) => {
    const kinds = dueKinds(workspace.schedules, hour);
    if (kinds.length === 0) return [];
    return workspace.accounts
      .filter((account) => account.enabled)
      .map((account) => ({ v: 1 as const, workspaceId: workspace.id, customerId: account.customerId, hour: hour.toISOString(), kinds }));
  });
}

/** The waits before the second and the third try of the workspace read and of each batch. */
const RETRY_WAITS_MS = [1_000, 5_000];

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `work`, tried again after each wait while it throws; the last error is thrown. */
async function withRetries<T>(work: () => Promise<T>, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (const wait of RETRY_WAITS_MS) {
    try {
      return await work();
    } catch {
      await sleep(wait);
    }
  }
  return work();
}

/**
 * The hourly cron: puts on the queue one message per (workspace, ad account) with a sweep due in this hour, in batches.
 * The workspace read and each batch get three tries. A batch the queue still refuses is logged and the next one goes:
 * its accounts miss this hour (a daily or weekly sweep due in it too, until its next day or week). A read that still
 * fails throws, so the cron's run shows as failed. Returns how many messages went and how many did not.
 */
export async function dispatchSweeps({
  workspaces,
  queue,
  now,
  logger,
  sleep = realSleep,
}: {
  workspaces: () => Promise<readonly CloudWorkspace[]>;
  queue: SweepQueue;
  now: Date;
  logger: DispatchLogger;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ sent: number; failed: number }> {
  const hour = hourStartOf(now);
  const messages = sweepMessages(await withRetries(workspaces, sleep), hour);
  let sent = 0;
  let failed = 0;
  for (let start = 0; start < messages.length; start += MAX_BATCH) {
    const batch = messages.slice(start, start + MAX_BATCH);
    try {
      await withRetries(() => queue.sendBatch(batch), sleep);
      sent += batch.length;
    } catch (error) {
      failed += batch.length;
      logger.error('Sweep messages not queued', {
        hour: hour.toISOString(),
        messages: batch.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  logger.info('Sweeps queued', { hour: hour.toISOString(), sent, failed });
  return { sent, failed };
}
