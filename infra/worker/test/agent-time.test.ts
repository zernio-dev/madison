// Today's agent time as a person reads it in Settings: the real limiter on the real object, over a restart of the object while runs go.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Workspace } from '../src/workspace.ts';
import { fakeSql, harness } from './fakes.ts';
import { realLimiter } from './real-limits.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

test('runs that go count with the time they took, before a restart of the object, during it and after it', async () => {
  const clock = { now: Date.parse('2026-12-21T14:00:00Z') };
  let current: Workspace | null = null;
  const now = () => clock.now;
  const first = realLimiter({}, { now, workspace: () => current! });
  const minutes = async () => {
    const time = await current!.agentTime();
    assert.ok(time.ok);
    return time.usedSeconds / 60;
  };
  const sql = fakeSql();
  await first.fill('sandboxSeconds', 65 * 60);

  const before = harness({ chats: 2, apart: true, limiter: first.limiter, deps: { sql, now } });
  current = before.workspace;
  const containers = [before.container, ...before.chatContainers, before.jobContainer];
  for (const container of containers) container.programs = [async ({ killed }) => killed];
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) assert.equal(await before.send(chat, 'Hi'), null);
  void before.workspace.runJob('job-1', 'Check', { type: 'object', properties: {} });
  await tick();
  assert.equal(before.workspace.heldTime.length, 4);
  clock.now += 2 * 60_000;
  assert.equal(await minutes(), 65 + 4 * 2);

  // The new object knows the holds from its storage only, until the old sandboxes stop.
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  for (const container of containers) {
    const destroy = container.destroy.bind(container);
    container.destroy = async (reason) => {
      await gate;
      await destroy(reason);
    };
  }
  const after = harness({
    chats: before.chatContainers,
    apart: before.jobContainer,
    limiter: realLimiter({}, { now, workspace: () => current!, counters: first.counters }).limiter,
    deps: { sql, container: before.container, now },
  });
  current = after.workspace;
  await tick();
  assert.equal(after.workspace.restarting, true);
  assert.ok((await first.today('sandboxSeconds')) > 100 * 60, 'the counters still have the holds');
  assert.equal(await minutes(), 65 + 4 * 2);
  open();
  await tick();
  await after.settle();
  assert.deepEqual([after.workspace.restarting, after.workspace.heldTime], [false, []]);
  assert.equal(await minutes(), 65 + 4 * 2);
});
