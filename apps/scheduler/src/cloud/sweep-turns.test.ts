import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { countEndedSweeps, findSecondCheck, listSecondChecks, nextSweepByHand } from '@madison/core/madison/repositories/ended-sweeps';
import { SweepOverError, takeSweepTurn, whileSweepRuns } from '@madison/core/madison/repositories/sweep-turns.repository';
import { finishSweep, insertRunningSweep } from '@madison/core/madison/repositories/sweeps.repository';
import type { MadisonDb, SweepKind } from '@madison/core/madison/types';

// The turns of the queue messages on an ad account, with the real statements on the real migrations.

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const HOUR = new Date('2026-12-21T10:00:00Z');
const at = (minutes: number) => new Date(HOUR.getTime() + minutes * 60_000);
const ACCOUNT = { workspaceId: 'acme', customerId: '111' };

const take = (messageId: string, minutes: number, more: { again?: boolean; kind?: SweepKind; customerId?: string; since?: Date } = {}) => {
  const { again = false, kind = 'hourly', customerId = '111', since = HOUR } = more;
  return takeSweepTurn(db, {
    workspaceId: 'acme',
    customerId,
    kind,
    trigger: 'cron',
    now: at(minutes),
    olderThan: at(minutes - 20),
    turn: { messageId, again, since },
  });
};
const taken = async (...args: Parameters<typeof take>) => {
  const turn = await take(...args);
  if (turn.state !== 'taken') throw new Error(`not taken: ${turn.state}`);
  return turn.sweepId;
};
const rowOf = async (id: string) => (await db.select().from(madisonSweeps).where(eq(madisonSweeps.id, id)))[0]!;
const end = (sweepId: string, minutes: number) =>
  finishSweep(db, { workspaceId: 'acme', sweepId, status: 'ok', finishedAt: at(minutes), summary: null, report: null, error: null });
const ended = (kind: SweepKind = 'hourly') => countEndedSweeps(db, { ...ACCOUNT, kind, since: HOUR });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_sweeps`);
});

describe('the turn of a queue message on an ad account', () => {
  it('the next delivery of a message whose run died takes over at once, and its dead run counts as none', async () => {
    const first = await taken('m1', 0);
    const second = await taken('m1', 1, { again: true });
    expect(second).not.toBe(first);
    expect(await rowOf(first)).toMatchObject({ status: 'failed', error: 'abandoned: its message came again', finishedAt: at(1) });
    expect(await ended()).toBe(0);
    await end(second, 2);
    expect(await ended()).toBe(1);
  });

  it('a message that lost its process three times gives up, is told once, and holds up no other message', async () => {
    await taken('m1', 0);
    await taken('m1', 1, { again: true });
    const third = await taken('m1', 2, { again: true });
    expect(await take('m1', 3, { again: true })).toEqual({
      state: 'gave-up',
      died: [{ id: third, kind: 'hourly', error: 'abandoned: its message came again' }],
    });
    await taken('m2', 4);
  });

  it('counts the lost processes of a message for each kind, message and ad account alone', async () => {
    const lost = async (id: string, minutes: number, more: Parameters<typeof take>[2] = {}) => {
      await taken(id, minutes, more);
      await end(await taken(id, minutes + 1, { ...more, again: true }), minutes + 2);
    };
    await lost('m1', 0);
    await lost('m0', 3, { kind: 'daily' });
    await lost('m1', 6, { kind: 'daily', customerId: '222' });
    const daily = { kind: 'daily', since: at(9) } as const;
    await taken('m1', 9, daily);
    await taken('m1', 10, { ...daily, again: true });
    await taken('m1', 11, { ...daily, again: true });
    expect(await take('m1', 12, { ...daily, again: true })).toMatchObject({ state: 'gave-up' });
  });

  it('a run that still lives when its message comes again stores nothing any more', async () => {
    const first = await taken('m1', 0);
    const second = await taken('m1', 1, { again: true });
    let wrote = false;
    await expect(whileSweepRuns(db, { workspaceId: 'acme', sweepId: first }, async () => void (wrote = true))).rejects.toBeInstanceOf(
      SweepOverError,
    );
    expect(wrote).toBe(false);
    expect(await whileSweepRuns(db, { workspaceId: 'acme', sweepId: second }, async () => 'stored')).toBe('stored');
  });

  it('a write that fails leaves nothing of the sweep behind', async () => {
    const id = await taken('m1', 0);
    const write = whileSweepRuns(db, { workspaceId: 'acme', sweepId: id }, async (tx) => {
      await finishSweep(tx, {
        workspaceId: 'acme',
        sweepId: id,
        status: 'ok',
        finishedAt: at(1),
        summary: null,
        report: null,
        error: null,
      });
      throw new Error('the connection was cut');
    });
    await expect(write).rejects.toThrow('the connection was cut');
    expect((await rowOf(id)).status).toBe('running');
  });

  it.each(['hourly', 'daily', 'weekly'] as const)(
    'another message waits while one runs, also with the %s check, on that ad account only',
    async (kind) => {
      const first = await taken('m1', 0);
      // Also one that comes again: the row is not its own.
      for (const again of [false, true])
        expect(await take('m2', 1, { kind, again })).toEqual({ state: 'busy', runningId: first, died: [] });
      expect((await rowOf(first)).status).toBe('running');
      await taken('m3', 1, { customerId: '222' });
      await end(first, 2);
      if (kind === 'hourly') expect(await take('m2', 3)).toEqual({ state: 'ended', died: [] });
      else await taken('m2', 3, { kind });
    },
  );

  it('the first delivery never takes a row of its own message: only one that comes again does', async () => {
    const first = await taken('m1', 0);
    expect(await take('m1', 1)).toMatchObject({ state: 'busy', runningId: first });
  });

  describe('the second try of a daily check', () => {
    const second = { hour: at(180).toISOString(), of: HOUR.toISOString(), why: 'answer 503' };
    const summary = { checks: {}, sources: {}, counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0 } };
    const daily = { kind: 'daily', since: HOUR } as const;
    const readNothing = async (messageId: string, minutes: number, note: typeof second | null, more: object = {}) => {
      const sweepId = await taken(messageId, minutes, { ...daily, ...more });
      await finishSweep(db, {
        workspaceId: 'acme',
        sweepId,
        status: 'parked',
        finishedAt: at(minutes + 1),
        summary: { ...summary, ...(note && { second: note }) },
        report: null,
        error: 'every source failed',
      });
    };
    const listed = (minutes: number) => listSecondChecks(db, { workspaceId: 'acme', now: at(minutes) });
    const found = () => findSecondCheck(db, { ...ACCOUNT, kind: 'daily', since: HOUR });
    const takeSecond = (messageId: string, minutes: number, again = false) =>
      takeSweepTurn(db, {
        ...ACCOUNT,
        kind: 'daily',
        trigger: 'cron',
        now: at(minutes),
        olderThan: at(minutes - 20),
        turn: { messageId, again, since: HOUR, second },
      });

    it('is listed until a later daily check of the account began, whatever became of that one', async () => {
      await readNothing('m1', 0, second);
      await readNothing('m2', 1, null, { customerId: '222' });
      expect([...(await listed(180))]).toEqual([['111', second]]);
      expect(await found()).toEqual(second);
      expect((await takeSecond('m3', 181)).state).toBe('taken');
      expect((await listed(240)).size).toBe(0);
      // Its process died: the message comes again by itself and still finds the note.
      expect(await found()).toEqual(second);
      expect((await takeSecond('m3', 182, true)).state).toBe('taken');
      expect((await listed(241)).size).toBe(0);
    });

    it('counts as one check with the first one for a person who starts a check after it', async () => {
      const byHand = (minutes: number) => nextSweepByHand(db, { ...ACCOUNT, kind: 'daily', now: at(minutes) });
      await readNothing('m1', 0, second);
      const turn = await takeSecond('m3', 181);
      if (turn.state !== 'taken') throw new Error('not taken');
      await end(turn.sweepId, 183);
      expect(await byHand(260)).toBeNull();
      await end(await taken('m5', 261, { kind: 'daily', since: at(240) }), 262);
      expect(await byHand(330)).toEqual(expect.any(Date));
    });

    it('runs once: two messages for it, or a check that a person started meanwhile, make no third daily check', async () => {
      await readNothing('m1', 0, second);
      const turn = await takeSecond('m3', 181);
      if (turn.state !== 'taken') throw new Error('not taken');
      expect((await takeSecond('m4', 182)).state).toBe('busy');
      await end(turn.sweepId, 183);
      expect(await takeSecond('m4', 184)).toMatchObject({ state: 'ended' });
      expect(await found()).toBeNull();
      expect((await listed(240)).size).toBe(0);
    });
  });

  it('a row that is older than any run can be gives its place to every message, and is told', async () => {
    const first = await taken('m1', 0, { kind: 'daily' });
    expect(await take('m2', 19)).toMatchObject({ state: 'busy' });
    const turn = await take('m2', 21);
    expect(turn).toMatchObject({ state: 'taken', died: [{ id: first, kind: 'daily', error: expect.stringContaining('abandoned') }] });
    expect((await rowOf(first)).status).toBe('failed');
  });

  it('a kind that ran since the start of its message is over, and one from before is not', async () => {
    await end(await taken('m1', 0), 1);
    expect(await take('m2', 2)).toMatchObject({ state: 'ended' });
    await taken('m2', 2, { since: at(1) });
  });

  it('many messages at the same moment: one of them runs', async () => {
    const turns = await Promise.all(Array.from({ length: 8 }, (_, index) => take(`m${index}`, 0)));
    expect(turns.map(({ state }) => state).sort()).toEqual([...Array(7).fill('busy'), 'taken']);
  });

  it('waits for a sweep of the version before, which has no message in its row, and that one waits for this', async () => {
    const old = await insertRunningSweep(db, { ...ACCOUNT, kind: 'hourly', trigger: 'cron', startedAt: at(0) });
    expect(await take('m1', 1, { again: true })).toMatchObject({ state: 'busy', runningId: old });
    await end(old!, 2);
    const id = await taken('m1', 3, { since: at(1) });
    expect(await insertRunningSweep(db, { ...ACCOUNT, kind: 'hourly', trigger: 'cron', startedAt: at(4) })).toBeNull();
    expect((await rowOf(id)).status).toBe('running');
  });
});
