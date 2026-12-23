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

/** Workspaces that are read together: their messages are on the queue before the next ones are read. */
const PAGE = 100;
/** No page is begun after this. The run of an hourly cron may take 15 minutes at Cloudflare, and more work follows the sweeps. */
const READ_LIMIT_MS = 10 * 60_000;

/**
 * The hourly cron: puts on the queue one message per (workspace, ad account) with a sweep due in this hour, in batches.
 * The workspaces are read page by page, and each page is queued at once. The list, each page and each batch get three tries. A batch
 * the queue still refuses is logged and the next one goes: its accounts miss this hour (a daily or weekly sweep due in it too, until
 * its next day or week). So does a page that still cannot be read, and what is left at the time limit: then it throws at the end, so
 * the cron's run shows as failed. Returns how many messages went and how many did not.
 */
export async function dispatchSweeps({
  listIds,
  readPage,
  queue,
  now,
  logger,
  sleep = realSleep,
  clock = Date.now,
}: {
  /** The ids of the workspaces that work now. */
  listIds: () => Promise<readonly string[]>;
  /** The schedules and the ad accounts of these workspaces. */
  readPage: (ids: readonly string[]) => Promise<readonly CloudWorkspace[]>;
  queue: SweepQueue;
  now: Date;
  logger: DispatchLogger;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
}): Promise<{ sent: number; failed: number }> {
  const hour = hourStartOf(now);
  const stopAt = clock() + READ_LIMIT_MS;
  const ids = await withRetries(listIds, sleep);
  let sent = 0;
  let failed = 0;
  let unread = 0;
  let problem: unknown = null;
  for (let first = 0; first < ids.length; first += PAGE) {
    if (clock() >= stopAt) {
      unread += ids.length - first;
      problem ??= new Error('The time for the read of the workspaces is over');
      break;
    }
    const page = ids.slice(first, first + PAGE);
    let messages: SweepMessage[];
    try {
      messages = sweepMessages(await withRetries(() => readPage(page), sleep), hour);
    } catch (error) {
      unread += page.length;
      problem ??= error;
      logger.error('A page of workspaces was not read', {
        hour: hour.toISOString(),
        workspaceIds: page,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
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
  }
  logger.info('Sweeps queued', { hour: hour.toISOString(), sent, failed });
  if (unread > 0) {
    logger.error('Workspaces without a check in this hour: they could not be read', { hour: hour.toISOString(), workspaces: unread });
    throw problem;
  }
  return { sent, failed };
}
