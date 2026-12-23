import { and, count, desc, eq, gte, ne, or, sql } from 'drizzle-orm';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import type { MadisonDb, SweepKind } from '../types';

/**
 * A daily or weekly sweep reads campaign by campaign, for minutes, and in the cloud all workspaces wait for one queue. So each kind
 * runs a set number of times in this window on one ad account, whatever changes its hour. A person gets one place less than the queue
 * gives, and the window is shorter than the shortest day between two planned sweeps (23 hours), so a planned sweep has its place. With
 * an hour that moved it can have none yet: then it waits in the queue until one opens.
 */
const HOUR_MS = 3_600_000;
const WINDOW_MS = 20 * HOUR_MS;
const MOST_IN_WINDOW = 3;
const MOST_BY_HAND = MOST_IN_WINDOW - 1;

interface SweepsOf {
  workspaceId: string;
  customerId: string;
  kind: SweepKind;
}

const endedSince = ({ workspaceId, customerId, kind }: SweepsOf, since: Date) =>
  and(
    eq(madisonSweeps.workspaceId, workspaceId),
    eq(madisonSweeps.customerId, customerId),
    eq(madisonSweeps.kind, kind),
    gte(madisonSweeps.startedAt, since),
    ne(madisonSweeps.status, 'running'),
    or(ne(madisonSweeps.status, 'failed'), sql`coalesce(${madisonSweeps.error}, '') not like 'abandoned:%'`),
  );

/**
 * The sweeps of the kind on the account that started since `since` and ended, well or not. A sweep that ran and failed
 * counts: running it again would write its failure again and could confirm findings a sweep early. A sweep that is still
 * running does not count, and nor does one that died and was closed as `abandoned`, so the message runs it again.
 */
export async function countEndedSweeps(db: MadisonDb, { since, ...sweeps }: SweepsOf & { since: Date }): Promise<number> {
  const [row] = await db.select({ total: count() }).from(madisonSweeps).where(endedSince(sweeps, since));
  return row?.total ?? 0;
}

/** The starts of the last `most` sweeps of the kind in the window, last first. */
async function lastStarts(db: MadisonDb, { now, most, ...sweeps }: SweepsOf & { now: Date; most: number }): Promise<number[]> {
  const rows = await db
    .select({ startedAt: madisonSweeps.startedAt })
    .from(madisonSweeps)
    .where(endedSince(sweeps, new Date(now.getTime() - WINDOW_MS)))
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(most);
  return rows.map(({ startedAt }) => startedAt.getTime());
}
/** A minute more: a message names the minute, and at its start the sweep still counts. */
const placeAfter = (start: number): number => start + WINDOW_MS + 60_000;

/** When the queue has a place for one more sweep of the kind on the account; null: now. An hourly sweep has no such limit. */
export async function nextSweepPlace(db: MadisonDb, input: SweepsOf & { now: Date }): Promise<Date | null> {
  if (input.kind === 'hourly') return null;
  const first = (await lastStarts(db, { ...input, most: MOST_IN_WINDOW }))[MOST_IN_WINDOW - 1];
  return first === undefined ? null : new Date(placeAfter(first));
}

/** When a person can start a sweep of the kind on the account again, if no planned one runs before; null: now. */
export async function nextSweepByHand(db: MadisonDb, input: SweepsOf & { now: Date }): Promise<Date | null> {
  if (input.kind === 'hourly') return null;
  const starts = await lastStarts(db, { ...input, most: MOST_BY_HAND });
  const [last, first] = [starts[0], starts[MOST_BY_HAND - 1]];
  if (last === undefined || first === undefined) return null;
  // Not in the hour of the last one either: the queue runs a kind once in an hour.
  return new Date(Math.max(placeAfter(first), (Math.floor(last / HOUR_MS) + 1) * HOUR_MS));
}
