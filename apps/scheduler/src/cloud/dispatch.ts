import { MAX_BATCH, type PlannedMessage, type SweepMessage, type SweepQueue } from './queue';
import { type SecondCheck, secondCheckStands } from '@madison/core/madison/second-check';
import type { SweepKind } from '@madison/core/madison/types';
import { dueKinds, hourStartOf, type WorkspaceSchedules } from './sweep-kinds';

/** What the dispatcher needs of a workspace: its schedules and its ad accounts. */
export interface CloudWorkspace {
  id: string;
  schedules: WorkspaceSchedules;
  /**
   * `lastCheckAt`: the start of its last hourly check; null when it had none in the last days. `second`: its last daily check read nothing and
   * noted a second try, which did not begin yet.
   */
  accounts: ReadonlyArray<{ customerId: string; enabled: boolean; lastCheckAt: Date | null; timeZone: string; second?: SecondCheck }>;
}

export interface DispatchLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface DueSweep {
  message: SweepMessage;
  lastCheckAt: Date | null;
  /** The second try of a daily check, whose hour has passed: the queue has a message of it already, or the cron missed that hour. */
  late?: boolean;
}

const isHourly = (kind: SweepKind) => kind === 'hourly';

/**
 * The messages of one hour: for each enabled ad account of a workspace, one for the hourly check that is due in that hour, and one for the
 * daily and the weekly one, which take longer and have a time of their own in the round (`planRound`). The second try of a daily check is one of
 * these too: its message has the hour of the first one in `after`, so it is of the same day.
 */
export function sweepMessages(workspaces: readonly CloudWorkspace[], hour: Date): DueSweep[] {
  return workspaces.flatMap((workspace) => {
    const kinds = dueKinds(workspace.schedules, hour);
    const parts = [kinds.filter(isHourly), kinds.filter((kind) => !isHourly(kind))].filter((part) => part.length > 0);
    return workspace.accounts
      .filter((account) => account.enabled)
      .flatMap(({ customerId, lastCheckAt, timeZone, second }) => {
        const message = { v: 1 as const, workspaceId: workspace.id, customerId, hour: hour.toISOString() };
        const messages: DueSweep[] = parts.map((part) => ({ message: { ...message, kinds: part }, lastCheckAt }));
        // From its hour on, so that a cron that missed the hour does not lose it. Not when the daily checks are off, or beside a new one.
        const comes =
          second &&
          workspace.schedules.daily !== null &&
          !kinds.includes('daily') &&
          Date.parse(second.hour) <= hour.getTime() &&
          secondCheckStands(second, { now: hour, timeZone });
        if (comes) {
          const late = Date.parse(second.hour) < hour.getTime();
          messages.push({ message: { ...message, kinds: ['daily'], after: second.of }, lastCheckAt, late });
        }
        return messages;
      });
  });
}

// The plan of a round. The consumer runs three checks at a time (`max_concurrency`, wrangler.jsonc). The round is planned for two of them, so
// that the third place is free for a first check, or for one that a person starts: these have no delay, and would wait behind all
// messages that are ready. For this each message of the round has its own delay, and only a few are ready at any moment.

const HOUR_MS = 3_600_000;
/** Between two hourly checks: one takes 15 to 20 seconds, and two run at a time. */
const HOURLY_MS = 10_000;
/** Between two daily or weekly checks, which read campaign by campaign: 60 to 90 seconds for one, two at a time. */
const DAILY_MS = 35_000;
/** The last message of the hourly checks goes this long after their hour began, or the round would run into the next one. */
export const ROUND_MS = 55 * 60_000;
/** Between two ad accounts of one workspace: they share the limit of calls that Zernio gives its login. */
const SPACE_OF_WORKSPACE_MS = 20_000;
/** So many daily checks go in an hour that the hourly ones fill: they take the free place then. */
const LEAST_DAILY = 12;
/** The daily checks of an hour go on into the hours after it, this many at most: Cloudflare holds a message back for 12 hours. */
const DAILY_HOURS = 11;
export const LONGEST_DELAY_MS = DAILY_HOURS * HOUR_MS + ROUND_MS;

interface Planned {
  message: SweepMessage;
  /** From the plan on, in ms. */
  at: number;
}

/** When each hourly check goes: in their order, one in each slot, and those of one workspace apart. */
function spreadHourly(due: readonly DueSweep[], room: number): Planned[] {
  const waiting = due.map(({ message }) => message);
  const slot = Math.min(HOURLY_MS, room / Math.max(1, due.length));
  const workspaces = new Map<string, { left: number; gap: number; from: number }>();
  for (const { workspaceId } of waiting) {
    const left = (workspaces.get(workspaceId)?.left ?? 0) + 1;
    workspaces.set(workspaceId, { left, gap: Math.min(SPACE_OF_WORKSPACE_MS, room / left), from: 0 });
  }
  const planned: Planned[] = [];
  for (let at = 0; waiting.length > 0; at += Math.max(1, slot)) {
    // Past the end every slot is free: the clamp below holds them all at the end.
    const isFree = ({ workspaceId }: SweepMessage) => at >= room || workspaces.get(workspaceId)!.from <= at + slot / 2;
    // The last moment for a workspace with many ad accounts to keep their space.
    const mustGo = ({ workspaceId }: SweepMessage) => {
      const { left, gap } = workspaces.get(workspaceId)!;
      return left > 1 && at + left * gap >= room;
    };
    const urgent = waiting.findIndex((message) => mustGo(message) && isFree(message));
    const next = urgent >= 0 ? urgent : waiting.findIndex(isFree);
    if (next < 0) continue;
    const [message] = waiting.splice(next, 1);
    const workspace = workspaces.get(message!.workspaceId)!;
    workspace.left -= 1;
    workspace.from = at + workspace.gap;
    planned.push({ message: message!, at: Math.min(room, at) });
  }
  return planned;
}

/**
 * When each daily and weekly check goes: in the time of the hour that the hourly ones leave, and of the hours after it. `before`: how many
 * of these were due in each of the hours before, the oldest first. They were planned in the same way, so the ones that still wait go first.
 */
function spreadDaily(due: readonly DueSweep[], hourly: number, before: readonly number[]): { planned: Planned[]; fits: boolean } {
  const taken = hourly * HOURLY_MS;
  const free = Math.max(LEAST_DAILY, Math.floor((ROUND_MS - taken) / DAILY_MS));
  let place = before.reduce((waiting, count) => Math.max(0, waiting + count - free), 0);
  const all = place + due.reduce((sum, { message }) => sum + message.kinds.length, 0);
  // More than the hours have place for: they share the hours, and none waits longer than Cloudflare allows.
  const inAnHour = Math.max(free, Math.ceil(all / (DAILY_HOURS + 1)));
  const space = Math.min(DAILY_MS, ROUND_MS / inAnHour);
  const begin = Math.min(taken, ROUND_MS - inAnHour * space);
  const planned = due.map(({ message }) => {
    const at = Math.floor(place / inAnHour) * HOUR_MS + begin + (place % inAnHour) * space;
    place += message.kinds.length;
    return { message, at };
  });
  return { planned, fits: all === 0 || (inAnHour === free && taken + free * DAILY_MS <= ROUND_MS) };
}

/**
 * The round, with the delay of each message from `now` on. The ad accounts that waited longest for an hourly check go first, and their
 * longer checks too, so the two checks of one ad account are not close. `fits`: false when the round needs the place of the first checks.
 */
export function planRound(
  due: readonly DueSweep[],
  { hour, now, before = [] }: { hour: Date; now: Date; before?: readonly number[] },
): { messages: PlannedMessage[]; fits: boolean } {
  const passed = now.getTime() - hour.getTime();
  const waitsSince = ({ lastCheckAt }: DueSweep) => lastCheckAt?.getTime() ?? 0;
  const inOrder = [...due].sort((a, b) => waitsSince(a) - waitsSince(b));
  const hourly = inOrder.filter(({ message }) => message.kinds.some(isHourly));
  const longer = inOrder.filter(({ message }) => !message.kinds.some(isHourly));
  // The late ones first: they take the places of their messages of an hour before, and the new checks come after both.
  const daily = spreadDaily([...longer.filter(({ late }) => late), ...longer.filter(({ late }) => !late)], hourly.length, before);
  const planned = [
    ...spreadHourly(hourly, Math.max(0, ROUND_MS - passed)),
    ...daily.planned.map(({ message, at }) => ({ message, at: Math.max(0, at - passed) })),
  ];
  return {
    messages: planned.map(({ message, at }) => ({ message, delaySeconds: Math.round(at / 1000) })),
    fits: daily.fits && hourly.length * HOURLY_MS <= ROUND_MS,
  };
}

/** How many daily and weekly checks were due in each of the hours before this one, the oldest first. */
function dailyBefore(workspaces: readonly CloudWorkspace[], hour: Date): number[] {
  const known = new Map<string, number[]>();
  const countsOf = (schedules: WorkspaceSchedules) => {
    const key = JSON.stringify(schedules);
    const counts =
      known.get(key) ??
      Array.from(
        { length: DAILY_HOURS },
        (_, index) =>
          dueKinds(schedules, new Date(hour.getTime() - (DAILY_HOURS - index) * HOUR_MS)).filter((kind) => !isHourly(kind)).length,
      );
    known.set(key, counts);
    return counts;
  };
  const sums = Array.from({ length: DAILY_HOURS }, () => 0);
  for (const { schedules, accounts } of workspaces) {
    const enabled = accounts.filter((account) => account.enabled).length;
    countsOf(schedules).forEach((count, index) => (sums[index]! += count * enabled));
  }
  return sums;
}

/** The waits before the second and the third try of the workspace read and of each batch. */
const RETRY_WAITS_MS = [1_000, 5_000];

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `work`, tried again after each wait while it throws; the last error is thrown. */
async function withRetries<T>(work: () => Promise<T>, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (const wait of RETRY_WAITS_MS) {
    try {
      return await work();
    } catch {
      await sleep(wait);
    }
  }
  return work();
}

/** Workspaces that are read together, with their own three tries. */
const PAGE = 100;
/** No page is begun after this. The run of an hourly cron may take 15 minutes at Cloudflare, and more work follows the sweeps. */
const READ_LIMIT_MS = 10 * 60_000;

/**
 * The hourly cron: puts on the queue the messages of this hour (`sweepMessages`), in batches, each with its own delay (`planRound`). The workspaces are read page by page. The list, each page and each batch get three tries. A batch
 * the queue still refuses is logged and the next one goes: its accounts miss this hour (a daily or weekly sweep due in it too, until
 * its next day or week), and are the first ones of the next. So does a page that still cannot be read, and what is left at the time
 * limit: then it throws at the end, so the cron's run shows as failed. Returns how many messages went and how many did not.
 */
export async function dispatchSweeps({
  listIds,
  readPage,
  queue,
  now,
  logger,
  sleep = realSleep,
  clock = Date.now,
}: {
  /** The ids of the workspaces that work now. */
  listIds: () => Promise<readonly string[]>;
  /** The schedules and the ad accounts of these workspaces. */
  readPage: (ids: readonly string[]) => Promise<readonly CloudWorkspace[]>;
  queue: SweepQueue;
  now: Date;
  logger: DispatchLogger;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
}): Promise<{ sent: number; failed: number }> {
  const hour = hourStartOf(now);
  const startedAt = clock();
  const ids = await withRetries(listIds, sleep);
  const due: DueSweep[] = [];
  const before = Array.from({ length: DAILY_HOURS }, () => 0);
  let unread = 0;
  let problem: unknown = null;
  for (let first = 0; first < ids.length; first += PAGE) {
    if (clock() >= startedAt + READ_LIMIT_MS) {
      unread += ids.length - first;
      problem ??= new Error('The time for the read of the workspaces is over');
      break;
    }
    const page = ids.slice(first, first + PAGE);
    try {
      const workspaces = await withRetries(() => readPage(page), sleep);
      due.push(...sweepMessages(workspaces, hour));
      dailyBefore(workspaces, hour).forEach((count, index) => (before[index]! += count));
    } catch (error) {
      unread += page.length;
      problem ??= error;
      logger.error('A page of workspaces was not read', {
        hour: hour.toISOString(),
        workspaceIds: page,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const { messages: round, fits } = planRound(due, { hour, now: new Date(now.getTime() + clock() - startedAt), before });
  let sent = 0;
  let failed = 0;
  for (let start = 0; start < round.length; start += MAX_BATCH) {
    const batch = round.slice(start, start + MAX_BATCH);
    try {
      await withRetries(() => queue.sendBatch(batch), sleep);
      sent += batch.length;
    } catch (error) {
      failed += batch.length;
      logger.error('Sweep messages not queued', {
        hour: hour.toISOString(),
        messages: batch.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const hourly = due.filter(({ message }) => message.kinds.some(isHourly));
  if (!fits)
    logger.warn('The hour is too short for the round: first checks can wait, and the next round begins with the longest wait', {
      hour: hour.toISOString(),
      hourly: hourly.length,
      daily: due.length - hourly.length,
    });
  // Had a check before, and none for more than an hour and a half: the round before did not reach them, or their checks fail to start.
  const late = hourly.filter(({ lastCheckAt }) => lastCheckAt && now.getTime() - lastCheckAt.getTime() > LATE_ACCOUNT_MS).length;
  logger.info('Sweeps queued', {
    hour: hour.toISOString(),
    sent,
    failed,
    late,
    minutes: Math.round(Math.max(0, ...round.map(({ delaySeconds }) => delaySeconds)) / 60),
  });
  if (unread > 0) {
    logger.error('Workspaces without a check in this hour: they could not be read', { hour: hour.toISOString(), workspaces: unread });
    throw problem;
  }
  return { sent, failed };
}

const LATE_ACCOUNT_MS = 90 * 60_000;
