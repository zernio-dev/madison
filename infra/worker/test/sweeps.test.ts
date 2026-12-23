// The sweep gate with the limits' own WorkspaceLimits and SqlCounterStore (packages/core/limits), on the object's SQLite.
// They are loaded by path at run time (test/resolve-ts.mjs adds the extensions their imports leave out), so the type
// check of this package does not read the core's files.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SqlLike } from '../src/ports.ts';
import { jobAnswer, type LoadedLimits, SweepGate, type Verdict } from '../src/sweeps.ts';
import { fakeSql } from './fakes.ts';

type Status = LoadedLimits['status'];
type CoreLimits = new (options: Record<string, unknown>) => {
  startSweep(): Promise<Verdict>;
  canStartJob(): Promise<Verdict>;
  canStartTurn(): Promise<Verdict>;
};
type CoreStore = new (sql: SqlLike) => unknown;

const core = '../../../packages/core/limits/';
const { WorkspaceLimits } = (await import(`${core}enforce.ts`)) as { WorkspaceLimits: CoreLimits };
const { SqlCounterStore } = (await import(`${core}counters.ts`)) as { SqlCounterStore: CoreStore };
const { readCaps } = (await import(`${core}policy.ts`)) as { readCaps: (env: Record<string, string>) => Record<string, number> };

const WS = 'ws-test-1';
const H14 = new Date('2026-12-21T14:00:00Z');
const H15 = new Date('2026-12-21T15:00:00Z');

function setup(sweepsPerHour = '1') {
  const sql = fakeSql();
  const store = new SqlCounterStore(sql);
  const caps = readCaps({ MADISON_CAP_SWEEPS_PER_HOUR: sweepsPerHour });
  const gate = new SweepGate(sql);
  const limits = (status: Status = 'active'): LoadedLimits => ({
    status,
    startSweepIn: (hour) => new WorkspaceLimits({ workspaceId: WS, caps, status, store, now: () => hour }).startSweep(),
  });
  const count = (hour: string) =>
    Number(
      sql.exec("SELECT amount FROM madison_limit_counters WHERE metric = 'sweeps' AND window_key = ?", hour).toArray()[0]?.amount ?? 0,
    );
  return { sql, gate, limits, count, caps, store };
}

test('the first call of an hour counts the run and marks the hour; the other accounts of that hour count nothing', async () => {
  const { gate, limits, count } = setup();
  assert.deepEqual(await gate.startSweep(H14, limits(), H14), { allowed: true });
  assert.deepEqual(await gate.startSweep(H14, limits(), new Date('2026-12-21T14:05:00Z')), { allowed: true });
  assert.deepEqual(await gate.startSweep(H14, limits(), new Date('2026-12-21T14:09:00Z')), { allowed: true });
  assert.equal(count('2026-12-21T14'), 1);
  // The next hour is a new run.
  assert.deepEqual(await gate.startSweep(H15, limits(), H15), { allowed: true });
  assert.equal(count('2026-12-21T15'), 1);
});

test('a message that runs late counts in its own hour, not in the hour it arrives', async () => {
  const { gate, limits, count } = setup();
  assert.deepEqual(await gate.startSweep(H14, limits(), new Date('2026-12-21T15:20:00Z')), { allowed: true });
  assert.equal(count('2026-12-21T14'), 1);
  assert.equal(count('2026-12-21T15'), 0);
  // So the 15:00 run is still allowed.
  assert.deepEqual(await gate.startSweep(H15, limits(), new Date('2026-12-21T15:21:00Z')), { allowed: true });
});

test('calls of one hour at the same time count once', async () => {
  const { gate, limits, count } = setup('3');
  const answers = await Promise.all([1, 2, 3, 4].map(() => gate.startSweep(H14, limits(), H14)));
  assert.deepEqual(answers, Array(4).fill({ allowed: true }));
  assert.equal(count('2026-12-21T14'), 1);
});

test('a suspended workspace is refused with no retry time, on a marked hour too, and the refusal marks nothing', async () => {
  const { gate, limits, count, sql } = setup();
  const first = await gate.startSweep(H14, limits('suspended'), H14);
  assert.equal(first.allowed, false);
  assert.ok(!('retryAt' in first));
  assert.equal(count('2026-12-21T14'), 0);
  assert.equal(sql.exec('SELECT * FROM madison_sweep_marks').toArray().length, 0);
  // Resumed in the same hour: the run counts now.
  assert.deepEqual(await gate.startSweep(H14, limits(), H14), { allowed: true });
  // Suspended again: the marked hour refuses too.
  const later = await gate.startSweep(H14, limits('deleting'), H14);
  assert.equal(later.allowed, false);
  assert.ok(!('retryAt' in later));
});

test('a refusal on the count has no retry time: the count of that hour never goes down', async () => {
  const { gate, limits, sql } = setup();
  // The hour was counted, and its mark is gone (an object restored from an older state, say).
  assert.deepEqual(await gate.startSweep(H14, limits(), H14), { allowed: true });
  sql.exec('DELETE FROM madison_sweep_marks');
  const answer = await gate.startSweep(H14, limits(), H14);
  assert.equal(answer.allowed, false);
  assert.ok(!('retryAt' in answer));
});

test('a workspace that is gone, and an hour that is not a time, are refused', async () => {
  const { gate, limits } = setup();
  assert.equal((await gate.startSweep(H14, null, H14)).allowed, false);
  assert.equal((await gate.startSweep(new Date('x'), limits(), H14)).allowed, false);
});

test('a refusal that can wait keeps its retry time', async () => {
  const { gate } = setup();
  const retryAt = new Date('2026-12-21T16:00:00Z');
  const limits: LoadedLimits = {
    status: 'active',
    startSweepIn: async () => ({ ok: false, reason: 'sandboxHoursPerDay', message: 'later', retryAt, queue: true }),
  };
  assert.deepEqual(await gate.startSweep(H14, limits, H14), { allowed: false, reason: 'later', retryAt });
});

test('marks older than two days are dropped', async () => {
  const { gate, limits, sql } = setup();
  await gate.startSweep(H14, limits(), H14);
  await gate.startSweep(H15, limits(), new Date('2026-12-24T15:00:00Z'));
  assert.deepEqual(
    sql
      .exec('SELECT hour_key FROM madison_sweep_marks')
      .toArray()
      .map((r) => r.hour_key),
    ['2026-12-21T15'],
  );
});

test('a job check: allowed, refused for good, or refused until a time (the next day for the kill switch, else an hour)', () => {
  const now = new Date('2026-12-21T14:30:00Z');
  const at = new Date('2026-12-22T00:00:00Z');
  assert.deepEqual(jobAnswer({ ok: true }, now), { allowed: true });
  assert.deepEqual(jobAnswer({ ok: false, reason: 'suspended', message: 'off', retryAt: null, queue: false }, now), {
    allowed: false,
    reason: 'off',
  });
  assert.deepEqual(jobAnswer({ ok: false, reason: 'jobRunsPerDay', message: 'cap', retryAt: at, queue: true }, now), {
    allowed: false,
    reason: 'cap',
    retryAt: at,
  });
  assert.deepEqual(jobAnswer({ ok: false, reason: 'killSwitch', message: 'busy', retryAt: null, queue: true }, now), {
    allowed: false,
    reason: 'busy',
    retryAt: new Date('2026-12-22T00:00:00Z'),
  });
  assert.deepEqual(jobAnswer({ ok: false, reason: 'sandboxHoursPerDay', message: 'wait', retryAt: null, queue: true }, now), {
    allowed: false,
    reason: 'wait',
    retryAt: new Date('2026-12-21T15:30:00Z'),
  });
});

test('the kill switch holds back the jobs but not the chat', async () => {
  const { caps, store } = setup();
  const now = new Date('2026-12-21T14:10:00Z');
  const on = new WorkspaceLimits({ workspaceId: WS, caps, status: 'active', store, now: () => now, killSwitchOn: async () => true });
  const job = jobAnswer(await on.canStartJob(), now);
  assert.equal(job.allowed, false);
  assert.deepEqual(!job.allowed && job.retryAt, new Date('2026-12-22T00:00:00Z'), 'the job waits in its queue until the switch is off');
  assert.deepEqual(await on.canStartTurn(), { ok: true }, 'chat keeps working');
  const off = new WorkspaceLimits({ workspaceId: WS, caps, status: 'active', store, now: () => now, killSwitchOn: async () => false });
  assert.deepEqual(jobAnswer(await off.canStartJob(), now), { allowed: true });
});
