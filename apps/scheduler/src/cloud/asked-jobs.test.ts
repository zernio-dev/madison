import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MadisonDb } from '@madison/core/madison/types';
import { JOB_COPY } from './jobs';

const h = vi.hoisted(() => ({ listAskedJobs: vi.fn(), markJobNotAccepted: vi.fn(), claimJob: vi.fn(), finishJob: vi.fn() }));
vi.mock('@madison/core/madison/repositories/agent-jobs.repository', () => h);

const { startAskedJobs } = await import('./asked-jobs');

const NOW = new Date('2026-12-22T01:00:00Z');
const db = { transaction: async (run: (tx: unknown) => unknown) => run(db) } as unknown as MadisonDb;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: vi.fn() };
const job = (id: string, minutes: number) => ({
  id,
  customerId: '123',
  kind: 'hourly-triage',
  params: { findingIds: 'f1' },
  requestedAt: new Date(NOW.getTime() - minutes * 60_000),
});
/** The Workflow binding, with the instances that it has. */
const ended: string[] = [];
const workflowWith = (...ids: string[]) => ({
  get: vi.fn(async (id: string) => {
    if (!ids.includes(id)) throw new Error('instance.not_found');
    return { status: async () => ({ status: ended.includes(id) ? 'errored' : 'running' }) };
  }),
  create: vi.fn(async (): Promise<unknown> => ({})),
});

describe('the jobs that a person asked for', () => {
  beforeEach(() => vi.resetAllMocks());
  /** The table: `rows` from the oldest, read as the SQL does. */
  const table = (rows: ReturnType<typeof job>[]) =>
    h.listAskedJobs.mockImplementation(async (_db, { since, before, after, limit }) => {
      const found = rows.filter(({ requestedAt }) => requestedAt >= since && (!before || requestedAt < before));
      const from = after ? found.indexOf(after) + 1 : 0;
      return found.slice(from, from + limit);
    });

  it('start once each, with the id of the row', async () => {
    table([job('runs', 3), job('new', 0)]);
    const workflow = workflowWith('runs');
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger });
    const isNew = new Date('2026-12-22T00:50:00Z');
    expect(h.listAskedJobs.mock.calls.map(([, asked]) => asked)).toEqual([
      { workspaceId: 'acme', since: isNew, limit: 50 },
      { workspaceId: 'acme', since: new Date('2026-11-22T01:00:00Z'), before: isNew, limit: 50 },
    ]);
    const params = { workspaceId: 'acme', customerId: '123', jobId: 'new', kind: 'hourly-triage', params: { findingIds: 'f1' } };
    expect(workflow.create.mock.calls).toEqual([[{ id: 'new', params, retention: JOB_COPY }]]);
    expect(h.markJobNotAccepted).not.toHaveBeenCalled();
  });

  it('whose Workflow ended with the row open are closed as failed, and one that a result closed meanwhile is left', async () => {
    table([job('dead', 60), job('stored', 60)]);
    h.claimJob.mockImplementation(async (_db, { jobId }) => jobId === 'dead');
    const workflow = workflowWith('dead', 'stored');
    ended.push('dead', 'stored');
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger });
    ended.length = 0;
    expect(workflow.create).not.toHaveBeenCalled();
    expect(h.finishJob).toHaveBeenCalledTimes(1);
    expect(h.finishJob.mock.calls[0]![1]).toMatchObject({ workspaceId: 'acme', jobId: 'dead', status: 'failed' });
  });

  it('are read page after page', async () => {
    table(Array.from({ length: 60 }, (_one, index) => job(`j${index}`, 1)));
    const workflow = workflowWith();
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger });
    expect(workflow.create).toHaveBeenCalledTimes(60);
    // Two pages of new ones, and one look for old ones.
    expect(h.listAskedJobs).toHaveBeenCalledTimes(3);
  });

  it('wait for the next minute after ten seconds, so that the other workspaces go on', async () => {
    table(Array.from({ length: 50 }, (_one, index) => job(`j${index}`, 1)));
    const workflow = workflowWith();
    let time = 0;
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger, clock: () => (time += 1_000) });
    expect(workflow.create).toHaveBeenCalledTimes(9);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('No time to look at every job'), { workspaceId: 'acme' });
  });

  it('start although many older ones wait for a cap', async () => {
    const waiting = Array.from({ length: 200 }, (_one, index) => job(`old${index}`, 600));
    table([...waiting, job('new', 0)]);
    const workflow = workflowWith(...waiting.map(({ id }) => id));
    let time = 0;
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger, clock: () => (time += 100) });
    expect(workflow.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new' }));
    expect(workflow.get.mock.calls.length).toBeLessThan(200);
  });

  it('that cannot be looked up are neither started nor closed', async () => {
    table([job('old', 11), job('young', 2)]);
    const workflow = workflowWith();
    workflow.get.mockRejectedValue(new Error('internal error'));
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger });
    expect(workflow.create).not.toHaveBeenCalled();
    expect(h.markJobNotAccepted).not.toHaveBeenCalled();
  });

  it('are tried again when they do not start, and closed with an error after 10 minutes', async () => {
    table([job('old', 11), job('young', 2)]);
    const workflow = workflowWith();
    workflow.create.mockRejectedValue(new Error('no Workflows now'));
    await startAskedJobs({ db, workflow, workspaceId: 'acme', now: NOW, logger });
    expect(workflow.create).toHaveBeenCalledTimes(1);
    expect(h.markJobNotAccepted).toHaveBeenCalledTimes(1);
    expect(h.markJobNotAccepted.mock.calls[0]![1]).toMatchObject({ workspaceId: 'acme', jobId: 'old' });
  });
});
