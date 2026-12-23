// One sandbox slot of a workspace: its container, the run in it, and the account of its time. A workspace has a lane for each
// sandbox that can run at once; one run at a time goes in a lane. What a run does in its sandbox is in workspace.ts.
//
// The account is in the object's SQLite, so a restart of the object still counts it: when the sandbox started, the latest end
// its run can have, when the hook last saw it, and the time that its run held in the limiter. Each lane has its own keys.

import type { HookProps } from './outbound.ts';
import type { ContainerLike, FetcherLike, HomeCopies, MountsLike, SandboxHold } from './ports.ts';

const SEEN_EVERY_MS = 30_000;
/** A stop that takes longer failed: it is tried again (`stuck`). */
const STOP_MS = 30_000;
/** A leftover found stopped counts this long after it was last seen (a tool can run without a call through the hook). */
const SEEN_SLACK_MS = 5 * 60_000;

/** A sandbox as a lane uses it: the workspace object's own container, or one of another object (sandbox-remote.ts). */
export type LaneSandbox = {
  container: ContainerLike;
  mounts: MountsLike;
  /** The saved HOMEs of the chats, in and out of this sandbox. */
  homes: HomeCopies;
  /** The hook's entrypoint for one route, with props from the workspace object (never from the sandbox). */
  hook(props: HookProps): FetcherLike;
  /** Asks what runs, for a container that this object does not see by itself. */
  sync?(): Promise<boolean>;
  /** Stops a container that this object does not see by itself, and lets none start there any more. */
  close?(reason: string): Promise<void>;
};

export type LaneDeps = {
  /** Before the names of the lane's keys: '' for the workspace object's own container. */
  prefix: string;
  sandbox: LaneSandbox;
  meta(key: string): string | null;
  setMeta(key: string, value: string | null): void;
  /** Tells the limiter how long the sandbox ran, in place of what its run held. */
  used(seconds: number, held: SandboxHold | undefined): void;
  now(): number;
  /** How long a stop may take (STOP_MS). */
  stopMs?: number;
  /** A stop failed: somebody must call `retry` later (the object's alarm). */
  stuck(): void;
  waitUntil(promise: Promise<unknown>): void;
  log(line: string): void;
};

/** The sandbox, or the way to it, was lost in the middle of a call: `running` can still say that it runs, until the next beat. */
export class SandboxLostError extends Error {
  override name = 'SandboxLostError';
}

export class SandboxLane<Run> {
  readonly container: ContainerLike;
  readonly mounts: MountsLike;
  readonly homes: HomeCopies;
  readonly hook: LaneSandbox['hook'];
  /** The run that goes in this lane now. */
  run: Run | null = null;
  /** The last run of this lane, to its last write: it never rejects. */
  going: Promise<unknown> = Promise.resolve();
  /**
   * What the sandbox was set up for: `job`, or `chat <id>` (it holds the HOME of that chat). Null when it must be set up again (stopped, or
   * set up before a restart).
   */
  ready: string | null = null;
  /**
   * The last stop of its sandbox failed, so it may still run. It keeps its time and its hold until a stop works, and no run goes in
   * this lane before that: until the latest end that its run could have (`failed`).
   */
  stuck = false;
  /** The stop that goes now of a sandbox that a restart of the object, or a stop that failed, left running. */
  private leftover: Promise<void> | null = null;
  /** When the hook's sight of the sandbox was last written. */
  private seenAt = Number.NEGATIVE_INFINITY;
  private readonly deps: LaneDeps;

  constructor(deps: LaneDeps) {
    this.deps = deps;
    this.container = deps.sandbox.container;
    this.mounts = deps.sandbox.mounts;
    this.homes = deps.sandbox.homes;
    this.hook = (props) => deps.sandbox.hook(props);
    // A sandbox that was started before a restart, and not seen stopped: stopped now, and its time counted.
    if (this.get('since') !== null) this.stopAgain();
    else this.releaseHold();
  }

  private stopAgain(): void {
    const stop = this.stopLeftover().finally(() => {
      if (this.leftover === stop) this.leftover = null;
    });
    this.leftover = stop;
    this.deps.waitUntil(stop);
  }

  /** Stops a sandbox again whose stop failed (from the object's alarm). */
  retry(): void {
    if (this.stuck && !this.leftover) this.stopAgain();
  }

  /** Stops the container of a free lane that still runs: its stop was given up (`failed`). */
  stopLeft(): void {
    if (!this.run && !this.restarting && this.container.running) this.stopAgain();
  }

  private get(name: 'since' | 'until' | 'seen' | 'held'): string | null {
    return this.deps.meta(`${this.deps.prefix}sandbox_${name}`);
  }
  private set(name: 'since' | 'until' | 'seen' | 'held', value: string | null): void {
    this.deps.setMeta(`${this.deps.prefix}sandbox_${name}`, value);
  }

  private async stopLeftover(): Promise<void> {
    // Still running: it ran until now (at most up to its bound). Stopped: up to a little after it was last seen.
    let running = this.container.running;
    try {
      // Not known: taken as running, so it is stopped, and its time counts up to its bound at most.
      const sync = this.deps.sandbox.sync;
      if (sync) running = await this.inTime(sync.call(this.deps.sandbox)).catch(() => true);
      // Also when nothing runs there: a start still on its way must find that it was stopped.
      if (running || sync) await this.destroy('left running');
    } catch (err) {
      this.failed(err as Error);
      return;
    }
    this.stuck = false;
    this.ready = null;
    this.stopped(running ? 'running' : 'stopped');
  }

  private failed(err: Error): void {
    this.ready = null;
    // Past the latest end its run could have, the time is counted and nobody asks any more: each try is a request, which keeps the
    // container awake. Left alone it ends by the inactivity time of its object (the workspace object's own one is quiet only when no
    // page is open and nothing runs). The next run in this lane still stops it first (`clear`).
    if (!(this.deps.now() < Number(this.get('until') ?? Number.NaN))) {
      this.stuck = false;
      this.deps.log(`workspace: a sandbox was not stopped, and is left to its inactivity time: ${err.message}`);
      this.stopped('running');
      return;
    }
    this.stuck = true;
    this.deps.log(`workspace: a sandbox was not stopped, it is tried again: ${err.message}`);
    this.deps.stuck();
  }

  /** Stops the container, but does not wait for ever: a sandbox that hangs must not hold the lane. */
  private destroy(reason: string): Promise<void> {
    return this.inTime(this.container.destroy(reason));
  }

  private async inTime<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the sandbox did not answer in time')), this.deps.stopMs ?? STOP_MS);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** True while a sandbox that a restart, or a stop that failed, left behind is not stopped yet: what its run held still counts. */
  get restarting(): boolean {
    return this.leftover !== null || this.stuck;
  }

  /** Waits until that sandbox is stopped and its time settled: false when that failed, or takes longer than `ms`. */
  async settled(ms?: number): Promise<boolean> {
    this.retry();
    if (!this.leftover) return true;
    const done = this.leftover.then(() => !this.stuck);
    if (ms === undefined) return done;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    try {
      return await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The time that the run of this lane holds in the limiter, until its sandbox stopped or it is known that none started. */
  hold(held: SandboxHold): void {
    this.set('held', JSON.stringify(held));
  }

  /** What it holds, as stored: also from before a restart. */
  get held(): SandboxHold | undefined {
    return holdOf(this.get('held'));
  }

  /** Room for a new sandbox: an older one is stopped and counted. What the run that starts now holds stays held. */
  async clear(): Promise<void> {
    if (this.container.running) await this.destroy('set up again');
    const held = this.get('held');
    this.set('held', null);
    this.stopped();
    this.set('held', held);
    this.ready = null;
  }

  /** The sandbox starts now; its run can go on for `ms` at most. */
  started(ms: number): void {
    const since = this.deps.now();
    this.set('since', String(since));
    this.set('until', String(since + ms));
  }

  /** The hook sees the sandbox: it still runs. Written at most every 30 s. */
  seen(): void {
    const now = this.deps.now();
    if (now - this.seenAt < SEEN_EVERY_MS || this.get('since') === null) return;
    this.seenAt = now;
    this.set('seen', String(now));
  }

  async stop(reason: string): Promise<void> {
    this.ready = null;
    try {
      if (this.container.running) await this.destroy(reason);
    } catch (err) {
      this.failed(err as Error);
      return;
    }
    this.stopped();
  }

  /** The workspace is deleted: stops the sandbox, whatever is known of it. Throws when that fails: it may still run then. */
  async close(reason: string): Promise<void> {
    while (this.leftover) await this.leftover;
    const { sandbox } = this.deps;
    if (sandbox.close) await this.inTime(sandbox.close(reason));
    else if (this.container.running) await this.destroy(reason);
    this.stuck = false;
    this.ready = null;
    this.stopped();
  }

  /** Counts the sandbox's time once: its own stop (now), or a leftover of a restart (`running` or `stopped` when found). */
  stopped(leftover?: 'running' | 'stopped'): void {
    const since = Number(this.get('since') ?? Number.NaN);
    const until = Number(this.get('until') ?? Number.NaN);
    const seen = Number(this.get('seen') ?? Number.NaN);
    this.set('since', null);
    this.set('until', null);
    this.set('seen', null);
    this.seenAt = Number.NEGATIVE_INFINITY;
    if (!Number.isFinite(since)) return;
    let end = this.deps.now();
    if (leftover === 'stopped') end = Math.min(end, Math.max(since, Number.isFinite(seen) ? seen : since) + SEEN_SLACK_MS);
    if (leftover && Number.isFinite(until)) end = Math.min(end, until);
    this.count(Math.max(0, end - since) / 1000);
  }

  /** The time a run held and did not use for a sandbox goes back; nothing when it holds none, or when its sandbox may still run. */
  releaseHold(): void {
    if (this.get('held') !== null && this.get('since') === null) this.count(0);
  }

  private count(seconds: number): void {
    const held = holdOf(this.get('held'));
    this.set('held', null);
    this.deps.used(seconds, held);
  }
}

/** What a run held, as stored; undefined when there is none (or it cannot be read). */
function holdOf(stored: string | null): SandboxHold | undefined {
  if (stored === null) return undefined;
  const { seconds, at } = JSON.parse(stored) as Partial<SandboxHold>;
  return typeof seconds === 'number' && typeof at === 'number' ? { seconds, at } : undefined;
}
