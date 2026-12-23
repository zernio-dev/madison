// The sandbox of another object (sandbox-host.ts), driven as the workspace object's own (sandbox-remote.ts). The link between
// the two copies every argument, as RPC does: what cannot be copied (a hook, a stream of another kind) fails here too.

import './long-timers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INACTIVITY_MS } from '../src/config.ts';
import { SandboxLane } from '../src/sandbox-lane.ts';
import { SandboxHost, type SandboxHostRpc, sandboxName } from '../src/sandbox-host.ts';
import { apart, RemoteContainer, remoteHook, remoteLane } from '../src/sandbox-remote.ts';
import type { HookProps } from '../src/outbound.ts';
import type { FetcherLike } from '../src/ports.ts';
import { FakeBackups, FakeContainer, FakeMounts, mark, memory, type Program, remoteSandbox } from './fakes.ts';

const START = { image: 'chosen-by-the-caller', instance: 'basic', enableInternet: false } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function make({
  name = sandboxName('w1', 'job'),
  workspaceId = 'w1',
  beatMs = 60_000,
  program,
}: Partial<{ name: string; workspaceId: string; beatMs: number; program: Program }> = {}) {
  const container = new FakeContainer();
  if (program) container.programs = [program];
  const mounts = new FakeMounts(container);
  const hooks: HookProps[] = [];
  const hook = (props: HookProps): FetcherLike => {
    hooks.push(props);
    return { fetch: async () => new Response(`${props.workspaceId} ${props.route}`) };
  };
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const { remote, calls } = remoteSandbox({ container, mounts, hook, name, workspaceId: () => workspaceId, log, beatMs });
  return { container, mounts, hooks, calls, logs, remote };
}

test('a program runs in the other object: its input, its output as it comes, its exit code and its stop', async () => {
  const { container, remote } = make({
    program: async ({ exec, out, killed }) => {
      out(`got ${exec.stdin} in ${exec.options.cwd}`);
      return killed;
    },
  });
  remote.start(START);
  assert.equal(remote.running, true);
  const stdin = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('the '));
      c.enqueue(new TextEncoder().encode('prompt'));
      c.close();
    },
  });
  const proc = await remote.exec(['claude', '-p'], { cwd: '/workspace', env: { A: '1' }, stdin, stdout: 'pipe', stderr: 'pipe' });
  const reader = proc.stdout!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'got the prompt in /workspace\n');
  assert.deepEqual(container.execs[0]!.options.env, { A: '1' });
  proc.kill(15);
  assert.equal(await proc.exitCode, 143);
  await remote.destroy('done');
  assert.equal(remote.running, false);
  assert.deepEqual(container.destroyed, ['done']);
});

test("the image and the closed network are the sandbox object's own", async () => {
  const { container, remote } = make();
  remote.start({ ...START, enableInternet: true as unknown as false, labels: { workspace: 'w1' } });
  await remote.setInactivityTimeout(INACTIVITY_MS);
  assert.deepEqual(container.starts, [{ image: 'agent@sha256:1', instance: 'basic', enableInternet: false, labels: { workspace: 'w1' } }]);
  await remote.destroy();
});

test('requests of the sandbox reach the hook with its props, in the order of the intercepts', async () => {
  const { container, hooks, remote } = make();
  remote.start(START);
  await remote.interceptOutboundHttp('ai.madison.internal', remoteHook({ workspaceId: 'w1', route: 'ai' }));
  await remote.mountBrain('w1');
  await remote.interceptAllOutboundHttp(remoteHook({ workspaceId: 'w1', route: 'deny' }));
  await remote.interceptOutboundHttps('*', remoteHook({ workspaceId: 'w1', route: 'deny' }));
  assert.equal(await (await container.request('http://ai.madison.internal/x')).text(), 'w1 ai');
  assert.equal(await (await container.request('http://example.com/')).text(), 'w1 deny');
  assert.equal(await (await container.request('https://example.com/')).text(), 'w1 deny');
  assert.deepEqual(
    hooks.map((h) => h.route),
    ['ai', 'deny', 'deny'],
  );
  await assert.rejects(remote.interceptAllOutboundHttp({ fetch: async () => new Response('mine') }), /named by its props/);
  await remote.destroy();
});

test("a chat's HOME goes in and out through the sandbox's own object; the sandbox of jobs, another workspace and an old start have no way", async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const backups = new FakeBackups(container);
  const from: string[] = [];
  const make = (name: string) =>
    new SandboxHost({
      name,
      container,
      mounts,
      homes: (workspaceId) => (from.push(workspaceId), backups),
      hook: () => ({ fetch: async () => new Response() }),
      image: 'agent',
      stub: (process) => process,
      closed: mark(),
    });
  const host = make('w1:chat-2');
  await host.start('w1', START, INACTIVITY_MS, 'one');
  await host.interceptHomes('w1', 'one');
  const record = await host.saveHome('w1', { dir: '/home/agent', name: 'chat-1' }, 'one');
  await host.restoreHome('w1', record, '/home/agent', 'one');
  assert.deepEqual(backups.calls, ['intercept', 'backup /home/agent', 'restore backup-1 /home/agent']);
  assert.deepEqual([...new Set(from)], ['w1']);
  const none = async (one: SandboxHost, workspaceId: string, startId: string, why: RegExp) => {
    await assert.rejects(one.interceptHomes(workspaceId, startId), why);
    await assert.rejects(one.saveHome(workspaceId, { dir: '/home/agent' }, startId), why);
    await assert.rejects(one.restoreHome(workspaceId, record, undefined, startId), why);
  };
  await none(host, 'w2', 'one', /another workspace/);
  await none(host, 'w1', 'old', /./);
  await host.destroy('w1', 'over', 'one');
  const job = make('w1:job');
  await job.start('w1', START, INACTIVITY_MS, 'two');
  await none(job, 'w1', 'two', /no saved chats/);
  assert.equal(backups.calls.length, 3);
});

test('a sandbox that is closed for good waits for the save of a HOME that it still does, and takes no new one', async () => {
  const container = new FakeContainer();
  const backups = new FakeBackups(container);
  const host = new SandboxHost({
    name: 'w1:chat-2',
    container,
    mounts: new FakeMounts(container),
    homes: () => backups,
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  await host.start('w1', START, INACTIVITY_MS, 'one');
  const said: string[] = [];
  let end!: () => void;
  backups.backup = async () => {
    await new Promise<void>((resolve) => (end = resolve));
    said.push('saved');
    throw new Error('the container is gone');
  };
  const save = host.saveHome('w1', { dir: '/home/agent' }, 'one').catch(() => said.push('refused'));
  const closed = host.close('w1', 'the workspace is deleted').then(() => said.push('closed'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([said, container.running], [[], false]);
  end();
  await Promise.all([save, closed]);
  assert.equal(said[0], 'saved');
  assert.ok(said.includes('closed'));
  await assert.rejects(host.saveHome('w1', { dir: '/home/agent' }, 'one'), /is deleted/);
});

test('one workspace never reaches the sandbox of another, by any call', async () => {
  const { container, remote } = make({ workspaceId: 'w2' });
  remote.start(START);
  await assert.rejects(remote.exec(['true']), /another workspace/);
  await assert.rejects(remote.mountBrain('w2'), /another workspace/);
  await assert.rejects(remote.interceptAllOutboundHttp(remoteHook({ workspaceId: 'w2', route: 'deny' })), /another workspace/);
  await assert.rejects(remote.destroy(), /another workspace/);
  await assert.rejects(remote.sync(), /another workspace/);
  assert.deepEqual([container.starts, container.execs, container.destroyed], [[], [], []]);
  // Its own sandbox, with the hook of another workspace: that hook reads the other's keys.
  const own = make();
  own.remote.start(START);
  await assert.rejects(
    own.remote.interceptOutboundHttp('ai.madison.internal', remoteHook({ workspaceId: 'w2', route: 'ai' })),
    /another workspace/,
  );
  assert.deepEqual(own.hooks, []);
  await own.remote.destroy();
});

test('a start that fails is told by the next call, and the next run stops first and starts again', async () => {
  const { container, remote } = make();
  const start = container.start.bind(container);
  container.start = () => {
    container.start = start;
    throw new Error('no room for it now');
  };
  remote.start(START);
  await assert.rejects(remote.setInactivityTimeout(INACTIVITY_MS), /no room for it now/);
  assert.equal(remote.running, true, 'what runs there is not known: a stop comes first');
  await remote.destroy('set up again');
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  assert.equal(container.starts.length, 1);
  await remote.destroy();
});

test('the beat asks while the sandbox runs, sees one that stopped by itself, and ends with the sandbox', async () => {
  const { container, calls, remote } = make({ beatMs: 2 });
  remote.start(START);
  await settle();
  const beats = calls.filter((c) => c === 'running').length;
  assert.ok(beats > 0);
  assert.equal(remote.running, true);
  container.running = false;
  await settle();
  assert.equal(remote.running, false);
  const after = calls.length;
  await settle();
  assert.equal(calls.length, after, 'no beat after the sandbox stopped');
});

test('a stop that fails leaves the sandbox as running and keeps it alive no longer', async () => {
  const { container, calls, remote } = make({ beatMs: 2 });
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  container.destroy = async () => {
    throw new Error('not reachable');
  };
  await assert.rejects(remote.destroy('x'), /not reachable/);
  assert.equal(remote.running, true);
  const after = calls.length;
  await settle();
  assert.equal(calls.length, after);
});

test('after a restart the workspace object asks what runs, and can stop it', async () => {
  const { container, remote } = make();
  container.running = true;
  assert.equal(remote.running, false);
  assert.equal(await remote.sync(), true);
  await remote.destroy('left running by a restart');
  assert.deepEqual(container.destroyed, ['left running by a restart']);
});

test('a program ends when a beat finds its container gone, though nobody told its exit', async () => {
  const { container, remote } = make({ beatMs: 2, program: async () => new Promise<number>(() => {}) });
  remote.start(START);
  const proc = await remote.exec(['claude', '-p'], { stdout: 'pipe' });
  container.running = false;
  await assert.rejects(proc.exitCode, /stopped by itself/);
});

test('what cannot be asked counts as running, so a stop comes before the next start', async () => {
  const { container, remote } = make({ workspaceId: 'w1', name: 'w1:other' });
  await assert.rejects(remote.sync());
  assert.equal(remote.running, true);
  assert.deepEqual(container.starts, []);
});

test('a start that hangs does not hold up its stop, and one that comes through after it is stopped too', async () => {
  const { container, remote } = make();
  const start = container.start.bind(container);
  let come!: () => void;
  const gate = new Promise<void>((resolve) => (come = resolve));
  container.setInactivityTimeout = () => gate;
  remote.start(START);
  await settle();
  await remote.destroy('too slow');
  assert.deepEqual(container.destroyed, ['too slow']);
  // The platform had it on its way.
  start(START);
  come();
  await settle();
  assert.equal(container.running, false);
});

test('a stop that ends late says nothing about the container that started after it', async () => {
  const { container, remote } = make();
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  const destroy = container.destroy.bind(container);
  let finish!: () => void;
  container.destroy = () => new Promise<void>((resolve) => (finish = resolve));
  const late = remote.destroy('hangs');
  await settle();
  container.destroy = destroy;
  await remote.destroy('again');
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  finish();
  await late;
  assert.equal(remote.running, true);
  await remote.destroy();
});

test('a start that takes long is no container that is gone: it still counts as running, and is stopped', async () => {
  const { container, remote } = make({ beatMs: 2 });
  let come!: () => void;
  const start = container.start.bind(container);
  container.start = () => {};
  container.setInactivityTimeout = () => new Promise<void>((resolve) => (come = resolve));
  remote.start(START);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(remote.running, true);
  start(START);
  come();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(remote.running, true);
  await remote.destroy('over');
  assert.deepEqual(container.destroyed, ['over']);
});

test('a stop that arrives late does not stop the container that started after it', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const hook = (): FetcherLike => ({ fetch: async () => new Response() });
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts,
    homes: () => new FakeBackups(container),
    hook,
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  await host.start('w1', START, INACTIVITY_MS, 'one');
  await host.destroy('w1', 'the first stop', 'one');
  await host.start('w1', START, INACTIVITY_MS, 'two');
  await host.destroy('w1', 'the first stop, late', 'one');
  assert.equal(container.running, true);
  // The workspace object restarted: it does not know the start, and stops what runs.
  await host.destroy('w1', 'left running');
  assert.deepEqual(container.destroyed, ['the first stop', 'left running']);
});

test('a start that arrives after its own stop starts nothing, and a container that nobody knows makes room for a new one', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const hook = (): FetcherLike => ({ fetch: async () => new Response() });
  const make = () =>
    new SandboxHost({
      name: 'w1:job',
      container,
      mounts,
      homes: () => new FakeBackups(container),
      hook,
      image: 'agent',
      stub: (process) => process,
      closed: mark(),
    });
  const host = make();
  await host.destroy('w1', 'gave up', 'one');
  await assert.rejects(host.start('w1', START, INACTIVITY_MS, 'one'), /stopped before it ran/);
  assert.equal(await host.running('w1'), false);
  await host.start('w1', START, INACTIVITY_MS, 'two');
  assert.equal(await host.running('w1'), 'two');
  // The object restarts, and its container runs on.
  const again = make();
  assert.equal(await again.running('w1'), null);
  await again.start('w1', START, INACTIVITY_MS, 'three');
  assert.deepEqual(container.destroyed, ['an older start']);
  assert.equal(await again.running('w1'), 'three');
});

test('each stop names its start, also after a restart of the workspace object', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts,
    homes: () => new FakeBackups(container),
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  const stops: (string | undefined)[] = [];
  const link: SandboxHostRpc = {
    start: (...args) => host.start(...args),
    running: (...args) => host.running(...args),
    exec: (...args) => host.exec(...args),
    intercept: (...args) => host.intercept(...args),
    mountBrain: (...args) => host.mountBrain(...args),
    interceptHomes: (...args) => host.interceptHomes(...args),
    saveHome: (...args) => host.saveHome(...args),
    restoreHome: (...args) => host.restoreHome(...args),
    destroy: async (ws, reason, startId) => {
      stops.push(startId);
      await host.destroy(ws, reason, startId);
    },
    close: (...args) => host.close(...args),
  };
  const lastStart = memory();
  const options = { host: () => link, workspaceId: () => 'w1', lastStart, inactivityMs: INACTIVITY_MS, log: () => {} };
  const first = new RemoteContainer(options);
  first.start(START);
  await first.setInactivityTimeout(INACTIVITY_MS);
  const second = new RemoteContainer(options);
  assert.equal(await second.sync(), true);
  await second.destroy('left running');
  await first.destroy('late');
  assert.equal(typeof stops[0], 'string');
  assert.equal(stops[0], stops[1]);
  assert.equal(container.running, false);
});

test('a stop that failed is told again by the start it is for, so that start does not take the place of a newer one', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts,
    homes: () => new FakeBackups(container),
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  let arrive!: () => void;
  const onItsWay = new Promise<void>((resolve) => (arrive = resolve));
  let slow = true;
  let lost = true;
  const link: SandboxHostRpc = {
    start: async (...args) => {
      if (slow) {
        slow = false;
        await onItsWay;
      }
      return host.start(...args);
    },
    running: (...args) => host.running(...args),
    exec: (...args) => host.exec(...args),
    intercept: (...args) => host.intercept(...args),
    mountBrain: (...args) => host.mountBrain(...args),
    interceptHomes: (...args) => host.interceptHomes(...args),
    saveHome: (...args) => host.saveHome(...args),
    restoreHome: (...args) => host.restoreHome(...args),
    destroy: async (...args) => {
      if (lost) {
        lost = false;
        throw new Error('no answer');
      }
      return host.destroy(...args);
    },
    close: (...args) => host.close(...args),
  };
  const remote = new RemoteContainer({
    host: () => link,
    workspaceId: () => 'w1',
    lastStart: memory(),
    inactivityMs: INACTIVITY_MS,
    log: () => {},
  });
  const meta = new Map<string, string>();
  const lane = new SandboxLane({
    prefix: 'job_',
    sandbox: remoteLane(remote),
    meta: (key) => meta.get(key) ?? null,
    setMeta: (key, value) => void (value === null ? meta.delete(key) : meta.set(key, value)),
    used: () => {},
    now: () => 0,
    stuck: () => {},
    waitUntil: () => {},
    log: () => {},
  });
  lane.started(60_000);
  remote.start(START);
  const late = remote.exec(['old']);
  late.catch(() => {});
  await lane.stop('gave up');
  assert.equal(lane.stuck, true);
  assert.equal(await lane.settled(), true);
  // A newer run has its container when the old start arrives.
  await lane.clear();
  lane.started(60_000);
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  const mine = await host.running('w1');
  arrive();
  await settle();
  assert.equal(await host.running('w1'), mine);
  assert.deepEqual([container.starts.length, container.destroyed.length], [1, 0]);
  await assert.rejects(late);
  await lane.stop('the job ended');
  assert.equal(container.running, false);
});

test('a command of a run that was stopped does not go into the container of the next run', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts,
    homes: () => new FakeBackups(container),
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  let answer!: () => void;
  const slow = new Promise<void>((resolve) => (answer = resolve));
  let starts = 0;
  const link: SandboxHostRpc = {
    start: async (...args) => {
      await host.start(...args);
      if (++starts === 1) await slow;
    },
    running: (...args) => host.running(...args),
    exec: (...args) => host.exec(...args),
    intercept: (...args) => host.intercept(...args),
    mountBrain: (...args) => host.mountBrain(...args),
    interceptHomes: (...args) => host.interceptHomes(...args),
    saveHome: (...args) => host.saveHome(...args),
    restoreHome: (...args) => host.restoreHome(...args),
    destroy: (...args) => host.destroy(...args),
    close: (...args) => host.close(...args),
  };
  const remote = new RemoteContainer({
    host: () => link,
    workspaceId: () => 'w1',
    lastStart: memory(),
    inactivityMs: INACTIVITY_MS,
    log: () => {},
  });
  remote.start(START);
  const old = assert.rejects(remote.exec(['old']), /this sandbox was stopped/);
  await remote.destroy('stopped');
  remote.start(START);
  await remote.setInactivityTimeout(INACTIVITY_MS);
  answer();
  await old;
  assert.deepEqual(container.execs, []);
  assert.equal(container.running, true);
  await remote.destroy();
});

test('a command that was sent to a sandbox which is gone does not run in the next one, nor its mount or its way to the hook', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts,
    homes: () => new FakeBackups(container),
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  await host.start('w1', START, INACTIVITY_MS, 'one');
  await host.destroy('w1', 'stopped', 'one');
  await host.start('w1', START, INACTIVITY_MS, 'two');
  const late = /for a sandbox that was stopped/;
  const props = { workspaceId: 'w1', route: 'ai' } as const;
  await assert.rejects(host.exec('w1', ['old'], {}, 'one'), late);
  await assert.rejects(host.intercept('w1', { kind: 'all-http' }, props, 'one'), late);
  await assert.rejects(host.mountBrain('w1', 'one'), late);
  assert.deepEqual([container.execs, container.intercepts, mounts.mounts], [[], [], []]);
  await host.intercept('w1', { kind: 'all-http' }, props, 'two');
  assert.equal(container.intercepts.length, 1);
});

test('after a restart of the workspace object its stop still names the start that was on its way', async () => {
  const lastStart = memory();
  const stops: (string | undefined)[] = [];
  let id = '';
  const link = {
    start: async (_ws: string, _options: unknown, _ms: number, startId: string) => void (id = startId),
    running: async () => false,
    destroy: async (_ws: string, _reason: string, startId?: string) => void stops.push(startId),
  } as unknown as SandboxHostRpc;
  const options = { host: () => link, workspaceId: () => 'w1', lastStart, inactivityMs: INACTIVITY_MS, log: () => {} };
  new RemoteContainer(options).start(START);
  const next = new RemoteContainer(options);
  assert.equal(await next.sync(), false);
  await next.destroy('left running');
  assert.deepEqual(stops, [id]);
});

test('JOB_SANDBOX: only shared, however it is typed, takes the sandbox of its own away', () => {
  assert.deepEqual(['shared', ' Shared ', 'SHARED', 'own', '', undefined].map(apart), [false, false, false, true, true, true]);
});

test('a start that is stopped while it waits for the end of an older container starts nothing', async () => {
  const container = new FakeContainer();
  const host = new SandboxHost({
    name: 'w1:job',
    container,
    mounts: new FakeMounts(container),
    homes: () => new FakeBackups(container),
    hook: () => ({ fetch: async () => new Response() }),
    image: 'agent',
    stub: (process) => process,
    closed: mark(),
  });
  await host.start('w1', START, INACTIVITY_MS, 'one');
  const destroy = container.destroy.bind(container);
  let end!: () => void;
  const slow = new Promise<void>((resolve) => (end = resolve));
  container.destroy = async (reason) => {
    await slow;
    await destroy(reason);
  };
  const two = assert.rejects(host.start('w1', START, INACTIVITY_MS, 'two'), /stopped before it ran/);
  await host.destroy('w1', 'gave up', 'two');
  end();
  await two;
  assert.deepEqual([container.running, container.starts.length], [false, 1]);
});

test('the sandbox of a deleted workspace starts no more, also after a restart of its object, and only its own workspace closes it', async () => {
  const container = new FakeContainer();
  const mounts = new FakeMounts(container);
  const hook = (): FetcherLike => ({ fetch: async () => new Response() });
  const closed = mark();
  const make = () =>
    new SandboxHost({
      name: 'w1:job',
      container,
      mounts,
      homes: () => new FakeBackups(container),
      hook,
      image: 'agent',
      stub: (process) => process,
      closed,
    });
  const host = make();
  await host.start('w1', START, INACTIVITY_MS, 'one');
  await assert.rejects(host.close('w2', 'deleted'), /belongs to another workspace/);
  assert.equal(container.running, true);
  const destroy = container.destroy.bind(container);
  let end!: () => void;
  const slow = new Promise<void>((resolve) => (end = resolve));
  container.destroy = async (reason) => {
    await slow;
    await destroy(reason);
  };
  // A start that waits for the end of the older container when the delete comes.
  const two = assert.rejects(host.start('w1', START, INACTIVITY_MS, 'two'), /is deleted/);
  const gone = host.close('w1', 'deleted');
  end();
  await Promise.all([two, gone]);
  assert.equal(container.running, false);
  await assert.rejects(make().start('w1', START, INACTIVITY_MS, 'three'), /is deleted/);
  assert.equal(container.starts.length, 1);
});

test('a call that waits for a start that hangs ends when the workspace is deleted', async () => {
  const link = {
    start: () => new Promise<void>(() => {}),
    close: async () => {},
  } as unknown as SandboxHostRpc;
  const options = { host: () => link, workspaceId: () => 'w1', lastStart: memory(), inactivityMs: INACTIVITY_MS, log: () => {} };
  const remote = new RemoteContainer(options);
  remote.start(START);
  const waits = assert.rejects(remote.setInactivityTimeout(INACTIVITY_MS), /the sandbox stopped/);
  await remote.close('deleted');
  await waits;
  assert.equal(remote.running, false);
});
