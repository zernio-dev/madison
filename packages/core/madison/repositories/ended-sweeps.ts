import { and, count, desc, eq, gte, ne, or, type SQL, sql } from 'drizzle-orm';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import type { SecondCheck } from '../second-check';
import type { MadisonDb, MadisonQueries, SweepKind } from '../types';

/**
 * A daily or weekly sweep reads campaign by campaign, for minutes, and in the cloud all workspaces wait for one queue. So each kind
 * runs a set number of times in this window on one ad account, whatever changes its hour. A person gets one place less than the queue
 * gives, so a planned sweep has its place, also when the one before waited for hours for its turn. With an hour that moved it can have
 * none yet: then it waits in the queue until one opens.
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
export async function countEndedSweeps(db: MadisonQueries, { since, ...sweeps }: SweepsOf & { since: Date }): Promise<number> {
  const [row] = await db.select({ total: count() }).from(madisonSweeps).where(endedSince(sweeps, since));
  return row?.total ?? 0;
}

const noteOfSecond = sql<SecondCheck | null>`${madisonSweeps.summary} -> 'second'`;

/** The second try that the only ended daily sweep since `since` noted; null when it noted none, or when there are more: then the second one ran. */
export async function findSecondCheck(db: MadisonDb, { since, ...sweeps }: SweepsOf & { since: Date }): Promise<SecondCheck | null> {
  const rows = await db.select({ second: noteOfSecond }).from(madisonSweeps).where(endedSince(sweeps, since)).limit(2);
  return rows.length === 1 ? rows[0]!.second : null;
}

/**
 * The second tries of a workspace that still have to go, by ad account. Any later daily sweep of the account ends the note, also one that runs or
 * died: its message comes again by itself.
 */
export async function listSecondChecks(
  db: MadisonDb,
  { workspaceId, now }: { workspaceId: string; now: Date },
): Promise<Map<string, SecondCheck>> {
  const rows = await db
    .select({ customerId: madisonSweeps.customerId, second: noteOfSecond })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.kind, 'daily'),
        gte(madisonSweeps.startedAt, new Date(now.getTime() - 24 * HOUR_MS)),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt));
  const seen = new Set<string>();
  const found = new Map<string, SecondCheck>();
  for (const { customerId, second } of rows) {
    if (!seen.has(customerId) && second) found.set(customerId, second);
    seen.add(customerId);
  }
  return found;
}

/** The starts of the last `most` sweeps of the kind in the window, last first. */
async function lastStarts(
  db: MadisonDb,
  { now, most, onlyOf, ...sweeps }: SweepsOf & { now: Date; most: number; onlyOf?: SQL },
): Promise<number[]> {
  const rows = await db
    .select({ startedAt: madisonSweeps.startedAt })
    .from(madisonSweeps)
    .where(and(endedSince(sweeps, new Date(now.getTime() - WINDOW_MS)), onlyOf))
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
  // A daily check that noted a second try read nothing: the two count as one.
  const starts = await lastStarts(db, { ...input, most: MOST_BY_HAND, onlyOf: sql`${noteOfSecond} is null` });
  const [last, first] = [starts[0], starts[MOST_BY_HAND - 1]];
  if (last === undefined || first === undefined) return null;
  // Not in the hour of the last one either: the queue runs a kind once in an hour.
  return new Date(Math.max(placeAfter(first), (Math.floor(last / HOUR_MS) + 1) * HOUR_MS));
}
