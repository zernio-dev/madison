// Today's agent time in the counters: the real limiter on the real object, over a restart of the object while runs go.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Workspace } from '../src/workspace.ts';
import { fakeSql, harness } from './fakes.ts';
import { realLimiter } from './real-limits.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

test('runs that go hold their time, also over a restart of the object, and then count with the time they took', async () => {
  const clock = { now: Date.parse('2026-12-21T14:00:00Z') };
  let current: Workspace | null = null;
  const now = () => clock.now;
  const first = realLimiter({}, { now, workspace: () => current! });
  const minutes = async () => (await first.today('sandboxSeconds')) / 60;
  const sql = fakeSql();
  await first.fill('sandboxSeconds', 65 * 60);

  const before = harness({ chats: 2, apart: true, limiter: first.limiter, deps: { sql, now } });
  current = before.workspace;
  const containers = [before.container, ...before.chatContainers, before.jobContainer];
  for (const container of containers) container.programs = [async ({ killed }) => killed];
  for (const chat of ['chat-1', 'chat-2', 'chat-3']) assert.equal(await before.send(chat, 'Hi'), null);
  void before.workspace.runJob('job-1', 'Check', { type: 'object', properties: {} });
  await tick();
  const held = await minutes();
  assert.ok(held > 65 + 4 * 2, 'each run holds the most that it can take');
  clock.now += 2 * 60_000;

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
  assert.equal(await minutes(), held, 'the counters still have the holds');
  open();
  await tick();
  await after.settle();
  assert.equal(after.workspace.restarting, false);
  assert.equal(await minutes(), 65 + 4 * 2);
});
