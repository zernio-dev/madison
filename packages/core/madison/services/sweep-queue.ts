import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { reportError } from '@madison/errors';
import { getDb } from '@madison/core/db';
import { momentText } from '@madison/errors/paused';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import { MADISON_PLATFORM_LABELS, type MadisonPlatform } from '../config';
import { nextSweepByHand } from '../repositories/ended-sweeps';
import {
  earlyOrder,
  firstCheckKey,
  firstDailyKey,
  giveSweepOrderBack,
  moveSweepOrder,
  orderKey,
  readSweepOrders,
  sweepTurn,
  takeSweepOrder,
} from '../repositories/sweep-orders';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { loginNeeded } from '../setup/contract';
import { readModelState } from '../setup/model-state';
import { nextRunsNow } from '../setup/next-runs';
import { readModelLogin } from '../setup/read-setup';
import type { CheckRefusal } from './check-refusal';
import { takeFirstDaily } from './first-daily';
import { requireModel } from './require-model';
import type { MadisonDb, SweepKind } from '../types';
import { requireActiveWorkspace } from '../workspace-active';

// A check that a person starts in the cloud. There is no scheduler to ask, as a self-hosted install has: the check goes on the queue
// that the hourly cron fills too (apps/scheduler/src/cloud), one order per ad account. The queue's consumer runs each kind once an
// hour and counts it by the caps; what it would refuse is said here, to the person, before anything is queued.

/** One order, in the shape that the consumer checks (apps/scheduler/src/cloud/queue.ts › sweepMessageSchema). */
export interface SweepOrder {
  v: 1;
  workspaceId: string;
  customerId: string;
  /** The start of the UTC hour that the check counts in. */
  hour: string;
  kinds: SweepKind[];
  /** Only a check that started from then on is the one of this order. Absent: one of the hour is. */
  after?: string;
  /** The first daily check of an ad account, before its planned time: it lets the other checks go first (consume.ts). */
  early?: true;
}
type SendOrders = (orders: readonly SweepOrder[]) => Promise<void>;

let send: SendOrders | null = null;
/** For the cloud's entry point only, with the Worker's queue binding. */
export function setCloudSweepQueue(queue: SendOrders | null): void {
  send = queue;
}

const HOUR_MS = 3_600_000;
const KIND: Record<SweepKind, string> = { hourly: 'hourly', daily: 'daily', weekly: 'weekly' };
const notNow = (message: string, reason?: CheckRefusal) =>
  new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message, ...(reason && { details: { reason } }) });

/** What a person can do while no check is planned. */
const byHandAt = (places: Date[]): string => {
  const [first] = [...places].sort((a, b) => a.getTime() - b.getTime());
  return first ? ` You can start one again at ${momentText(first)}.` : '';
};

/** For a check of every ad account, or of those of `platform`, when nobody chose one. */
export const noAccountToCheck = (platform?: MadisonPlatform): ApiError =>
  notNow(`Madison has no ${platform ? MADISON_PLATFORM_LABELS[platform] : 'ad'} account to check. Choose one.`, 'no-account');

/** The planned one is the only promise that is always true: with none (the schedule is off) nothing is said. */
function nextByItself(kind: SweepKind, now: Date): string {
  const at = nextRunsNow(now)[kind];
  return at ? ` The next one starts by itself at ${momentText(new Date(at))}.` : '';
}

/** The runs that a page waits for: on each platform the one that started at `since` or later. */
export interface SweepsToWaitFor {
  since: Partial<Record<MadisonPlatform, string>>;
}
export const firstOf = (runs: ReadonlyArray<{ platform: MadisonPlatform; since: Date }>): SweepsToWaitFor => ({
  since: Object.fromEntries(
    [...runs].sort((a, b) => b.since.getTime() - a.since.getTime()).map(({ platform, since }) => [platform, since.toISOString()]),
  ),
});

/**
 * Puts the check on the queue, and answers which runs the page waits for: those that these orders start. A check that runs or waits already,
 * or that ended in this hour, gets no second order: it is the answer itself. So a press never starts more than the queue would run, and
 * the person always sees the end of a check.
 */
export async function queueSweep({
  kind,
  platform,
  now = new Date(),
}: {
  kind: SweepKind;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<SweepsToWaitFor> {
  const accounts = (activeCompanyConfig().accounts ?? []).filter((account) => !platform || account.platform === platform);
  if (accounts.length === 0) throw noAccountToCheck(platform);
  const on = accounts.filter(({ enabled }) => enabled !== false);
  if (on.length === 0)
    throw notNow(
      platform
        ? `Your ${MADISON_PLATFORM_LABELS[platform]} account is switched off in Madison.`
        : 'All your ad accounts are switched off in Madison.',
      'off',
    );
  if (!send)
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: reportError({
        where: 'run a check by hand',
        error: 'no queue is bound',
        text: `Madison could not start this check. This is on our side.${nextByItself(kind, now)}`,
        log: (line) => logger.error(line),
      }).text,
    });
  // The consumer drops the order of a workspace that staff stopped: the person hears it here.
  await requireActiveWorkspace();
  // The daily and the weekly check end in Madison's review, which the workspace's own model writes.
  const workspaceId = activeWorkspaceId();
  if (kind !== 'hourly') {
    await requireModel({ workspaceId });
    if (loginNeeded(await readModelLogin()))
      throw notNow(`The ${KIND[kind]} check needs an AI key: Madison writes a review with it.`, 'no-key');
  }

  const db = getDb();
  const orders = await readSweepOrders(db, workspaceId);
  const free: Array<{ customerId: string; platform: MadisonPlatform; since: Date; order: string }> = [];
  const places: Date[] = [];
  const known: Array<{ platform: MadisonPlatform; since: Date }> = [];
  for (const { customerId, platform: of } of on) {
    const { latest } = await findLatestSweepsPerKind(db, { workspaceId, customerId });
    const turn = sweepTurn({ last: latest[kind], order: orders[orderKey(kind, customerId)], now });
    if (turn.state !== 'free') {
      known.push({ platform: of, since: turn.since });
      continue;
    }
    const place = await nextSweepByHand(db, { workspaceId, customerId, kind, now });
    if (place) {
      places.push(place);
      continue;
    }
    free.push({ customerId, platform: of, since: turn.since, order: turn.order });
  }
  if (free.length === 0) {
    if (known.length > 0) return firstOf(known);
    throw notNow(`This check ran twice in the last 20 hours.${nextByItself(kind, now) || byHandAt(places)}`, 'ran-enough');
  }
  const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const taken: typeof free = [];
  try {
    for (const account of free)
      if (await takeSweepOrder(db, { workspaceId, key: orderKey(kind, account.customerId), order: account.order })) taken.push(account);
    // Another press was first: its order is the one that waits.
    if (taken.length === 0) return firstOf(free);
    await send(taken.map(({ customerId }) => ({ v: 1, workspaceId, customerId, hour: hour.toISOString(), kinds: [kind] })));
  } catch (error) {
    // Nothing is on the queue: another press may try again. The first error is the one to tell.
    for (const { customerId } of taken)
      await giveSweepOrderBack(db, { workspaceId, key: orderKey(kind, customerId) }).catch(() => undefined);
    throw error;
  }
  return firstOf(taken);
}

/**
 * The first hourly check that reads the alerts which Madison just made on an ad account. A check that ran in this hour did not see them, so
 * this order asks for one more: once a day for each ad account, whatever the number of presses and logins. An order that still waits
 * reads the new alerts itself.
 */
export async function queueFirstCheck({
  platform,
  customerId,
  now = new Date(),
}: {
  platform: MadisonPlatform;
  customerId: string;
  now?: Date;
}): Promise<void> {
  const db = getDb();
  const workspaceId = activeWorkspaceId();
  const { latest } = await findLatestSweepsPerKind(db, { workspaceId, customerId });
  const last = latest.hourly;
  const turn = sweepTurn({ last, order: (await readSweepOrders(db, workspaceId))[orderKey('hourly', customerId)], now });
  if (turn.state !== 'ended' && last?.status !== 'running') return void (await queueSweep({ kind: 'hourly', platform, now }));
  if (!send) return;
  await requireActiveWorkspace();
  const key = firstCheckKey(customerId);
  if (!(await takeSweepOrder(db, { workspaceId, key, order: now.toISOString().slice(0, 10) }))) return;
  const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS).toISOString();
  try {
    await send([{ v: 1, workspaceId, customerId, hour, kinds: ['hourly'], after: now.toISOString() }]);
  } catch (error) {
    await giveSweepOrderBack(db, { workspaceId, key }).catch(() => undefined);
    throw error;
  }
}

/** Whether staff stopped the workspace, or all of Madison. A status that cannot be read is an error. */
const isStopped = (settings: Record<string, string | undefined>): Promise<boolean> =>
  requireActiveWorkspace(settings).then(
    () => false,
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 403) return true;
      throw error;
    },
  );

/**
 * Puts the first daily check of a new ad account on the queue, once, when it may start now (first-daily.ts). True: this call did it.
 * With an error of the queue the next hourly check asks again.
 */
export async function queueFirstDaily(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    hasNumbers,
    now = new Date(),
    settings = process.env,
  }: {
    workspaceId: string;
    customerId: string;
    hasNumbers: () => Promise<boolean>;
    now?: Date;
    settings?: Record<string, string | undefined>;
  },
): Promise<boolean> {
  if (!send) return false;
  const mayStart = async () => (await readModelState(db, workspaceId, { settings })) === 'ready' && !(await isStopped(settings));
  if (!(await takeFirstDaily(db, { workspaceId, customerId, now, mayStart, hasNumbers }))) return false;
  const key = orderKey('daily', customerId);
  let taken = false;
  try {
    const turn = sweepTurn({ last: undefined, order: (await readSweepOrders(db, workspaceId))[key], now });
    const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS).toISOString();
    taken = turn.state === 'free' && (await takeSweepOrder(db, { workspaceId, key, order: earlyOrder(hour) }));
    // A person started the daily check: that one is the first.
    if (!taken) return false;
    await send([{ v: 1, workspaceId, customerId, hour, kinds: ['daily'], early: true }]);
    return true;
  } catch (error) {
    if (taken) await giveSweepOrderBack(db, { workspaceId, key }).catch(() => undefined);
    await moveSweepOrder(db, { workspaceId, key: firstDailyKey(customerId), from: 'ordered', to: 'waits' }).catch(() => undefined);
    throw error;
  }
}
