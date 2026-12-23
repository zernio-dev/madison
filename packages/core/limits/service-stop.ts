/**
 * The stop of the whole hosted service, by hand: no turn, job or sweep starts in any workspace, what runs now is stopped within a
 * minute, sign-ups pause and no rule or ad is written. Reads and a rule's pause stay open. It is not the kill switch
 * (kill-switch.ts), which turns on by itself at a day's spend, holds back only jobs and sign-ups, and ends at 00:00 UTC: this one
 * lasts until staff end it.
 *
 * Two ways to turn it on, and either is enough:
 * - the staff page (`/admin`): the newest of its two audit rows under `_global` is the state, so no stop is without its row. The
 *   app's logins read it as one yes or no, through `madison_service_stopped()` (migration 0024);
 * - `MADISON_SERVICE_STOPPED=1` on the Workers, for when the page or the database does not answer. It is read first, with no query.
 */
import { GLOBAL_AUDIT_SCOPE, LimitsActionError, type AuditEntry } from './admin';

export const SERVICE_STOP_ACTIONS = ['limits.service_stopped', 'limits.service_started'] as const;
type ServiceStopAction = (typeof SERVICE_STOP_ACTIONS)[number];

export type ServiceStopRow = { action: ServiceStopAction; at: Date; reason: string | null };

/** The staff's rows of the stop (pg.ts `PgServiceStopLog`, with the staff login). */
export interface ServiceStopLog {
  latest(): Promise<ServiceStopRow | null>;
  record(entry: AuditEntry): Promise<void>;
}

/** What a person reads where something does not start or was stopped. */
export const SERVICE_STOPPED_MESSAGE =
  'Madison is stopped for everyone for now. Your chats, reports and brain stay readable. Try again later.';

/** The deploy's value. Only an empty one, `0`, `false` and `off` mean "not stopped": a typo stops rather than does nothing. */
export function stoppedByDeploy(value: string | undefined): boolean {
  return !['', '0', 'false', 'off'].includes((value ?? '').trim().toLowerCase());
}

/** Staff stop the service, or start it again. False when it is in that state already: nothing is written then. */
export async function setServiceStop(
  log: ServiceStopLog,
  { stop, actorUserId, reason }: { stop: boolean; actorUserId: string; reason: string },
): Promise<boolean> {
  const why = reason.trim().slice(0, 500);
  if (stop && !why) throw new LimitsActionError('no_reason', 'A stop needs a reason');
  if (((await log.latest())?.action === 'limits.service_stopped') === stop) return false;
  await log.record({
    workspaceId: GLOBAL_AUDIT_SCOPE,
    action: stop ? 'limits.service_stopped' : 'limits.service_started',
    actorUserId,
    detail: why ? { reason: why } : {},
  });
  return true;
}
