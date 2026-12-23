import { shiftDate } from './schedule';
import type { MadisonConfig, SweepReport } from './types';

/** A daily or weekly sweep's report names the last day of the final week it covers; the figures are read from that day's scorecards. */
export function buildReport({ kind, today, config }: { kind: 'daily' | 'weekly'; today: string; config: MadisonConfig }): SweepReport {
  const date = shiftDate(today, -config.conversionLagDays);
  return kind === 'daily' ? { kind, date } : { kind, weekEnding: date };
}
