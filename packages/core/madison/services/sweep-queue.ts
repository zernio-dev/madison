import { and, eq, sql } from 'drizzle-orm';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { getDb } from '@madison/core/db';
import { momentText } from '../../limits/retry-time';
import { activeCompanyConfig, activeWorkspaceId } from '../active-workspace';
import type { MadisonPlatform } from '../config';
import { nextSweepByHand } from '../repositories/ended-sweeps';
import { findLatestSweepsPerKind } from '../repositories/sweeps.repository';
import { madisonState } from '../../db/schema/madison-state';
import { loginNeeded } from '../setup/contract';
import { readModelLogin } from '../setup/read-setup';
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

/** The row of `madison_state` with the last order of each kind and ad account (`hourly:123` → its hour). No ad account has this id. */
const ORDERS = 'install:check-orders';
const orders = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;

/**
 * Takes the one order of this kind, ad account and hour: false when it is taken. One statement, so ten presses at once put one order on the
 * queue, which every workspace shares.
 */
async function takeOrder(workspaceId: string, key: string, hour: string): Promise<boolean> {
  const taken = await getDb()
    .insert(madisonState)
    .values({ workspaceId, customerId: ORDERS, pendingFindings: { [key]: hour } })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: { pendingFindings: sql`${orders} || ${JSON.stringify({ [key]: hour })}::jsonb`, updatedAt: new Date() },
      setWhere: sql`${orders}->>${key} is distinct from ${hour}`,
    })
    .returning({ id: madisonState.customerId });
  return taken.length > 0;
}
const giveOrderBack = (workspaceId: string, key: string) =>
  getDb()
    .update(madisonState)
    .set({ pendingFindings: sql`${orders} - ${key}::text` })
    .where(and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, ORDERS)));

/**
 * Puts the check on the queue. `queuedAt`: the runs that these orders start begin after it, and `platforms` are the ones that got an
 * order, so a page can wait for those runs.
 */
export async function queueSweep({
  kind,
  platform,
  now = new Date(),
}: {
  kind: SweepKind;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<{ queuedAt: string; platforms: MadisonPlatform[] }> {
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
  if (kind !== 'hourly' && loginNeeded(await readModelLogin()))
    throw notNow(`The ${KIND[kind]} check needs the API key of your model. Add it in Settings.`);

  const workspaceId = activeWorkspaceId();
  const hour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const free: Array<{ customerId: string; platform: MadisonPlatform }> = [];
  let running = false;
  const ran: Date[] = [];
  const full: Date[] = [];
  for (const { customerId, platform: of } of on) {
    const { latest } = await findLatestSweepsPerKind(getDb(), { workspaceId, customerId });
    const last = latest[kind];
    if (last?.status === 'running') running = true;
    else {
      const next = await nextSweepByHand(getDb(), { workspaceId, customerId, kind, now });
      if (next) full.push(next);
      // The consumer runs a kind once in an hour, and would drop this order without a word.
      // One that died does not count there (ended-sweeps.ts).
      else if (last && last.startedAt.getTime() >= hour && !last.error?.startsWith('abandoned:')) ran.push(last.startedAt);
      else free.push({ customerId, platform: of });
    }
  }
  if (free.length === 0) {
    if (running) throw notNow(`The ${KIND[kind]} check is already running.`);
    if (full.length > 0 && ran.length === 0)
      throw notNow(
        `The ${KIND[kind]} check ran at least twice in the last 20 hours. You can start one again at ${momentText(full.sort((a, b) => a.getTime() - b.getTime())[0] ?? now)}, if no planned one runs before then.`,
      );
    throw notNow(
      `The ${KIND[kind]} check ran at ${momentText(ran.sort((a, b) => b.getTime() - a.getTime())[0] ?? now)}. The next one can start at ${momentText(new Date(hour + HOUR_MS))}.`,
    );
  }
  const at = new Date(hour).toISOString();
  const taken: typeof free = [];
  try {
    for (const account of free) if (await takeOrder(workspaceId, `${kind}:${account.customerId}`, at)) taken.push(account);
    if (taken.length === 0) throw notNow(`The ${KIND[kind]} check already waits for its turn.`);
    await send(taken.map(({ customerId }) => ({ v: 1, workspaceId, customerId, hour: at, kinds: [kind] })));
  } catch (error) {
    // Nothing is on the queue: another press may try again. The first error is the one to tell.
    for (const { customerId } of taken) await giveOrderBack(workspaceId, `${kind}:${customerId}`).catch(() => undefined);
    throw error;
  }
  return { queuedAt: now.toISOString(), platforms: [...new Set(taken.map(({ platform: of }) => of))] };
}
