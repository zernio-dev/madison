// The object's limiter of its own turns and jobs (src/run-limits.ts) as index.ts wires it: the limits' own WorkspaceLimits
// and SqlCounterStore on the object's SQLite, with a fake Postgres (its database scopes, the row and the kill switch).
// One test per refusal: each message names the cap with the number that the admin page shows.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SqlLike } from '../src/ports.ts';
import { type CoreRunLimits, mirrorLater, RunLimiter, type RunLimitsRow } from '../src/run-limits.ts';
import { fakeSql } from './fakes.ts';

type Caps = Record<string, number>;
type CoreLimits = new (options: Record<string, unknown>) => CoreRunLimits;
type CoreStore = new (sql: SqlLike) => {
  prune(now: Date): void;
  add(workspaceId: string, metric: string, amount: number, at: Date): Promise<void>;
};
type UsageEvent = { workspaceId: string; metric: string; amount: number; at: Date };

const core = '../../../packages/core/limits/';
const { WorkspaceLimits } = (await import(`${core}enforce.ts`)) as { WorkspaceLimits: CoreLimits };
const { SqlCounterStore } = (await import(`${core}counters.ts`)) as { SqlCounterStore: CoreStore };
const { sandboxUsage } = (await import(`${core}cost.ts`)) as { sandboxUsage: (seconds: number) => { sandboxSeconds: number } };
const { readCaps, effectiveCaps } = (await import(`${core}policy.ts`)) as {
  readCaps: (env: Record<string, string>) => Caps;
  effectiveCaps: (base: Caps, overrides: unknown) => Caps;
};

const WS = 'ws-test-1';
const AT = '2026-12-21T14:10:00Z';

function setup({
  status = 'active',
  overrides = {},
  killSwitch = false,
  gone = false,
  failRead = false,
  restarting = false,
  stored = [],
  sink,
}: {
  stored?: { seconds: number; at: number }[];
  restarting?: boolean;
  sink?: { record(event: UsageEvent): void | Promise<void> };
  status?: RunLimitsRow<Caps>['status'];
  overrides?: Record<string, number>;
  killSwitch?: boolean;
  gone?: boolean;
  failRead?: boolean;
} = {}) {
  const sql = fakeSql();
  const counters = new SqlCounterStore(sql);
  const caps = effectiveCaps(readCaps({}), overrides);
  const scopes: boolean[] = [];
  const switchReads: Date[] = [];
  const mirrored: UsageEvent[] = [];
  const logs: string[] = [];
  let staffOpen = false;
  let clock = new Date(AT);
  let failing = failRead;
  const sinks = [sink ?? { record: async (event: UsageEvent) => void mirrored.push(event) }];
  const limiter = new RunLimiter<Caps>({
    database: async (staff, run) => {
      scopes.push(staff);
      staffOpen = staff;
      try {
        return await run();
      } finally {
        staffOpen = false;
      }
    },
    readRow: async () => {
      if (failing) throw new Error('connection refused');
      return gone ? null : { status, caps };
    },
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
        sinks,
        now: () => now,
        killSwitchOn: async () => killSwitchOn,
      }),
    restarting: () => restarting,
    stored: () => stored,
    counting: (workspaceId, now) =>
      new WorkspaceLimits({ workspaceId, caps: {}, status: 'active', store: counters, sinks, now: () => now }),
    prune: (now) => counters.prune(now),
    sandboxUsage,
    webSearchesPerTurn: (c) => c.webSearchesPerTurn ?? 0,
    clock: () => clock,
    log: (line) => logs.push(line),
  });
  const count = (metric: string, windowKey: string) =>
    Number(
      sql.exec('SELECT amount FROM madison_limit_counters WHERE metric = ? AND window_key = ?', metric, windowKey).toArray()[0]?.amount ??
        0,
    );
  const fill = (metric: string, amount: number) => counters.add(WS, metric, amount, clock);
  return {
    limiter,
    scopes,
    switchReads,
    mirrored,
    logs,
    count,
    fill,
    setClock: (next: string) => (clock = new Date(next)),
    setFailing: (next: boolean) => (failing = next),
  };
}

const refused = (message: RegExp) => (answer: { ok: boolean; message?: string }) => !answer.ok && message.test(answer.message ?? '');

/** The sandboxes that run before a new one. */
const beside = (running: number, kept = 0) => ({ running, kept });

test('a turn that every cap allows is counted, and mirrored for the admin page; no kill switch read', async () => {
  const s = setup({ killSwitch: true });
  assert.deepEqual(await s.limiter.allow(WS, 'turn'), { ok: true, places: 4 });
  assert.equal(s.count('turns', '2026-12-21T14'), 1);
  assert.equal(s.count('turns', '2026-12-21'), 1);
  assert.deepEqual(
    s.mirrored.map((e) => [e.metric, e.amount]),
    [['turns', 1]],
  );
  assert.deepEqual(s.scopes, [false], 'a turn needs no staff login');
  assert.deepEqual(s.switchReads, []);
});

test('turns per hour: the 61st turn of the hour is refused until the next hour, and not counted', async () => {
  const s = setup();
  await s.fill('turns', 60);
  const answer = await s.limiter.allow(WS, 'turn');
  assert.ok(
    refused(/^This workspace reached its limit of 60 messages an hour\. It starts again at \d{4}-\d\d-\d\d 15:00 UTC\.$/)(answer),
    JSON.stringify(answer),
  );
  assert.equal(s.count('turns', '2026-12-21T14'), 60);
});

test('turns per day: past the day cap a turn is refused until tomorrow', async () => {
  const s = setup({ overrides: { turnsPerDay: 5 } });
  s.setClock('2026-12-21T09:00:00Z');
  await s.fill('turns', 5);
  s.setClock(AT);
  assert.ok(
    refused(/^This workspace reached its limit of 5 messages a day\. It starts again at \d{4}-\d\d-\d\d 00:00 UTC\.$/)(
      await s.limiter.allow(WS, 'turn'),
    ),
  );
});

test('room for a turn: the same answer as a new turn gets, for each cap, and nothing is counted or held', async () => {
  const free = setup();
  assert.deepEqual(await free.limiter.roomForTurn(WS), { ok: true, places: 4 });
  assert.deepEqual([free.count('turns', '2026-12-21T14'), free.mirrored], [0, []]);
  const full: [string, Parameters<typeof setup>[0], [string, number] | null][] = [
    ['turns per hour', {}, ['turns', 60]],
    ['turns per day', { overrides: { turnsPerHour: 1000, turnsPerDay: 5 } }, ['turns', 5]],
    ['no sandbox', { overrides: { sandboxes: 0 } }, null],
    ['suspended', { status: 'suspended' }, null],
    ['not read', { failRead: true }, null],
  ];
  for (const [name, options, used] of full) {
    const s = setup(options);
    if (used) await s.fill(...used);
    const answer = await s.limiter.roomForTurn(WS);
    assert.equal(answer.ok, false, name);
    assert.deepEqual(answer, await s.limiter.allow(WS, 'turn'), name);
  }
});

test('sandbox hours per day: a turn and a job are refused when today’s agent time is used up', async () => {
  const s = setup();
  await s.limiter.used(WS, 2 * 3600);
  for (const kind of ['turn', 'job'] as const)
    assert.ok(
      refused(/^This workspace reached its limit of 2 hours of agent time a day\. It starts again at \d{4}-\d\d-\d\d 00:00 UTC\.$/)(
        await s.limiter.allow(WS, kind),
      ),
    );
  assert.equal(s.count('turns', '2026-12-21'), 0);
});

test('one sandbox at a time: a cap of 0 sandboxes refuses every run', async () => {
  const s = setup({ overrides: { sandboxes: 0 } });
  assert.ok(refused(/^This workspace has a limit of 0 chats and jobs at a time\.$/)(await s.limiter.allow(WS, 'turn')));
  assert.ok(refused(/^This workspace has a limit of 0 chats and jobs at a time\.$/)(await s.limiter.allow(WS, 'job')));
});

test('model tokens per day: a run is refused when the day’s tokens are used up', async () => {
  const s = setup({ overrides: { modelTokensPerDay: 1000 } });
  await s.fill('tokens', 1000);
  assert.ok(
    refused(
      /^This workspace reached the most AI use that Madison allows in a day\. It starts again at \d{4}-\d\d-\d\d 00:00 UTC\. Your key is fine\.$/,
    )(await s.limiter.allow(WS, 'turn')),
  );
});

test('job runs per day, and the kill switch, refuse a job; a job reads the switch with the staff login', async () => {
  const s = setup({ overrides: { jobRunsPerDay: 2 } });
  assert.deepEqual(await s.limiter.allow(WS, 'job'), { ok: true, places: 4 });
  assert.deepEqual(await s.limiter.allow(WS, 'job'), { ok: true, places: 4 });
  assert.ok(refused(/^This workspace reached its limit of 2 jobs a day/)(await s.limiter.allow(WS, 'job')));
  assert.equal(s.count('jobs', '2026-12-21'), 2);
  assert.deepEqual(s.scopes, [true, true, true]);
  assert.equal(s.switchReads.length, 3);

  const off = setup({ killSwitch: true });
  assert.ok(refused(/^Madison is busy: this job waits in the queue/)(await off.limiter.allow(WS, 'job')));
  assert.equal(off.count('jobs', '2026-12-21'), 0);
});

test('while the whole service is stopped, nothing starts, goes on or calls a model', async () => {
  const { limiter } = setup({ status: 'stopped' });
  const stopped = refused(/^Madison is stopped for everyone for now/);
  assert.ok(stopped(await limiter.allow(WS, 'turn')));
  assert.ok(stopped(await limiter.allow(WS, 'job')));
  assert.ok(stopped(await limiter.beforeRun(WS, 'turn')));
  assert.ok(stopped(await limiter.mayGoOn(WS)));
  assert.ok(stopped(await limiter.canCallModel(WS)));
});

test('a suspended or deleted workspace, and one that is gone, run nothing', async () => {
  assert.ok(refused(/suspended/)(await setup({ status: 'suspended' }).limiter.allow(WS, 'turn')));
  assert.ok(refused(/being deleted/)(await setup({ status: 'deleting' }).limiter.allow(WS, 'job')));
  assert.deepEqual(await setup({ gone: true }).limiter.allow(WS, 'turn'), {
    ok: false,
    message: 'This workspace does not exist any more.',
  });
});

test('limits that cannot be read refuse the run, with a message for the person and the reason in the log', async () => {
  const s = setup({ failRead: true });
  assert.deepEqual(await s.limiter.allow(WS, 'turn'), {
    ok: false,
    message: 'Madison could not check the limits of this workspace. Try again in a moment.',
    unchecked: true,
  });
  assert.match(s.logs[0]!, /^limits ws-test-1: the turn was refused, its limits could not be read: connection refused$/);
  // Before a run's sandbox (also a chat after its card): refused too, never run with no caps.
  assert.deepEqual(await s.limiter.beforeRun(WS, 'turn'), {
    ok: false,
    message: 'Madison could not check the limits of this workspace. Try again in a moment.',
    unchecked: true,
  });
  assert.match(s.logs.at(-1)!, /^limits ws-test-1: the turn was stopped before it ran, its limits could not be read: connection refused$/);
  // A job: nobody sends it again.
  const job = { ok: false, message: 'Madison could not check the limits of this workspace. Later checks run as planned.', unchecked: true };
  assert.deepEqual([await s.limiter.allow(WS, 'job'), await s.limiter.beforeRun(WS, 'job')], [job, job]);
  assert.match(s.logs.at(-1)!, /^limits ws-test-1: the job was stopped before it ran, its limits could not be read: connection refused$/);
  // What was used counts all the same: no caps are read for it.
  await s.limiter.used(WS, 60);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 60);
});

test('sandbox time is counted in the object with the row of the last check, also when Postgres fails meanwhile', async () => {
  const s = setup();
  assert.equal((await s.limiter.beforeRun(WS, 'turn')).ok, true);
  s.setFailing(true);
  await s.limiter.used(WS, 120);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 600 + 120, 'on top of what the run holds');
  assert.equal(s.logs.length, 0);
});

test('before a run (also a chat after its card): a suspended, paused or gone workspace, or one with no sandbox time or tokens, does not run', async () => {
  assert.ok(refused(/suspended/)(await setup({ status: 'suspended' }).limiter.beforeRun(WS, 'turn')));
  assert.deepEqual(await setup({ gone: true }).limiter.beforeRun(WS, 'turn'), {
    ok: false,
    message: 'This workspace does not exist any more.',
  });
  const spent = setup();
  await spent.fill('infraUsd', 2);
  assert.ok(refused(/reached its limit of \$2 of use a month/)(await spent.limiter.beforeRun(WS, 'turn')));
  const tired = setup();
  await tired.limiter.used(WS, 2 * 3600);
  assert.ok(refused(/^This workspace reached its limit of 2 hours of agent time a day/)(await tired.limiter.beforeRun(WS, 'job')));
  const tokens = setup({ overrides: { modelTokensPerDay: 10 } });
  await tokens.fill('tokens', 10);
  assert.ok(refused(/^This workspace reached the most AI use that Madison allows in a day/)(await tokens.limiter.beforeRun(WS, 'turn')));
  const none = setup({ overrides: { sandboxes: 0 } });
  assert.ok(refused(/limit of 0 chats and jobs at a time/)(await none.limiter.beforeRun(WS, 'turn')));
  // Nothing is counted: a chat that goes on after its card is the same turn.
  assert.equal(none.count('turns', '2026-12-21'), 0);
});

test('the time cap of a run: its turn or job minutes, as set for the workspace', async () => {
  const s = setup({ overrides: { turnMinutes: 3 } });
  const at = Date.parse(AT);
  assert.deepEqual(await s.limiter.beforeRun(WS, 'turn'), {
    ok: true,
    places: 4,
    deadline: { ms: 3 * 60_000, message: 'This answer was stopped after 3 minutes. Ask for less in one message.' },
    held: { seconds: 180, at },
    lowTime: null,
  });
  assert.deepEqual(await s.limiter.beforeRun(WS, 'job'), {
    ok: true,
    places: 4,
    deadline: { ms: 15 * 60_000, message: 'This job was stopped after 15 minutes.' },
    held: { seconds: 900, at },
    lowTime: null,
  });
  assert.deepEqual(s.scopes, [false, false]);
});

test('the time cap ends sooner when today’s sandbox hours end first', async () => {
  const s = setup();
  await s.limiter.used(WS, 2 * 3600 - 120);
  assert.deepEqual(await s.limiter.beforeRun(WS, 'turn'), {
    ok: true,
    places: 4,
    deadline: {
      ms: 120_000,
      message: 'Stopped: this workspace reached its limit of 2 hours of agent time a day. It starts again at 2026-12-22 00:00 UTC.',
    },
    held: { seconds: 120, at: Date.parse(AT) },
    lowTime: 'About 2 minutes of agent time are left today for this workspace. It starts again at 2026-12-22 00:00 UTC.',
  });
});

test('runs that start together share what is left of the day: together they never pass the cap', async () => {
  const s = setup({ overrides: { sandboxHoursPerDay: 0.5, sandboxes: 9 } });
  // Four at the same time, with 30 minutes left: 15 + 10 + 5, and nothing for the fourth.
  const starts = await Promise.all((['job', 'turn', 'turn', 'turn'] as const).map((kind, i) => s.limiter.beforeRun(WS, kind, beside(i))));
  assert.deepEqual(
    starts.map((r) => (r.ok ? r.deadline.ms / 60_000 : r.busy)),
    [15, 10, 5, true],
  );
  const last = starts[3]!;
  assert.match(last.ok ? '' : last.message, /^The chats and jobs that run now hold the rest of today's agent time\./);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 1800);
  // A turn counted before its run starts sees the holds too, and is not counted.
  assert.deepEqual(await s.limiter.allow(WS, 'turn', beside(3)), last);
  assert.equal(s.count('turns', '2026-12-21'), 0);
  // Each stops: its real time is counted in place of its hold, and the rest of the day comes back.
  for (const [i, seconds] of [600, 60, 0].entries()) {
    const start = starts[i]!;
    if (start.ok) await s.limiter.used(WS, seconds, start.held);
  }
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 660);
  const next = await s.limiter.beforeRun(WS, 'turn');
  assert.equal(next.ok && next.deadline.ms, 600_000);
});

test('turns, jobs and web fetches that come at the same time never pass their caps', async () => {
  const s = setup({ overrides: { turnsPerDay: 2, jobRunsPerDay: 1, webFetchesPerDay: 3, sandboxes: 99 } });
  const passed = async (calls: Promise<{ ok: boolean }>[]) => (await Promise.all(calls)).filter((r) => r.ok).length;
  assert.equal(await passed(Array.from({ length: 6 }, () => s.limiter.allow(WS, 'turn'))), 2);
  assert.equal(await passed(Array.from({ length: 4 }, () => s.limiter.allow(WS, 'job'))), 1);
  assert.equal(await passed(Array.from({ length: 8 }, () => s.limiter.webFetch(WS))), 3);
  assert.deepEqual(
    ['turns', 'jobs', 'webFetches'].map((m) => s.count(m, '2026-12-21')),
    [2, 1, 3],
  );
});

test('model calls that come at the same time share the tokens left, and none waits for the copy of another', async () => {
  const s = setup({ overrides: { modelTokensPerDay: 100 } });
  assert.equal((await s.limiter.canCallModel(WS)).ok, true);
  const calls = await Promise.all(Array.from({ length: 5 }, () => s.limiter.canCallModel(WS, 60)));
  // The cap is checked before a call, so the one that passes it still goes: 60, then 120.
  assert.deepEqual(
    calls.map((c) => c.ok),
    [true, true, false, false, false],
  );
  assert.equal(s.count('tokens', '2026-12-21'), 120);
});

test('of two runs held in the same moment, one that ends gives back its own hold only', async () => {
  const s = setup({ overrides: { sandboxHoursPerDay: 1 / 3, sandboxes: 9 } });
  const [a, b] = [await s.limiter.beforeRun(WS, 'turn'), await s.limiter.beforeRun(WS, 'turn', beside(1))];
  assert.ok(a.ok && b.ok);
  await s.limiter.used(WS, 600, a.held);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 1200);
  const full = await s.limiter.beforeRun(WS, 'turn', beside(1));
  assert.equal(!full.ok && full.busy, true, 'the other one still holds its time: wait for it');
  await s.limiter.used(WS, 600, b.held);
  const over = await s.limiter.beforeRun(WS, 'turn');
  assert.equal(!over.ok && over.busy, undefined, 'nobody holds anything: the day is over');
  assert.match(over.ok ? '' : over.message, /It starts again at \d{4}-\d\d-\d\d 00:00 UTC/);
});

test('with nearly all of the day held by others a turn is refused before it is counted, and may come again', async () => {
  const s = setup({ overrides: { sandboxHoursPerDay: 11 / 60, sandboxes: 9 } });
  const first = await s.limiter.beforeRun(WS, 'turn');
  // One minute is left beside the hold of ten.
  for (const answer of [await s.limiter.allow(WS, 'turn', beside(1)), await s.limiter.beforeRun(WS, 'turn', beside(1))])
    assert.equal(!answer.ok && answer.busy, true);
  assert.equal(s.count('turns', '2026-12-21'), 0);
  assert.ok(first.ok);
  await s.limiter.used(WS, 600, first.held);
  // Nobody holds anything now: the last minute may be used, as with one run at a time.
  assert.equal((await s.limiter.allow(WS, 'turn')).ok, true);
});

test('the end of a run is counted at once and in one step: no other check comes between, and no database is waited for', async () => {
  const s = setup({ overrides: { sandboxHoursPerDay: 0.5, sandboxes: 9 } });
  const run = await s.limiter.beforeRun(WS, 'job');
  assert.ok(run.ok);
  s.setFailing(true);
  // Not awaited: the counters are right as soon as the call was made.
  const end = s.limiter.used(WS, 700, structuredClone(run.held));
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 700);
  await end;
  assert.equal(s.logs.length, 0);
});

test('the tokens of an answer count after a restart too, with the database down', async () => {
  const s = setup({ failRead: true });
  await s.limiter.recordTokens(WS, 500);
  assert.equal(s.count('tokens', '2026-12-21'), 500);
  assert.equal(s.logs.length, 0);
});

test('a mirror that hangs holds back no turn, job, fetch or model call; one that fails is logged', async () => {
  const later: Promise<unknown>[] = [];
  const failed: string[] = [];
  const wait = (p: Promise<unknown>) => void later.push(p);
  const fail = (error: unknown) => void failed.push((error as Error).message);
  const s = setup({ sink: mirrorLater({ record: () => new Promise<void>(() => {}) }, wait, fail) });
  const answers = Promise.all([
    s.limiter.allow(WS, 'turn'),
    s.limiter.webFetch(WS),
    s.limiter.canCallModel(WS, 10),
    s.limiter.beforeRun(WS, 'turn'),
    s.limiter.used(WS, 5).then(() => ({ ok: true })),
  ]).then(async (first) => [...first, await s.limiter.allow(WS, 'job')]);
  const hung = new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 500));
  const got = await Promise.race([answers, hung]);
  assert.ok(got !== 'hung', 'every check answered');
  assert.deepEqual(
    got.map((a) => a.ok),
    [true, true, true, true, true, true],
    JSON.stringify(got),
  );
  assert.ok(later.length > 0);
  mirrorLater({ record: () => Promise.reject(new Error('down')) }, wait, fail).record({});
  await later.at(-1);
  assert.deepEqual(failed, ['down']);
});

test('a hold goes back to the day it was made, also after a restart and past midnight', async () => {
  const s = setup();
  s.setClock('2026-12-21T23:55:00Z');
  const run = await s.limiter.beforeRun(WS, 'turn');
  assert.ok(run.ok);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 600);
  s.setClock('2026-12-22T00:03:00Z');
  await s.limiter.used(WS, 480, structuredClone(run.held));
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 0);
  assert.equal(s.count('sandboxSeconds', '2026-12-22'), 480);
});

test('past the number of sandboxes at once a run waits for another; at a cap of 0 it does not', async () => {
  const s = setup({ overrides: { sandboxes: 1 } });
  const second = await s.limiter.beforeRun(WS, 'job', beside(1));
  assert.equal(!second.ok && second.busy, true);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 0, 'a refused run holds nothing');
  const none = await setup({ overrides: { sandboxes: 0 } }).limiter.beforeRun(WS, 'job');
  assert.equal(!none.ok && none.busy, undefined);
});

test('a run leaves the places free that it must keep, but the first one always starts', async () => {
  const asks = async (places: number, running: number) => {
    const { limiter } = setup({ overrides: { sandboxes: places } });
    return [(await limiter.allow(WS, 'turn', beside(running, 1))).ok, (await limiter.allow(WS, 'job', beside(running))).ok];
  };
  // Four places: three chats, and one more only for a job.
  assert.deepEqual(
    [await asks(4, 2), await asks(4, 3), await asks(4, 4)],
    [
      [true, true],
      [false, true],
      [false, false],
    ],
  );
  assert.deepEqual(
    [await asks(1, 0), await asks(1, 1), await asks(0, 0)],
    [
      [true, true],
      [false, false],
      [false, false],
    ],
  );
  const full = await setup().limiter.allow(WS, 'turn', beside(3, 1));
  assert.deepEqual(!full.ok && [full.busy, full.places], [true, 4]);
});

test('what the runs that go now can still cost counts for the spend of the month: together they never pass it', async () => {
  const s = setup({ overrides: { infraUsdPerMonth: 0.01, sandboxes: 9 } });
  // Ten minutes of a sandbox cost about half a cent.
  const starts = await Promise.all([0, 1, 2, 3].map((i) => s.limiter.beforeRun(WS, 'turn', beside(i))));
  const gone = starts.filter((r) => r.ok);
  assert.ok(gone.length >= 1 && gone.length < 4, `${gone.length} started`);
  const last = starts[3]!;
  assert.match(last.ok ? '' : last.message, /may use the rest of this month's budget/);
  assert.equal(!last.ok && last.busy, true);
  assert.equal((await s.limiter.allow(WS, 'turn', beside(1))).ok, false);
  assert.equal(s.count('turns', '2026-12-21'), 0, 'a refused turn is not counted');
  // They used nearly nothing: there is room again.
  for (const run of gone) if (run.ok) await s.limiter.used(WS, 1, run.held);
  assert.equal((await s.limiter.beforeRun(WS, 'turn')).ok, true);
});

test('a very large time cap stays a timer that waits (at most 2^31 - 1 ms)', async () => {
  const s = setup({ overrides: { turnMinutes: 1_000_000, sandboxHoursPerDay: 1_000_000 } });
  const answer = await s.limiter.beforeRun(WS, 'turn');
  assert.equal(answer.ok && answer.deadline.ms, 2 ** 31 - 1);
});

test('used counts sandbox seconds for today and their cost for the admin page; nothing for no time', async () => {
  const s = setup();
  await s.limiter.used(WS, 0);
  await s.limiter.used(WS, Number.NaN);
  assert.equal(s.mirrored.length, 0);
  await s.limiter.used(WS, 90);
  assert.equal(s.count('sandboxSeconds', '2026-12-21'), 90);
  assert.equal(s.count('cpuSeconds', '2026-12-21'), 22.5, 'a quarter of a CPU, as if it was busy all the time');
  const cost = s.mirrored.find((e) => e.metric === 'infraUsd')!.amount;
  // Memory, disk and CPU of 90 s: without the CPU it would be about a third.
  assert.ok(Math.abs(cost - 90 * (0.0000025 + 4 * 0.00000007 + 0.25 * 0.00002)) < 1e-9, String(cost));
});

test('model calls: allowed under the day’s tokens, refused past them; tokens counted in the object, also when Postgres fails', async () => {
  const s = setup({ overrides: { modelTokensPerDay: 1000 } });
  assert.deepEqual(await s.limiter.canCallModel(WS), { ok: true });
  await s.limiter.recordTokens(WS, 600);
  assert.deepEqual(await s.limiter.canCallModel(WS), { ok: true });
  s.setFailing(true);
  await s.limiter.recordTokens(WS, 400);
  assert.equal(s.count('tokens', '2026-12-21'), 1000);
  // The row read in the last 30 s is used again: no Postgres read for each model call.
  assert.ok(refused(/^This workspace reached the most AI use that Madison allows in a day/)(await s.limiter.canCallModel(WS)));
  s.setClock(new Date(Date.parse(AT) + 30_000).toISOString());
  assert.deepEqual(await s.limiter.canCallModel(WS), {
    ok: false,
    message: 'Madison could not check the limits of this workspace. Try again in a moment.',
    unchecked: true,
  });
  s.setFailing(false);
  assert.ok(
    refused(
      /^This workspace reached the most AI use that Madison allows in a day\. It starts again at \d{4}-\d\d-\d\d 00:00 UTC\. Your key is fine\.$/,
    )(await s.limiter.canCallModel(WS)),
  );
  assert.ok(refused(/suspended/)(await setup({ status: 'suspended' }).limiter.canCallModel(WS)));
  // Nothing is counted for no tokens.
  await s.limiter.recordTokens(WS, 0);
  assert.equal(s.count('tokens', '2026-12-21'), 1000);
});

test("a model call's reservation is counted at its check; its answer settles it once, also on the next day", async () => {
  const s = setup({ overrides: { modelTokensPerDay: 1000 } });
  const first = await s.limiter.canCallModel(WS, 900);
  assert.deepEqual(first, { ok: true, reserved: { tokens: 900, at: Date.parse(AT) } });
  assert.equal(s.count('tokens', '2026-12-21'), 900);
  // A call at the same time sees the first one's reservation.
  const second = await s.limiter.canCallModel(WS, 900);
  assert.ok(second.ok, 'under the cap still');
  assert.equal(s.count('tokens', '2026-12-21'), 1800);
  // Over the cap while reservations are open: try again soon (503), not tomorrow.
  assert.deepEqual(await s.limiter.canCallModel(WS, 10), {
    ok: false,
    message: 'Madison still works on other answers of this workspace. Try again in a moment.',
    unchecked: true,
    wait: true,
  });
  // The answers: 100 in place of 900, and 950 in place of 900.
  await s.limiter.recordTokens(WS, 100, first.ok ? first.reserved : undefined);
  await s.limiter.recordTokens(WS, 950, second.ok ? second.reserved : undefined);
  assert.equal(s.count('tokens', '2026-12-21'), 1050);
  // Settled already, or a reservation this object did not give: counts as none (the whole answer is added).
  await s.limiter.recordTokens(WS, 0, first.ok ? first.reserved : undefined);
  await s.limiter.recordTokens(WS, 0, { tokens: 1e12, at: Date.parse(AT) });
  assert.equal(s.count('tokens', '2026-12-21'), 1050);
  // No reservation open: over the cap is refused until tomorrow.
  assert.ok(refused(/^This workspace reached the most AI use that Madison allows in a day/)(await s.limiter.canCallModel(WS, 10)));
});

test('a reservation of yesterday settled today is taken from yesterday; one call reserves at most 1,200,000', async () => {
  const s = setup();
  const call = await s.limiter.canCallModel(WS, 5e9);
  assert.deepEqual(call, { ok: true, reserved: { tokens: 1_200_000, at: Date.parse(AT) } });
  s.setClock('2026-12-22T00:05:00Z');
  await s.limiter.recordTokens(WS, 300, call.ok ? call.reserved : undefined);
  assert.equal(s.count('tokens', '2026-12-21'), 300);
  assert.equal(s.count('tokens', '2026-12-22'), 0);
  // No reserve: nothing counted at the check.
  assert.deepEqual(await s.limiter.canCallModel(WS), { ok: true });
});

test('a reservation no answer settled stays counted, and is no longer open after 20 minutes', async () => {
  const s = setup({ overrides: { modelTokensPerDay: 1000 } });
  assert.ok((await s.limiter.canCallModel(WS, 1000)).ok);
  assert.equal((await s.limiter.canCallModel(WS, 1)).ok, false);
  s.setClock(new Date(Date.parse(AT) + 20 * 60_000).toISOString());
  assert.ok(refused(/^This workspace reached the most AI use that Madison allows in a day/)(await s.limiter.canCallModel(WS, 1)));
  assert.equal(s.count('tokens', '2026-12-21'), 1000);
});

test("a long call's answer still settles its own reservation after 20 minutes (no double count)", async () => {
  const s = setup({ overrides: { modelTokensPerDay: 1000 } });
  const call = await s.limiter.canCallModel(WS, 1000);
  s.setClock(new Date(Date.parse(AT) + 25 * 60_000).toISOString());
  assert.ok(
    refused(/^This workspace reached the most AI use that Madison allows in a day/)(await s.limiter.canCallModel(WS, 1)),
    'no longer holds others with a 503',
  );
  await s.limiter.recordTokens(WS, 300, call.ok ? call.reserved : undefined);
  assert.equal(s.count('tokens', '2026-12-21'), 300);
});

test('web fetches: counted per day against the workspace cap, refused past it, when suspended, and when the caps cannot be read', async () => {
  const s = setup({ overrides: { webFetchesPerDay: 2 } });
  assert.deepEqual(await s.limiter.webFetch(WS), { ok: true });
  assert.deepEqual(await s.limiter.webFetch(WS), { ok: true });
  assert.equal(s.count('webFetches', '2026-12-21'), 2);
  const capped = await s.limiter.webFetch(WS);
  assert.ok(!capped.ok && /^This workspace reached its limit of 2 web pages a day/.test(capped.message) && !capped.unchecked);
  assert.equal(s.count('webFetches', '2026-12-21'), 2);
  assert.equal((await setup({ status: 'suspended' }).limiter.webFetch(WS)).ok, false);
  const down = await setup({ failRead: true }).limiter.webFetch(WS);
  assert.ok(!down.ok && down.unchecked === true);
});

test('web searches per run: the workspace cap, none when suspended or when the caps cannot be read', async () => {
  assert.equal(await setup().limiter.webSearchCap(WS), 5);
  assert.equal(await setup({ overrides: { webSearchesPerTurn: 2 } }).limiter.webSearchCap(WS), 2);
  assert.equal(await setup({ status: 'suspended' }).limiter.webSearchCap(WS), 0);
  assert.equal(await setup({ failRead: true }).limiter.webSearchCap(WS), 0);
});

test('what began may go on in an active workspace only, at any cap; a failed read says so', async () => {
  const full = setup();
  await full.fill('turns', 1_000_000);
  assert.deepEqual(await full.limiter.mayGoOn(WS), { ok: true });
  assert.match(String(((await setup({ status: 'suspended' }).limiter.mayGoOn(WS)) as { message: string }).message), /is suspended/);
  assert.match(String(((await setup({ status: 'deleting' }).limiter.mayGoOn(WS)) as { message: string }).message), /is being deleted/);
  assert.match(String(((await setup({ gone: true }).limiter.mayGoOn(WS)) as { message: string }).message), /does not exist/);
  await assert.rejects(setup({ failRead: true }).limiter.mayGoOn(WS), /connection refused/);
});

test('a sandbox that is not stopped yet after a restart still holds its time: a run waits for it, and gets no few seconds', async () => {
  // The restart lost what this object knew of the holds; the counters still have them.
  for (const [left, restarting] of [
    [5, true],
    [0, true],
    [5, false],
    [0, false],
  ] as const) {
    const s = setup({ restarting });
    await s.limiter.used(WS, 2 * 3600 - left);
    for (const answer of [await s.limiter.allow(WS, 'turn'), await s.limiter.beforeRun(WS, 'turn')]) {
      const got = answer.ok ? 'goes' : answer.busy ? 'waits' : 'over';
      assert.equal(got, restarting ? 'waits' : left > 0 ? 'goes' : 'over', `${left} s left, restarting ${restarting}`);
    }
  }
});

test('a run that starts with little of the day left says how much, and a run that goes counts with its time until now', async () => {
  const s = setup();
  const low = async (kind: 'turn' | 'job' = 'turn') => {
    const answer = await s.limiter.beforeRun(WS, kind, beside(0));
    assert.ok(answer.ok);
    return answer;
  };
  await s.fill('sandboxSeconds', 80 * 60);
  // 40 minutes are left, of which this run holds 10.
  const first = await low();
  assert.equal(first.lowTime, null);
  // 5 minutes later it is 35: the hold of the first run does not count as used.
  s.setClock('2026-12-21T14:15:00Z');
  assert.equal((await low()).lowTime, null);
  assert.deepEqual(await s.limiter.agentTime(WS), { usedSeconds: 85 * 60, totalSeconds: 7200, resetsAt: '2026-12-22T00:00:00.000Z' });
  // Both work for 3 minutes more: 29 are left.
  s.setClock('2026-12-21T14:18:00Z');
  const third = await low();
  assert.equal(third.lowTime, 'About 30 minutes of agent time are left today for this workspace. It starts again at 2026-12-22 00:00 UTC.');
  // At its end the real time takes the place of the hold.
  await s.limiter.used(WS, 8 * 60, first.held);
  assert.equal((await s.limiter.agentTime(WS))?.usedSeconds, (80 + 8 + 3) * 60);
  // The next day a hold of yesterday is not in the counters.
  s.setClock('2026-12-22T00:05:00Z');
  assert.equal((await s.limiter.agentTime(WS))?.usedSeconds, 20 * 60, 'two runs that go on count on the day they end');
});

test('a run that the day will cut because others hold the rest says how long it can take', async () => {
  const s = setup();
  await s.fill('sandboxSeconds', 88 * 60);
  for (const kind of ['job', 'turn'] as const) {
    const before = await s.limiter.beforeRun(WS, kind);
    assert.ok(before.ok && before.lowTime === null, '32 minutes are left');
  }
  const cut = await s.limiter.beforeRun(WS, 'turn');
  assert.ok(cut.ok);
  assert.equal(cut.deadline.ms, 7 * 60_000);
  assert.match(cut.lowTime!, /^About 7 minutes of agent time are left today for this answer\./);
});

test('a long answer that only the end of the day bounds has no line while enough is left', async () => {
  const s = setup({ overrides: { turnMinutes: 200 } });
  await s.fill('sandboxSeconds', 30);
  const alone = await s.limiter.beforeRun(WS, 'turn');
  assert.ok(alone.ok && alone.deadline.ms < 120 * 60_000);
  assert.equal(alone.lowTime, null);
});

test('on a short day an answer that its end cuts has the line too', async () => {
  const s = setup({ overrides: { sandboxHoursPerDay: 0.5 } });
  await s.fill('sandboxSeconds', 21 * 60);
  const alone = await s.limiter.beforeRun(WS, 'turn');
  assert.ok(alone.ok && alone.deadline.ms === 9 * 60_000);
  assert.match(alone.lowTime!, /^About 9 minutes of agent time are left today for this workspace\./);
});

test('after a restart of the object the holds that it stored do not count as used', async () => {
  const stored: { seconds: number; at: number }[] = [];
  const s = setup({ stored });
  await s.fill('sandboxSeconds', 65 * 60);
  // Two runs from before the restart: the counters have their holds, this limiter's memory does not.
  for (const seconds of [600, 900]) {
    await s.fill('sandboxSeconds', seconds);
    stored.push({ seconds, at: Date.parse(AT) - 60_000 });
  }
  assert.equal((await s.limiter.agentTime(WS))?.usedSeconds, 67 * 60);
  // One of this memory is not taken twice.
  const run = await s.limiter.beforeRun(WS, 'turn');
  assert.ok(run.ok && run.lowTime === null);
  stored.push({ ...run.held });
  assert.equal((await s.limiter.agentTime(WS))?.usedSeconds, 67 * 60);
});

test("today's agent time that cannot be read is said as that, with the reason in the log", async () => {
  const failing = setup({ failRead: true });
  assert.equal(await failing.limiter.agentTime(WS), null);
  assert.match(failing.logs[0]!, /connection refused/);
  assert.equal(await setup({ gone: true }).limiter.agentTime(WS), null);
});
