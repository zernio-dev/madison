import { and, eq, gt, gte, or, sql } from 'drizzle-orm';
import { madisonState } from '../../db/schema/madison-state';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import { SETUP_DONE } from '../setup/setup-done';
import type { MadisonDb, SweepKind, SweepRow } from '../types';

// The checks that a person ordered in the cloud, and what one kind of check does on one ad account now. The queue has no list to read:
// an order is taken here before it goes on the queue (services/sweep-queue.ts), so a page can say that the check waits for its turn.

const HOUR_MS = 3_600_000;
/** An order of the hour before still waits this long into the next hour. A queue later than that is rare: a press then orders once more. */
const ORDER_WAITS_ON_MS = 15 * 60_000;

/** The row of `madison_state` with the last order of each kind and ad account (`hourly:123` → its hour). No ad account has this id. */
const ORDERS = 'install:check-orders';
const orders = sql`coalesce(${madisonState.pendingFindings}, '{}'::jsonb)`;
const rowOf = (workspaceId: string) => and(eq(madisonState.workspaceId, workspaceId), eq(madisonState.customerId, ORDERS));
export const orderKey = (kind: SweepKind, customerId: string): string => `${kind}:${customerId}`;
/** The day of the one check a day that runs although one ran in the same hour: the ad account just got its alerts. */
export const firstCheckKey = (customerId: string): string => `first:${customerId}`;

export async function readSweepOrders(db: MadisonDb, workspaceId: string): Promise<Record<string, unknown>> {
  const [row] = await db.select({ orders: madisonState.pendingFindings }).from(madisonState).where(rowOf(workspaceId));
  return (row?.orders ?? {}) as Record<string, unknown>;
}

/**
 * Takes one order: false when it is taken. One statement, so ten presses at once put one order on the queue, which every workspace
 * shares.
 */
export async function takeSweepOrder(db: MadisonDb, { workspaceId, key, order }: { workspaceId: string; key: string; order: string }) {
  const taken = await db
    .insert(madisonState)
    .values({ workspaceId, customerId: ORDERS, pendingFindings: { [key]: order } })
    .onConflictDoUpdate({
      target: [madisonState.workspaceId, madisonState.customerId],
      set: { pendingFindings: sql`${orders} || ${JSON.stringify({ [key]: order })}::jsonb`, updatedAt: new Date() },
      setWhere: sql`${orders}->>${key} is distinct from ${order}`,
    })
    .returning({ id: madisonState.customerId });
  return taken.length > 0;
}

/** The orders of one hour that the queue dropped: they wait no more. An order of another hour stays. */
export async function dropSweepOrders(
  db: MadisonDb,
  { workspaceId, customerId, kinds, hour }: { workspaceId: string; customerId: string; kinds: readonly SweepKind[]; hour: string },
): Promise<void> {
  for (const key of kinds.map((kind) => orderKey(kind, customerId)))
    await db
      .update(madisonState)
      .set({ pendingFindings: sql`${orders} - ${key}::text` })
      .where(and(rowOf(workspaceId), sql`starts_with(${orders}->>${key}, ${hour})`));
}

/** The set-up ends with a first check. A self-hosted scheduler needs a moment to start it: for this long the page says that it runs. */
const FIRST_CHECK_STARTS_MS = 60_000;

/**
 * The first hourly checks of an install whose set-up has just ended, as orders: a self-hosted one keeps none. Its scheduler checks one ad
 * account after the other, so the next one waits for as long as the one before it runs, and has a moment to start after that.
 */
export async function readFirstOrders(
  db: MadisonDb,
  { workspaceId, customerIds, now }: { workspaceId: string; customerIds: readonly string[]; now: Date },
): Promise<Record<string, unknown>> {
  const [done] = await db
    .select({ at: madisonState.createdAt })
    .from(madisonState)
    .where(
      and(
        eq(madisonState.workspaceId, workspaceId),
        eq(madisonState.customerId, SETUP_DONE),
        gt(madisonState.createdAt, new Date(now.getTime() - HOUR_MS)),
      ),
    );
  if (!done) return {};
  const justNow = new Date(now.getTime() - FIRST_CHECK_STARTS_MS);
  if (done.at <= justNow) {
    const [before] = await db
      .select({ id: madisonSweeps.id })
      .from(madisonSweeps)
      .where(
        and(
          eq(madisonSweeps.workspaceId, workspaceId),
          eq(madisonSweeps.kind, 'hourly'),
          gte(madisonSweeps.startedAt, done.at),
          or(eq(madisonSweeps.status, 'running'), gt(madisonSweeps.finishedAt, justNow)),
        ),
      )
      .limit(1);
    if (!before) return {};
  }
  const hour = new Date(Math.floor(done.at.getTime() / HOUR_MS) * HOUR_MS).toISOString();
  return Object.fromEntries(customerIds.map((customerId) => [orderKey('hourly', customerId), hour]));
}

export async function giveSweepOrderBack(db: MadisonDb, { workspaceId, key }: { workspaceId: string; key: string }): Promise<void> {
  await db
    .update(madisonState)
    .set({ pendingFindings: sql`${orders} - ${key}::text` })
    .where(rowOf(workspaceId));
}

/** It died, and was closed later: it counts as no run (ended-sweeps.ts). */
const sweepDied = ({ error }: Pick<SweepRow, 'error'>): boolean => error?.startsWith('abandoned:') ?? false;

/**
 * What a kind of check does on one ad account now. `busy`: it runs, or its order waits on the queue. `ended`: it ended, and started in this
 * hour, so the queue runs no second one. `free`: `order` is the one to take. `since`: that run, or the one of that order, starts then or later.
 */
export type SweepTurn = { state: 'busy' | 'ended'; since: Date } | { state: 'free'; since: Date; order: string };

export function sweepTurn({
  last,
  order,
  now,
}: {
  last: Pick<SweepRow, 'status' | 'startedAt' | 'error'> | undefined;
  /** What `readSweepOrders` has for the kind and the account. */
  order: unknown;
  now: Date;
}): SweepTurn {
  if (last?.status === 'running') return { state: 'busy', since: last.startedAt };
  const hour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const died = last !== undefined && sweepDied(last);
  if (last && !died && last.startedAt.getTime() >= hour) return { state: 'ended', since: last.startedAt };
  // The order that waits: its hour, and after a run that died in that hour the start of it too, so that one more can be ordered.
  const orderOf = (start: number): string => {
    const at = new Date(start).toISOString();
    return died && last.startedAt.getTime() >= start ? `${at} after ${last.startedAt.toISOString()}` : at;
  };
  const starts = now.getTime() - hour < ORDER_WAITS_ON_MS ? [hour, hour - HOUR_MS] : [hour];
  const waits = starts.find((start) => order === orderOf(start) && (died || !last || last.startedAt.getTime() < start));
  const from = waits ?? hour;
  const since = new Date(died ? Math.max(from, last.startedAt.getTime() + 1) : from);
  return waits === undefined ? { state: 'free', since, order: orderOf(hour) } : { state: 'busy', since };
}
