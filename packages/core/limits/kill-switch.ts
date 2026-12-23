/**
 * The global kill switch. When the infra spend of all workspaces today (UTC) passes the daily ceiling
 * (`infraUsdPerDayTotal`): sign-ups pause (`canSignUp`), new jobs wait in their queue (`WorkspaceLimits.canStartJob`),
 * staff get a page once that day, and chat keeps working. It turns off by itself the next day, or when staff raise the
 * ceiling.
 */
import { type AuditLog, GLOBAL_AUDIT_SCOPE } from './admin';
import { windowEnd, windowKey } from './counters';
import type { Caps } from './policy';

/** The total spend of all workspaces on one UTC day (pg.ts: the sum of `madison_usage.cost_usd`). */
export interface SpendLedger {
  totalUsdOn(day: string): Promise<number>;
}

/** How staff are told. The email or pager behind it is the deploy's. */
export interface StaffAlerts {
  page(subject: string, text: string): Promise<void>;
}

export type KillSwitchState = { on: boolean; day: string; totalUsd: number; ceilingUsd: number };

export async function readKillSwitch(
  ledger: SpendLedger,
  caps: Pick<Caps, 'infraUsdPerDayTotal'>,
  now = new Date(),
): Promise<KillSwitchState> {
  const day = windowKey('day', now);
  const totalUsd = await ledger.totalUsdOn(day);
  return { on: totalUsd >= caps.infraUsdPerDayTotal, day, totalUsd, ceilingUsd: caps.infraUsdPerDayTotal };
}

/**
 * For the hourly cron: reads the switch and, the first time it is on in a UTC day, pages staff and writes an audit row.
 * The row is written after the page, so a failed page is tried again at the next run.
 */
export async function checkKillSwitch({
  ledger,
  caps,
  alerts,
  audit,
  now = new Date(),
  dayEnded = false,
}: {
  ledger: SpendLedger;
  caps: Pick<Caps, 'infraUsdPerDayTotal'>;
  alerts: StaffAlerts;
  audit: AuditLog;
  now?: Date;
  /** `now` is in a day that has ended (the 00:00 run's look back): the page says the switch is off again. */
  dayEnded?: boolean;
}): Promise<KillSwitchState & { paged: boolean }> {
  const state = await readKillSwitch(ledger, caps, now);
  if (!state.on) return { ...state, paged: false };
  const dayStart = new Date(windowEnd('day', now).getTime() - 86_400_000);
  if (await audit.recordedSince(GLOBAL_AUDIT_SCOPE, 'limits.kill_switch_on', dayStart)) return { ...state, paged: false };
  const over = `$${state.totalUsd.toFixed(2)}, over the ceiling of $${state.ceilingUsd.toFixed(2)}`;
  await alerts.page(
    dayEnded ? 'Madison cloud: kill switch was on' : 'Madison cloud: kill switch on',
    dayEnded
      ? `Infra spend on ${state.day} (UTC) reached ${over}, in its last hour. ` +
          'The switch is off again since 00:00 UTC: sign-ups and new jobs go on.'
      : `Infra spend today (${state.day}, UTC) is ${over}. ` +
          'Sign-ups are paused and new jobs wait in their queue until 00:00 UTC; chat keeps working. ' +
          'Raising MADISON_CAP_INFRA_USD_PER_DAY_TOTAL turns it off for new sign-ups and new jobs at once; jobs that already wait still start at 00:00 UTC.',
  );
  await audit.record({
    workspaceId: GLOBAL_AUDIT_SCOPE,
    action: 'limits.kill_switch_on',
    actorUserId: null,
    detail: { day: state.day, totalUsd: state.totalUsd, ceilingUsd: state.ceilingUsd },
    at: now,
  });
  return { ...state, paged: true };
}
