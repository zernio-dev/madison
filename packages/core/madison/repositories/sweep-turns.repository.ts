import { createHash } from 'node:crypto';
import { and, count, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { databaseIdWith } from '../../api/database-id';
import { madisonSweeps } from '../../db/schema/madison-sweeps';
import type { SecondCheck } from '../second-check';
import type { MadisonDb, SweepKind, SweepRow, SweepTrigger } from '../types';
import { countEndedSweeps } from './ended-sweeps';

// The turn of one queue message on one ad account, in a hosted Madison, where several messages run at the same time. A self-hosted
// scheduler runs its sweeps one after the other and takes only the lock of the kind (`insertRunningSweep`).

/** The message that a sweep runs for. */
export interface SweepTurn {
  messageId: string;
  /** The queue gives the message once more: a running row of its own is of a run that was cut off, or that must not go on. */
  again: boolean;
  /** A sweep of the kind that started from then on and ended is the one of this message. */
  since: Date;
  /** The planned check of its hour, and not an order of a person: a daily one that reads nothing may note a second try. */
  planned?: boolean;
  /** This is the second try of a daily check: the first one has ended since `since`. */
  second?: SecondCheck;
}

export type TakenTurn = {
  /** Sweeps of other messages that never finished, closed now, and the last one of this message with `gave-up`. */
  died: Array<Pick<SweepRow, 'id' | 'kind' | 'error'>>;
} & ({ state: 'taken'; sweepId: string } | { state: 'busy'; runningId: string | null } | { state: 'ended' } | { state: 'gave-up' });

const CAME_AGAIN = 'abandoned: its message came again';
/** Runs of one message for one kind. One more would lose its process too, and with it the other messages there. */
const MOST_RUNS = 3;

/** Ten characters in the id of each row of the message (`databaseIdWith`): so its next delivery knows its own row. */
const ownerOf = (messageId: string): string => createHash('sha256').update(messageId).digest('hex').slice(0, 10);
const isOf = (sweepId: string, owner: string): boolean => sweepId.slice(8, 18) === owner;

/**
 * Takes the ad account for one sweep of the message, in one transaction. Only one sweep runs on an ad account at a time, whatever its
 * kind. `busy`: another one runs, and the message comes again. `ended`: another message ran the kind meanwhile. `gave-up`: `MOST_RUNS` runs of
 * the message for the kind were cut off. A row of the message
 * itself is closed and gives its place (`again`), and so does one that is older than any run can be (`olderThan`). Whoever still
 * works for a closed row writes nothing more (`whileSweepRuns`).
 */
export async function takeSweepTurn(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    kind,
    trigger,
    now,
    olderThan,
    turn,
  }: {
    workspaceId: string;
    customerId: string;
    kind: SweepKind;
    trigger: SweepTrigger;
    now: Date;
    olderThan: Date;
    turn: SweepTurn;
  },
): Promise<TakenTurn> {
  const owner = ownerOf(turn.messageId);
  return db.transaction(async (tx) => {
    // The unique index holds one kind only. Two messages for one ad account in the same moment: one of them comes again.
    const { rows } = await (tx as unknown as Pick<NodePgDatabase, 'execute'>).execute<{ held: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext('madison_sweep'), hashtext(${`${workspaceId}:${customerId}`})) as held`,
    );
    if (!rows[0]?.held) return { state: 'busy', runningId: null, died: [] };
    const running = await tx
      .select({ id: madisonSweeps.id, kind: madisonSweeps.kind, startedAt: madisonSweeps.startedAt })
      .from(madisonSweeps)
      .where(and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.customerId, customerId), eq(madisonSweeps.status, 'running')))
      // Waits for a run that stores its results at this moment: after that its row is no running one.
      .for('update');
    const close = async (id: string, error: string) => {
      await tx
        .update(madisonSweeps)
        .set({ status: 'failed', finishedAt: now, error })
        .where(and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.id, id)));
    };
    const died: TakenTurn['died'] = [];
    let other: string | null = null;
    let cutOff: (typeof running)[number] | null = null;
    for (const row of running) {
      if (turn.again && isOf(row.id, owner)) {
        await close(row.id, CAME_AGAIN);
        cutOff = row;
      } else if (row.startedAt < olderThan) {
        const error = 'abandoned: still running past the worker wall clock';
        await close(row.id, error);
        died.push({ id: row.id, kind: row.kind, error });
      } else other = row.id;
    }
    // Under the lock: another message of the ad account can have run the kind since the caller looked.
    if ((await countEndedSweeps(tx, { workspaceId, customerId, kind, since: turn.since })) > (turn.second ? 1 : 0))
      return { state: 'ended', died };
    if (other) return { state: 'busy', runningId: other, died };
    if (cutOff) {
      const [{ runs }] = await tx
        .select({ runs: count() })
        .from(madisonSweeps)
        .where(
          and(
            eq(madisonSweeps.workspaceId, workspaceId),
            eq(madisonSweeps.customerId, customerId),
            eq(madisonSweeps.kind, kind),
            eq(madisonSweeps.error, CAME_AGAIN),
            sql`substr(${madisonSweeps.id}, 9, 10) = ${owner}`,
          ),
        );
      if (runs >= MOST_RUNS) return { state: 'gave-up', died: [...died, { id: cutOff.id, kind: cutOff.kind, error: CAME_AGAIN }] };
    }
    const [row] = await tx
      .insert(madisonSweeps)
      .values({ id: databaseIdWith(owner), workspaceId, customerId, kind, trigger, startedAt: now, status: 'running' })
      // A scheduler of the version before this one, in the minutes of an update: it knows only the unique index.
      .onConflictDoNothing()
      .returning({ id: madisonSweeps.id });
    return row ? { state: 'taken', sweepId: row.id, died } : { state: 'busy', runningId: null, died };
  });
}

/** The row of a run is no longer its own. */
export class SweepOverError extends Error {
  constructor() {
    super('The sweep is over: its row was closed while it worked');
    this.name = 'SweepOverError';
  }
}

/** Runs `write` in one transaction while the row of the sweep is still a running one, and holds the row until its end. Else it throws `SweepOverError`. */
export async function whileSweepRuns<T>(
  db: MadisonDb,
  { workspaceId, sweepId }: { workspaceId: string; sweepId: string },
  write: (tx: MadisonDb) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: madisonSweeps.id })
      .from(madisonSweeps)
      .where(and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.id, sweepId), eq(madisonSweeps.status, 'running')))
      .for('update');
    if (!row) throw new SweepOverError();
    // drizzle opens a transaction inside this one as a savepoint.
    return write(tx as MadisonDb);
  });
}
