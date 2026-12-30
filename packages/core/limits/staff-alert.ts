/**
 * Staff hear of a workspace's very high use before a safety cap stops it, and once more when the cap is reached. People see no
 * number (packages/errors/src/paused.ts), so this is how somebody learns of it. One alert for each workspace, cap, window and stage: a PAGE STAFF line
 * in the log, an audit row, and with it a mark on the admin page. It names the workspace by its id only: no name, no address, no text.
 *
 * The caps that the Durable Object counts are checked in it (`StaffWatch`); the ones that the app counts, in page-staff.ts.
 */
import { type CounterStore, type Metric, type SqlStorageLike, type Window, windowKey } from './counters';
import type { CapName, Caps } from './policy';

/** What staff read for each cap: after "<used> of <max>". */
export const WATCHED_CAPS = {
  modelTokensPerDay: 'model tokens in a day',
  sandboxHoursPerDay: 'hours of agent time in a day',
  turnsPerHour: 'messages in an hour',
  turnsPerDay: 'messages in a day',
  jobRunsPerDay: 'jobs in a day',
  webFetchesPerDay: 'web pages in a day',
  infraUsdPerMonth: 'dollars of infrastructure in a month',
  storageMb: 'MB of brain and images',
  brainFiles: 'files in the brain',
  newChatsPerDay: 'new chats in a day',
  storedChatsPerDay: 'characters of chats stored in a day',
  brainReadsPerDay: 'reads of the brain in a day',
} as const;
export type WatchedCap = keyof typeof WATCHED_CAPS;

export type StaffAlertStage = 'high' | 'reached';
export type StaffAlert = {
  workspaceId: string;
  stage: StaffAlertStage;
  cap: WatchedCap;
  /** The key of its window (counters.ts `windowKey`), UTC. */
  window: string;
  used: number;
  max: number;
  /** `used` is what a change would have made of it. The change found no room, so the workspace does not hold that. */
  refused?: true;
  /** What the workspace cost us, as we count it (cost.ts). */
  costUsd: { today: number; month: number };
};

/** One cap as it stands. `full`: it counts as reached, a little before `max`. `refused`: as a change that found no room would have made it. */
export type CapUse = { cap: WatchedCap; used: number; max: number; full?: boolean; refused?: true };

/** A tenth of a cap, and half of the storage. */
const PART = 10;
const STORAGE_PART = 2;
const INFRA_USD = 5;

/** From where staff hear of it before the cap; null: only when it is reached. */
function earlyAt(cap: WatchedCap, max: number): number | null {
  switch (cap) {
    case 'infraUsdPerMonth':
      return INFRA_USD;
    case 'storageMb':
    case 'brainFiles':
      return max / STORAGE_PART;
    case 'newChatsPerDay':
    case 'storedChatsPerDay':
    case 'brainReadsPerDay':
      return null;
    default:
      return max / PART;
  }
}

/** Null: nothing to tell. A cap of 0 is staff's own choice, so they hear nothing of it. */
export function alertStage({ cap, used, max, full = false, refused }: CapUse): StaffAlertStage | null {
  if (!(max > 0)) return null;
  if (full || used >= max) return 'reached';
  if (refused) return null;
  const early = earlyAt(cap, max);
  return early !== null && used >= early ? 'high' : null;
}

export const alertAction = (stage: StaffAlertStage): 'limits.high_use' | 'limits.cap_reached' =>
  stage === 'high' ? 'limits.high_use' : 'limits.cap_reached';

const amount = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** One line for the log. The hourly watch looks for `PAGE STAFF`. */
export function alertLineText({ workspaceId, stage, cap, window, used, max, refused, costUsd }: StaffAlert): string {
  const what =
    stage === 'high' ? 'high use' : refused ? 'safety cap reached: a change was refused, it would have made it' : 'safety cap reached';
  const share = Math.round((used / max) * 100);
  return (
    `PAGE STAFF: workspace ${workspaceId}: ${what}${refused ? '' : ':'} ${amount(used)} of ${amount(max)} ${WATCHED_CAPS[cap]} (${share}%, ${cap}, ${window} UTC). ` +
    `Estimated cost for us: $${costUsd.today.toFixed(2)} today, $${costUsd.month.toFixed(2)} this month.`
  );
}

/** The one key of an alert: a second one with the same key is not sent. */
export const alertKey = ({ workspaceId, cap, window, stage }: Pick<StaffAlert, 'workspaceId' | 'cap' | 'window' | 'stage'>) =>
  [workspaceId, cap, window, stage].join('|');

/** Which alerts the object sent. */
export interface AlertMarks {
  /** True the first time only, with no wait between the look and the mark. */
  claim(key: string, at: Date): boolean;
}

export class SqlAlertMarks implements AlertMarks {
  constructor(private readonly sql: SqlStorageLike) {
    sql.exec('CREATE TABLE IF NOT EXISTS madison_limit_alerts (mark TEXT PRIMARY KEY, at TEXT NOT NULL)');
  }

  claim(key: string, at: Date): boolean {
    if (this.sql.exec('SELECT mark FROM madison_limit_alerts WHERE mark = ?', key).toArray().length > 0) return false;
    this.sql.exec('INSERT INTO madison_limit_alerts (mark, at) VALUES (?, ?)', key, at.toISOString());
    // The longest window is a month.
    this.sql.exec('DELETE FROM madison_limit_alerts WHERE at < ?', new Date(at.getTime() - 40 * 86_400_000).toISOString());
    return true;
  }
}

type Meter = { cap: WatchedCap & CapName; metric: Metric; window: Window; per?: number; slack?: number };
/** A run ends a moment before its last second of the day is counted: from here on the hours are used up. */
const HOURS_SLACK = 2 / 60;
const METERS: readonly Meter[] = [
  { cap: 'modelTokensPerDay', metric: 'tokens', window: 'day' },
  { cap: 'sandboxHoursPerDay', metric: 'sandboxSeconds', window: 'day', per: 3600, slack: HOURS_SLACK },
  { cap: 'turnsPerHour', metric: 'turns', window: 'hour' },
  { cap: 'turnsPerDay', metric: 'turns', window: 'day' },
  { cap: 'jobRunsPerDay', metric: 'jobs', window: 'day' },
  { cap: 'webFetchesPerDay', metric: 'webFetches', window: 'day' },
  { cap: 'infraUsdPerMonth', metric: 'infraUsd', window: 'month' },
];
/** The windows of the caps that the object counts itself. */
const OWN_WINDOW: Window = 'day';

/** What runs that go now hold in the counters and mostly give back: it is no use yet. */
export type HeldNow = { tokens: number; sandboxSeconds: number };

/** The Durable Object's side. Nothing here throws, and nothing waits for the network: an alert never holds back or fails a message. */
export class StaffWatch {
  constructor(
    private readonly options: {
      store: CounterStore;
      marks: AlertMarks;
      /** Writes the line and the audit row. It is not waited for. */
      send(alert: StaffAlert, at: Date): void;
      failed(error: unknown): void;
    },
  ) {}

  /** Every cap that the counters know, after something was counted. */
  async look(workspaceId: string, caps: Caps, held: HeldNow, now: Date): Promise<void> {
    try {
      for (const { cap, metric, window, per = 1, slack = 0 } of METERS) {
        const holds = metric === 'tokens' ? held.tokens : metric === 'sandboxSeconds' ? held.sandboxSeconds : 0;
        const used = Math.max(0, (await this.options.store.get(workspaceId, metric, window, now)) - holds) / per;
        const max = caps[cap];
        await this.tell(workspaceId, { cap, used, max, full: slack > 0 && max > slack * 2 && used >= max - slack }, window, now);
      }
    } catch (error) {
      this.options.failed(error);
    }
  }

  /** A cap of the day that the object counts itself (what it stores and reads). */
  async own(workspaceId: string, use: CapUse, now: Date): Promise<void> {
    try {
      await this.tell(workspaceId, use, OWN_WINDOW, now);
    } catch (error) {
      this.options.failed(error);
    }
  }

  private async tell(workspaceId: string, use: CapUse, window: Window, now: Date): Promise<void> {
    const stage = alertStage(use);
    if (!stage) return;
    const { store, marks, send } = this.options;
    const costUsd = {
      today: await store.get(workspaceId, 'infraUsd', 'day', now),
      month: await store.get(workspaceId, 'infraUsd', 'month', now),
    };
    const alert = { workspaceId, stage, cap: use.cap, window: windowKey(window, now), used: use.used, max: use.max, costUsd };
    if (!marks.claim(alertKey(alert), now)) return;
    // The use can go down again (what a run held comes back): no early alert after the cap.
    if (stage === 'reached') marks.claim(alertKey({ ...alert, stage: 'high' }), now);
    send(alert, now);
  }
}
