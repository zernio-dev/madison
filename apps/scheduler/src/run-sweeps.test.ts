import { WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import { madisonConfig } from '@madison/core/madison/config';
import { describe, expect, it, vi } from 'vitest';
import { runSweeps } from './run-sweeps';

const run = (error: Error) => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const outcomes = runSweeps({ kind: 'hourly', accounts: [madisonConfig()], sweepAccount: () => Promise.reject(error), logger });
  return { logger, outcomes };
};

describe('runSweeps', () => {
  it('gives a failed check as an outcome, with its error in the log', async () => {
    const { logger, outcomes } = run(new Error('down'));
    expect(await outcomes).toMatchObject([{ status: 'failed', sweepId: null }]);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('throws when the workspace is deleted meanwhile, with nothing in the log: the queue drops the message', async () => {
    const { logger, outcomes } = run(new Error('Failed query', { cause: new WorkspaceDeletedError() }));
    await expect(outcomes).rejects.toThrow('Failed query');
    expect(logger.error).not.toHaveBeenCalled();
  });
});
