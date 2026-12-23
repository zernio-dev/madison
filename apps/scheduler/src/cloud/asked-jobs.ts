import { type AskedJob, listAskedJobs } from '@madison/core/madison/repositories/agent-jobs.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { errorForLog } from '@madison/errors';
import type { RunLogger } from '../run-scheduled';
import { closeJobRow, JOB_COPY, type WorkflowStarter } from './jobs';

const MINUTE_MS = 60_000;
/** How far back an open row is looked at: longer than any wait of a job for its caps, and than a stop of the scheduler. */
const LOOK_BACK_MS = 30 * 24 * 60 * MINUTE_MS;
/** So many rows are read at a time. */
const PAGE = 50;
/** No more rows of a workspace are read after this time: the next minute goes on. */
const WORKSPACE_MS = 10_000;
/** The states of an instance that does nothing more. A row that is open then was not closed by it. */
const ENDED = new Set(['errored', 'terminated', 'complete']);
/** A job that a person asked for is started at most this long after; one that has not started by then is closed, so the page says so. */
const START_WITHIN_MS = 10 * MINUTE_MS;

/** What `get` says of an id with no instance (`instance.not_found`). Any other error says nothing about the job. */
const NOT_FOUND = /not.?found|does not exist/i;

/** The Workflow binding: a start with an id that it has fails, and `get` finds that instance. */
export type AskedJobStarter = WorkflowStarter & { get(id: string): Promise<{ status(): Promise<{ status: string }> }> };

/**
 * Starts the jobs of a workspace that a person asked for in the app or a chat (core jobs/ask-job.ts): the app writes only the row. Each
 * instance has the row's id, so a job that was started in an earlier minute, and still runs, is not started again. A row whose instance has
 * ended without closing it is closed as failed: until then the page says that the review runs, and nobody can ask for another. The rows are
 * read in pages, for `WORKSPACE_MS` at most, so that one workspace with many of them does not hold up the others. The new rows come first:
 * jobs that wait long for a cap do not hold back one that a person asked for now.
 */
export async function startAskedJobs({
  db,
  workflow,
  workspaceId,
  now,
  logger,
  clock = Date.now,
}: {
  db: MadisonDb;
  workflow: AskedJobStarter;
  workspaceId: string;
  now: Date;
  logger: RunLogger;
  clock?: () => number;
}): Promise<void> {
  const until = clock() + WORKSPACE_MS;
  const close = closeJobRow(
    (_workspaceId, query) => query(db),
    (line) => logger.warn(line, { workspaceId }),
  );
  const start = async ({ id: jobId, customerId, kind, params, requestedAt }: AskedJob): Promise<void> => {
    const context = { kind, jobId, workspaceId, customerId };
    const job = { workspaceId, customerId, jobId, kind, params };
    const found = await workflow
      .get(jobId)
      .then((instance) => instance.status())
      .catch((error: unknown) => ({ status: null, error: errorForLog(error) }));
    if (found.status !== null) {
      if (ENDED.has(found.status))
        await close(job, { status: 'failed', error: `The job's Workflow ended (${found.status}) with its row open` });
      return;
    }
    if (!NOT_FOUND.test(found.error)) {
      logger.warn('A job that a person asked for was not looked up', { ...context, error: found.error });
      return;
    }
    if (now.getTime() - requestedAt.getTime() >= START_WITHIN_MS) {
      await close(job, { status: 'not-accepted', error: "The job's Workflow did not start in time" });
      return;
    }
    try {
      await workflow.create({ id: jobId, params: job, retention: JOB_COPY });
      logger.info('Agent job started', context);
    } catch (error) {
      logger.warn('A job that a person asked for did not start', { ...context, error: errorForLog(error) });
    }
  };
  const isNew = new Date(now.getTime() - START_WITHIN_MS);
  for (const range of [{ since: isNew }, { since: new Date(now.getTime() - LOOK_BACK_MS), before: isNew }]) {
    let page: AskedJob[] = [];
    do {
      page = await listAskedJobs(db, { workspaceId, ...range, after: page.at(-1), limit: PAGE });
      for (const job of page) {
        if (clock() >= until) return logger.warn('No time to look at every job that people asked for', { workspaceId });
        await start(job);
      }
    } while (page.length === PAGE);
  }
}
