import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { storedCheckError } from '@madison/core/madison/stored-errors';
import type { MadisonConfig } from '@madison/core/madison/config';
import type { SweepKind } from '@madison/core/madison/types';
import type { SweepLogger, SweepOutcome } from './run-sweep';

export interface AccountSweepOutcome extends SweepOutcome {
  customerId: string;
  platform: MadisonConfig['platform'];
}

/**
 * One sweep per account, in order, each isolated: an account whose sweep throws (its database connection, say) is recorded as failed
 * and the next one still runs.
 */
export async function runSweeps({
  kind,
  accounts,
  sweepAccount,
  logger,
}: {
  kind: SweepKind;
  accounts: readonly MadisonConfig[];
  sweepAccount: (config: MadisonConfig) => Promise<SweepOutcome>;
  logger: SweepLogger;
}): Promise<AccountSweepOutcome[]> {
  const outcomes: AccountSweepOutcome[] = [];
  for (const config of accounts) {
    const outcome = await sweepAccount(config).catch((error: unknown): SweepOutcome => {
      // Not a failure: the queue drops the message (cloud/consume.ts).
      if (isWorkspaceDeleted(error)) throw error;
      const context = { kind, customerId: config.customerId };
      const message = storedCheckError({
        where: `the ${kind} check of an account failed`,
        error,
        log: (line) => logger.error(line, context),
      });
      return { sweepId: null, status: 'failed', counts: null, error: message };
    });
    outcomes.push({ ...outcome, customerId: config.customerId, platform: config.platform });
  }
  return outcomes;
}
