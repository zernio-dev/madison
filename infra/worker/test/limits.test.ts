// The object's limit RPCs (src/limits.ts) as index.ts wires them: the limits' own WorkspaceLimits and SqlCounterStore
// on the object's SQLite, with a fake Postgres (its database scopes, loadWorkspaceLimits and the kill switch's staff read).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LimitRpcs, type LimitsRow } from '../src/limits.ts';
import type { SqlLike } from '../src/ports.ts';
import { SweepGate, type Verdict } from '../src/sweeps.ts';
import { fakeSql } from './fakes.ts';

type CoreLimits = new (options: Record<string, unknown>) => {
  startSweep(): Promise<Verdict>;
  canStartJob(): Promise<Verdict>;
};
type CoreStore = new (sql: SqlLike) => {
  prune(now: Date): void;
  add(workspaceId: string, metric: string, amount: number, at: Date): Promise<void>;
};
type Caps = Record<string, number>;

const core = '../../../packages/core/limits/';
const { WorkspaceLimits } = (await import(`${core}enforce.ts`)) as { WorkspaceLimits: CoreLimits };
const { SqlCounterStore } = (await import(`${core}counters.ts`)) as { SqlCounterStore: CoreStore };
const { readCaps } = (await import(`${core}policy.ts`)) as { readCaps: (env: Record<string, string>) => Caps };

const WS = 'ws-test-1';

function setup({
  status = 'active',
  killSwitch = false,
  gone = false,
  at = '2026-12-21T14:10:00Z',
  holding = false,
}: { holding?: boolean; status?: LimitsRow<Caps>['status']; killSwitch?: boolean; gone?: boolean; at?: string } = {}) {
  const sql = fakeSql();
  const counters = new SqlCounterStore(sql);
  // Low caps, so that a test reaches them; the defaults are far above.
  const caps = { ...readCaps({}), sandboxHoursPerDay: 2, jobRunsPerDay: 20 };
  /** Each database scope (with the staff login or not), and each kill switch read with its time. */
  const scopes: boolean[] = [];
  const switchReads: Date[] = [];
  let staffOpen = false;
  let clock = new Date(at);
  const looks: Caps[] = [];
  const rpcs = new LimitRpcs<Caps>(
    {
      database: async (staff, run) => {
        scopes.push(staff);
        staffOpen = staff;
        try {
          return await run();
        } finally {
          staffOpen = false;
        }
      },
      readRow: async () => (gone ? null : { status, caps }),
      killSwitchOn: async (when) => {
        assert.ok(staffOpen, 'the switch is read only with the staff login');
        switchReads.push(when);
        return killSwitch;
      },
      limits: ({ workspaceId, row, now, killSwitchOn }) =>
        new WorkspaceLimits({
          workspaceId,
          caps: row.caps,
          status: row.status,
          store: counters,
          now: () => now,
          killSwitchOn: async () => killSwitchOn,
        }),
      prune: (now) => counters.prune(now),
      clock: () => clock,
      holding: () => holding,
      look: async (_workspaceId, own) => void looks.push(own),
    },
    new SweepGate(sql),
  );
  const sweeps = (hour: string) =>
    Number(
      sql.exec("SELECT amount FROM madison_limit_counters WHERE metric = 'sweeps' AND window_key = ?", hour).toArray()[0]?.amount ?? 0,
    );
  const fill = (metric: string, amount: number) => counters.add(WS, metric, amount, clock);
  return { rpcs, looks, scopes, switchReads, sweeps, fill, setClock: (next: string) => (clock = new Date(next)) };
}

test('the kill switch holds back the jobs until 00:00 UTC, read at the one time of the check', async () => {
  const { rpcs, scopes, switchReads } = setup({ killSwitch: true, at: '2026-12-21T23:59:59.900Z' });
  const answer = await rpcs.checkJob(WS);
  assert.equal(answer.allowed, false);
  assert.deepEqual(!answer.allowed && answer.retryAt, new Date('2026-12-22T00:00:00.000Z'));
  assert.deepEqual(scopes, [true]);
  assert.deepEqual(switchReads, [new Date('2026-12-21T23:59:59.900Z')]);
});

test('the kill switch does not hold back the sweeps: they count and mark as usual, with no staff read', async () => {
  const { rpcs, scopes, switchReads, sweeps } = setup({ killSwitch: true });
  const hour = new Date('2026-12-21T14:00:00Z');
  assert.deepEqual(await rpcs.startSweep(WS, hour), { allowed: true });
  assert.deepEqual(await rpcs.startSweep(WS, hour), { allowed: true }, 'another account of the hour');
  assert.equal(sweeps('2026-12-21T14'), 1);
  assert.deepEqual(scopes, [false, false], 'no staff login for a sweep');
  assert.deepEqual(switchReads, []);
});

test('with the switch off a job may start; a suspended workspace and a gone one are refused for good', async () => {
  assert.deepEqual(await setup().rpcs.checkJob(WS), { allowed: true });
  const held = setup({ status: 'suspended', killSwitch: true });
  const suspended = await held.rpcs.checkJob(WS);
  assert.equal(suspended.allowed, false);
  assert.ok(!('retryAt' in suspended), 'a status is not a time');
  assert.deepEqual(held.switchReads, [], 'a workspace that is not active needs no switch read');
  const gone = setup({ gone: true });
  assert.equal((await gone.rpcs.checkJob(WS)).allowed, false);
  assert.equal((await gone.rpcs.startSweep(WS, new Date('2026-12-21T14:00:00Z'))).allowed, false);
});

test('a sweep counts in the window of its hour, on the object clock for the rest', async () => {
  const { rpcs, sweeps, setClock } = setup({ at: '2026-12-21T15:20:00Z' });
  assert.deepEqual(await rpcs.startSweep(WS, new Date('2026-12-21T14:00:00Z')), { allowed: true });
  assert.equal(sweeps('2026-12-21T14'), 1);
  assert.equal(sweeps('2026-12-21T15'), 0);
  // Two days on, the old hour's counter is pruned.
  setClock('2026-12-23T16:00:00Z');
  assert.deepEqual(await rpcs.startSweep(WS, new Date('2026-12-23T16:00:00Z')), { allowed: true });
  assert.equal(sweeps('2026-12-21T14'), 0);
});

test('a job may ask to run while only the runs that go now hold the rest of the day; once they ended, tomorrow', async () => {
  const held = setup({ holding: true });
  await held.fill('sandboxSeconds', 7200);
  assert.deepEqual(await held.rpcs.checkJob(WS), { allowed: true });
  const over = setup();
  await over.fill('sandboxSeconds', 7200);
  const answer = await over.rpcs.checkJob(WS);
  assert.equal(answer.allowed, false);
  assert.equal(!answer.allowed && new Date(answer.retryAt!).toISOString(), '2026-12-22T00:00:00.000Z');
  // Another cap is no matter of the runs that go now.
  const jobs = setup({ holding: true });
  await jobs.fill('jobs', 20);
  assert.equal((await jobs.rpcs.checkJob(WS)).allowed, false);
  assert.equal(jobs.looks[0]?.jobRunsPerDay, 20, 'a refusal is looked at, so staff hear of the cap');
  const free = setup();
  assert.deepEqual(await free.rpcs.checkJob(WS), { allowed: true });
  assert.equal(free.looks.length, 0);
});
