import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { momentText } from '../../limits/retry-time';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import type { MadisonPlatform } from '../config';
import { nextSweepByHand } from '../repositories/ended-sweeps';
import { giveSweepOrderBack, orderKey, readSweepOrders, sweepTurn, takeSweepOrder } from '../repositories/sweep-orders';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { loginNeeded } from '../setup/contract';
import { readModelLogin } from '../setup/read-setup';
import { requireModel } from './require-model';
import type { SweepKind } from '../types';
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
}
type SendOrders = (orders: readonly SweepOrder[]) => Promise<void>;

let send: SendOrders | null = null;
/** For the cloud's entry point only, with the Worker's queue binding. */
export function setCloudSweepQueue(queue: SendOrders | null): void {
  send = queue;
}

const HOUR_MS = 3_600_000;
const KIND: Record<SweepKind, string> = { hourly: 'hourly', daily: 'daily', weekly: 'weekly' };
const notNow = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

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
  if (!send)
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'No check can start by hand right now. The next one runs by itself.',
    });
  const accounts = (activeCompanyConfig().accounts ?? []).filter((account) => !platform || account.platform === platform);
  if (accounts.length === 0) throw notNow('Choose an ad account first.');
  const on = accounts.filter(({ enabled }) => enabled !== false);
  if (on.length === 0) throw notNow('No ad account is switched on.');
  // The consumer drops the order of a workspace that staff stopped: the person hears it here.
  await requireActiveWorkspace();
  // The daily and the weekly check end in Madison's review, which the workspace's own model writes.
  const workspaceId = activeWorkspaceId();
  if (kind !== 'hourly') {
    await requireModel({ workspaceId });
    if (loginNeeded(await readModelLogin())) throw notNow(`The ${KIND[kind]} check needs the API key of your model. Add it in Settings.`);
  }

  const db = getDb();
  const orders = await readSweepOrders(db, workspaceId);
  const free: Array<{ customerId: string; platform: MadisonPlatform; since: Date; order: string }> = [];
  const known: Array<{ platform: MadisonPlatform; since: Date }> = [];
  const full: Date[] = [];
  for (const { customerId, platform: of } of on) {
    const { latest } = await findLatestSweepsPerKind(db, { workspaceId, customerId });
    const turn = sweepTurn({ last: latest[kind], order: orders[orderKey(kind, customerId)], now });
    if (turn.state !== 'free') {
      known.push({ platform: of, since: turn.since });
      continue;
    }
    const next = await nextSweepByHand(db, { workspaceId, customerId, kind, now });
    if (next) full.push(next);
    else free.push({ customerId, platform: of, since: turn.since, order: turn.order });
  }
  if (free.length === 0) {
    if (known.length > 0) return firstOf(known);
    throw notNow(
      `The ${KIND[kind]} check ran at least twice in the last 20 hours. You can start one again at ${momentText(full.sort((a, b) => a.getTime() - b.getTime())[0] ?? now)}, if no planned one runs before then.`,
    );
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
