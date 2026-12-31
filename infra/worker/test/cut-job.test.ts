// A job that a restart of the platform cut off: the object says which model ran, so that the Workflow may ask for a report once more. Not
// after a restart of the object's own, not of a second try, and not when something about it is not known.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Workspace } from '../src/workspace.ts';
import { claudeLines, fakeSql, harness, type Harness, type Program } from './fakes.ts';
import { realLimiter } from './real-limits.ts';

const SCHEMA = { type: 'object', properties: {} };
const MODEL = { provider: 'claude', model: null } as const;
const CUT = { status: 'failed', error: 'The run of this job was cut off (the workspace restarted).' };
const MINUTE = 60_000;

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
const goesOn: Program = async ({ killed }) => killed;
const says =
  (structured: unknown): Program =>
  async ({ out }) => {
    for (const line of claudeLines('sess-j', '', structured)) out(line);
    return 0;
  };

/** The object after a restart: the same storage and the same container, and a new memory. */
const again = (first: Harness, sql: ReturnType<typeof fakeSql>, afterMs: number, more: Parameters<typeof harness>[0] = {}) => {
  const now = first.clock.now + afterMs;
  const deps = { sql, container: first.container, now: () => now, randomUUID: () => crypto.randomUUID(), ...more.deps };
  return harness({ ...more, deps });
};
const ask = (h: Harness, model?: Parameters<Workspace['runJob']>[3]) => h.workspace.runJob('job-1', 'Check', SCHEMA, model);

/** An object with a job that goes on, cut off after `afterMs`. */
async function cut(sql = fakeSql(), afterMs = 5 * MINUTE, second?: typeof MODEL) {
  const first = harness({ deps: { sql } });
  first.container.programs = [goesOn];
  void ask(first, second);
  await tick();
  assert.equal(first.container.execs.length > 0, true, 'the job runs');
  return { first, back: again(first, sql, afterMs) };
}

test('a cut job says which model ran, and its one second try runs once, with an answer of its own, after the first sandbox stopped', async () => {
  const { first, back } = await cut();
  assert.deepEqual(await ask(back), { ...CUT, cutModel: MODEL });
  assert.equal(first.container.running, false, 'the first sandbox is gone');
  const starts = first.container.starts.length;
  first.container.programs = [says({ said: 'All is well.' })];
  const done = { status: 'done', result: { said: 'All is well.' } };
  assert.deepEqual(await ask(back, MODEL), done);
  assert.deepEqual(await ask(back, MODEL), done, 'asked again: the stored answer');
  assert.equal(first.container.starts.length, starts + 1);
  assert.deepEqual(await ask(back), { ...CUT, cutModel: MODEL }, 'the first one keeps its answer');
});

test('a cut second try says nothing of a model: there is no third', async () => {
  const { back } = await cut(fakeSql(), 5 * MINUTE, MODEL);
  assert.deepEqual(await ask(back, MODEL), CUT);
});

test('after a restart of its own there is no second try, also when the storage did not take the mark of it', async () => {
  for (const takesMark of [true, false]) {
    const store = fakeSql();
    const sql: typeof store = {
      exec(query, ...bindings) {
        if (!takesMark && /^INSERT INTO meta/.test(query) && bindings[0] === 'own_restart') throw new Error('the storage is full');
        return store.exec(query, ...bindings);
      },
    };
    const first = harness({ deps: { sql } });
    first.container.helper = () => ({ code: 0, never: true });
    void ask(first);
    await tick();
    first.clock.now += 61 * MINUTE;
    await first.workspace.alarm();
    assert.deepEqual(first.restarts, ['a run hangs']);
    first.container.helper = null;
    assert.deepEqual(await ask(again(first, sql, 1000)), CUT, `mark: ${takesMark}`);
  }
});

test('a young job beside a chat that hung has no second try', async () => {
  const sql = fakeSql();
  const first = harness({ apart: true, deps: { sql } });
  first.container.helper = () => ({ code: 0, never: true });
  await first.send('chat-1', 'Hi');
  await tick();
  first.clock.now += 54 * MINUTE;
  first.jobContainer.programs = [goesOn];
  void ask(first);
  await tick();
  // The object was stopped before its own restart: only the age of the chat's run says that something hung.
  first.container.helper = null;
  assert.deepEqual(await ask(again(first, sql, 2 * MINUTE, { apart: first.jobContainer })), CUT);
});

test('marks that cannot be read, and a job whose model was not stored: no second try, and the object starts', async () => {
  for (const broken of ['own_restart', 'last_job']) {
    const store = fakeSql();
    let refuses = false;
    const sql: typeof store = {
      exec(query, ...bindings) {
        if (refuses && /FROM meta/.test(query) && /^SELECT/.test(query) && bindings[0] === broken) throw new Error('not readable');
        return store.exec(query, ...bindings);
      },
    };
    const first = harness({ deps: { sql } });
    first.container.programs = [goesOn];
    void ask(first);
    await tick();
    refuses = true;
    assert.deepEqual(await ask(again(first, sql, MINUTE)), CUT, broken);
  }
  // A job from before this version of the object, or one whose mark was not written.
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  first.container.programs = [goesOn];
  void ask(first);
  await tick();
  sql.exec("DELETE FROM meta WHERE key = 'last_job'");
  assert.deepEqual(await ask(again(first, sql, MINUTE)), CUT);
});

test('a job that had its answer before the restart keeps it', async () => {
  const sql = fakeSql();
  const first = harness({ deps: { sql } });
  first.container.programs = [says({ said: 'All is well.' })];
  await ask(first);
  // Its run is still open in the storage, as when the restart comes between the answer and the end of the run.
  sql.exec("UPDATE runs SET status = 'running'");
  const starts = first.container.starts.length;
  assert.deepEqual(await ask(again(first, sql, MINUTE)), { status: 'done', result: { said: 'All is well.' } });
  assert.equal(first.container.starts.length, starts);
});

test("what the cut run held in the day's limits is back before the second try asks, and the second try counts once", async () => {
  const clock = { now: Date.parse('2026-12-21T14:00:00Z') };
  const now = () => clock.now;
  let current: Workspace | null = null;
  const limits = realLimiter({}, { now, workspace: () => current! });
  const minutes = async () => (await limits.today('sandboxSeconds')) / 60;
  const sql = fakeSql();
  const first = harness({ limiter: limits.limiter, deps: { sql, now } });
  current = first.workspace;
  first.container.programs = [goesOn];
  void ask(first);
  await tick();
  assert.equal(await minutes(), 25, 'it holds the most that it can take');
  assert.equal(await limits.today('jobs'), 1);
  clock.now += 5 * MINUTE;

  // The stop of the old sandbox takes a moment, and the second try comes meanwhile.
  const destroy = first.container.destroy.bind(first.container);
  first.container.destroy = async (reason) => (await tick(), destroy(reason));
  const after = realLimiter({}, { now, workspace: () => current!, counters: limits.counters }).limiter;
  const seen: number[] = [];
  const allow = after.allow.bind(after);
  after.allow = async (...args) => (seen.push(await minutes()), allow(...args));
  const back = harness({ limiter: after, deps: { sql, container: first.container, now, randomUUID: () => crypto.randomUUID() } });
  current = back.workspace;
  first.container.programs = [says({ said: 'All is well.' })];
  const [one, same] = await Promise.all([ask(back, MODEL), ask(back, MODEL)]);
  assert.deepEqual([one.status, same.status].toSorted(), ['busy', 'done']);
  await back.settle();
  assert.equal(seen[0], 5, 'only the minutes that the first run took');
  assert.equal(await minutes(), 5, 'the second try took no time of this clock, and holds nothing any more');
  assert.equal(await limits.today('jobs'), 2);
});
