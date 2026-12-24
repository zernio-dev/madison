import { findRulesSetup } from '../repositories/rules-setup.repository';
import type { MadisonConfig, MadisonDb } from '../types';

type RulesSetupRow = NonNullable<Awaited<ReturnType<typeof findRulesSetup>>>;

/** In the cloud the hourly checks of all workspaces take turns, so one can wait this long after its time. Later than this, it does not come. */
export const HOURLY_WAITS_MS = 1.5 * 3_600_000;

/**
 * Whether the alerts are on their way. A try holds the row; one that stopped with its process makes nothing after that time. An order on
 * the queue has a row whose hold was over from the start (setup-rules.ts): it waits for its turn, or is lost, and the next hourly check
 * makes them then.
 */
export function isOnTheWay({ row, now }: { row: Pick<RulesSetupRow, 'state' | 'lockedUntil' | 'updatedAt'>; now: Date }): boolean {
  if (row.state !== 'making' || !row.lockedUntil) return false;
  if (row.lockedUntil > now) return true;
  return row.lockedUntil < row.updatedAt && now.getTime() - row.updatedAt.getTime() < HOURLY_WAITS_MS;
}

/**
 * Whether the last try did not end well: it failed, or it stopped with its process. A set that was made says nothing here, also when a
 * person deleted its alerts since.
 */
export const hasNotMade = ({ row, now }: Parameters<typeof isOnTheWay>[0]): boolean => row.state !== 'ready' && !isOnTheWay({ row, now });

/**
 * A set-up of Madison's rules that nobody would hear of: without its rules an ad account has no alerts.
 * `stopped`: a try took the ad account and never said how it ended, so its process died, or an order never got its turn. The next try takes
 * it again.
 * `waits`: the last try failed, and no other one comes before a person does something.
 */
export async function stuckSetup(
  db: MadisonDb,
  { config, now }: { config: MadisonConfig; now: Date },
): Promise<{ how: 'stopped' | 'waits'; failures: number } | null> {
  const row = await findRulesSetup(db, config);
  if (row?.state === 'making' && row.lockedUntil !== null && !isOnTheWay({ row, now })) return { how: 'stopped', failures: row.failures };
  if (row?.state === 'failed' && (row.nextTryAt === null || row.nextTryAt <= now)) return { how: 'waits', failures: row.failures };
  return null;
}
