import { checkKillSwitch, type SpendLedger } from '@madison/core/limits/kill-switch';
import type { AuditLog } from '@madison/core/limits/admin';
import type { Caps } from '@madison/core/limits/policy';
import type { RunLogger } from '../run-scheduled';

/** What the hourly check reads and writes: the staff login's spend of all workspaces, and its audit log (`_global`). */
export type KillSwitchPorts = { ledger: SpendLedger; audit: AuditLog };

/**
 * The hourly check of the global kill switch (packages/core/limits/kill-switch.ts), before the cron's sweeps. The first
 * time the switch is on in a UTC day, staff are paged: for now the page is one error line in the Worker's log, and the
 * audit row `limits.kill_switch_on` (the admin page shows it). A failure is logged and never fails the cron: the next
 * hour tries again, and while the spend cannot be read, jobs are held by the workspace object (it fails closed).
 */
export async function hourlyKillSwitch({
  ports,
  caps,
  logger,
  now,
  dayEnded = false,
}: {
  ports: () => Promise<KillSwitchPorts>;
  /** The install's caps (its vars); read in the check, so a bad value is logged as a failed check. */
  caps: () => Pick<Caps, 'infraUsdPerDayTotal'>;
  logger: Pick<RunLogger, 'info' | 'error'>;
  now: Date;
  /** The 00:00 run's look back at the day that ended: its switch is off again. */
  dayEnded?: boolean;
}): Promise<{ on: boolean; paged: boolean } | null> {
  try {
    const { ledger, audit } = await ports();
    const state = await checkKillSwitch({
      ledger,
      audit,
      caps: caps(),
      now,
      dayEnded,
      alerts: {
        async page(subject, text) {
          logger.error(`PAGE STAFF: ${subject}`, { text });
        },
      },
    });
    const fields = { day: state.day, totalUsd: state.totalUsd.toFixed(2), ceilingUsd: state.ceilingUsd.toFixed(2) };
    if (dayEnded) {
      if (state.on) logger.info('Kill switch was on for the day that ended; it is off again', { ...fields, paged: state.paged });
    } else if (state.on) logger.error('Kill switch on: sign-ups paused, new jobs wait until 00:00 UTC', { ...fields, paged: state.paged });
    else logger.info('Kill switch off', fields);
    return { on: state.on, paged: state.paged };
  } catch (error) {
    logger.error('Kill switch not checked: the spend of all workspaces could not be read', {
      // The staff login's own errors say what to fix (not set, held by row-level security, a superuser); no value is in them.
      error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : 'unknown',
    });
    return null;
  }
}
