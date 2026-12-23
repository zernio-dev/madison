// The sandbox of one lane of a workspace (ZERNIO-5046): a Durable Object has one container, so each run beside the workspace
// object's own needs an object more. This one only holds a container. It decides nothing: the workspace object keeps the
// chats, the limits and the run's token, and drives the container from there (sandbox-remote.ts) as it drives its own.
//
// Only the workspace object calls it (no other Worker binds the class). Still, each call names its workspace, and the object
// takes it only from the workspace in its own name: one workspace never reaches the sandbox of another.

import type { HookProps } from './outbound.ts';
import type { BackupRecord, ContainerLike, ExecOptions, FetcherLike, HomeCopies, MountsLike, ProcessLike, StartOptions } from './ports.ts';

/**
 * The lanes with an object of their own: the one of jobs, and those of the chats that go beside the one in the workspace object's own
 * container. How many of them run at once is the cap `sandboxes`; this list is only the most there can be.
 */
export const CHAT_LANES = ['chat-2', 'chat-3', 'chat-4', 'chat-5', 'chat-6', 'chat-7', 'chat-8'] as const;
export type SandboxLane = 'job' | (typeof CHAT_LANES)[number];
const LANES: readonly SandboxLane[] = ['job', ...CHAT_LANES];

export const sandboxName = (workspaceId: string, lane: SandboxLane): string => `${workspaceId}:${lane}`;
/** The lane of an object, by its name. */
export const laneOf = (name: string | null): SandboxLane | null => LANES.find((lane) => name?.endsWith(`:${lane}`)) ?? null;

/** What to save of a sandbox: `ExecOptions` have a signal, which does not go over RPC; a copy ends with its container. */
export type HostBackup = { dir: string; exclude?: readonly string[]; name?: string };

/** A command to run. Its input goes as bytes: RPC takes byte streams only, and what the object writes is in memory anyway. */
export type HostExec = Omit<ExecOptions, 'stdin'> & { stdin?: Uint8Array };

/** The running process, for the caller: a stub over RPC. */
export type HostProcess = { exit(): Promise<number>; kill(signal?: number): void | Promise<void> };

export type HostExecResult = {
  pid: number;
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  process: HostProcess;
};

/** Which requests of the sandbox go to the hook: one plain host, every plain host, or every encrypted one. */
export type HostIntercept = { kind: 'http'; addr: string } | { kind: 'all-http' } | { kind: 'all-https' };

/**
 * What the workspace object calls (SandboxObject in index.ts, over RPC). `startId` names the start that a call is for: one that arrives
 * late, for a container that is gone, does nothing to a newer one.
 */
export type SandboxHostRpc = {
  start(workspaceId: string, options: Omit<StartOptions, 'image'>, inactivityMs: number, startId: string): Promise<void>;
  /** What runs: its start, `null` when this object restarted since and does not know it; `false` when nothing runs. */
  running(workspaceId: string): Promise<string | null | false>;
  exec(workspaceId: string, argv: string[], options: HostExec, startId: string): Promise<HostExecResult>;
  intercept(workspaceId: string, what: HostIntercept, props: HookProps, startId: string): Promise<void>;
  mountBrain(workspaceId: string, startId: string): Promise<void>;
  /** The saved HOMEs of the chats (`HomeCopies`). Refused in the sandbox of jobs. */
  interceptHomes(workspaceId: string, startId: string): Promise<void>;
  saveHome(workspaceId: string, what: HostBackup, startId: string): Promise<BackupRecord>;
  /** `unusable`: the copy could not be restored though the sandbox runs. A sandbox that died under it is an error: that says nothing of the copy. */
  restoreHome(workspaceId: string, record: BackupRecord, dir: string | undefined, startId: string): Promise<{ unusable: string } | null>;
  /** Without `startId`: whatever runs. */
  destroy(workspaceId: string, reason: string, startId?: string): Promise<void>;
  /** The workspace is deleted: stops whatever runs, and no start is taken any more, also after a restart of this object. */
  close(workspaceId: string, reason: string): Promise<void>;
};

export type SandboxHostDeps = {
  /** The object's own name (`ctx.id.name`). */
  name: string | null;
  container: ContainerLike;
  mounts: MountsLike;
  /** The saved HOMEs of this workspace, in and out of this container. */
  homes(workspaceId: string): HomeCopies;
  hook(props: HookProps): FetcherLike;
  image: string;
  /** Wraps a process so that RPC passes it as a stub (RpcTarget, index.ts). */
  stub(process: HostProcess): HostProcess;
  /** In the object's storage: its workspace is deleted. */
  closed: { get(): boolean; set(): void };
};

export class SandboxHost implements SandboxHostRpc {
  private readonly deps: SandboxHostDeps;
  /** The start of the container that runs; null when this object restarted since. */
  private startId: string | null = null;
  /** Starts that were stopped (the last ones): one that arrives after its own stop starts nothing. */
  private readonly over: string[] = [];
  /** The saves of HOMEs that this object still does. */
  private readonly saves = new Set<Promise<BackupRecord>>();

  constructor(deps: SandboxHostDeps) {
    this.deps = deps;
  }

  private check(workspaceId: string): void {
    const lane = laneOf(this.deps.name);
    if (lane === null || this.deps.name !== sandboxName(workspaceId, lane)) throw new Error('this sandbox belongs to another workspace');
  }

  /** The saved HOMEs, for a call of this start: a job has no way to them. */
  private homes(workspaceId: string, startId: string): HomeCopies {
    this.check(workspaceId);
    this.checkStart(startId);
    if (laneOf(this.deps.name) === 'job') throw new Error('the sandbox of jobs has no saved chats');
    return this.deps.homes(workspaceId);
  }

  /** A call for the container of this start, or for one from before a restart of this object. */
  private checkStart(startId: string): void {
    if (this.over.includes(startId) || (this.startId !== null && startId !== this.startId))
      throw new Error('this call is for a sandbox that was stopped');
  }

  async start(workspaceId: string, options: Omit<StartOptions, 'image'>, inactivityMs: number, startId: string): Promise<void> {
    this.check(workspaceId);
    const stopped = () => {
      if (this.deps.closed.get()) throw new Error('the workspace of this sandbox is deleted');
      if (this.over.includes(startId)) throw new Error('this start was stopped before it ran');
    };
    stopped();
    // Nobody knows it any more: the caller starts one only when it stopped the last.
    if (this.deps.container.running && startId !== this.startId) await this.deps.container.destroy('an older start');
    // Meanwhile too.
    stopped();
    // The image and the closed network are this object's own: a caller cannot choose them.
    this.deps.container.start({ ...options, image: this.deps.image, enableInternet: false });
    this.startId = startId;
    await this.deps.container.setInactivityTimeout(inactivityMs);
  }

  async running(workspaceId: string): Promise<string | null | false> {
    this.check(workspaceId);
    return this.deps.container.running && this.startId;
  }

  async exec(workspaceId: string, argv: string[], { stdin, ...options }: HostExec, startId: string): Promise<HostExecResult> {
    this.check(workspaceId);
    this.checkStart(startId);
    const proc: ProcessLike = await this.deps.container.exec(argv, { ...options, ...(stdin ? { stdin: bytesStream(stdin) } : {}) });
    // Nobody may wait for it (the caller restarted): its failure is then no unhandled rejection of this object.
    proc.exitCode.catch(() => {});
    return {
      pid: proc.pid,
      stdout: proc.stdout ?? null,
      stderr: proc.stderr ?? null,
      process: this.deps.stub({ exit: () => proc.exitCode, kill: (signal) => proc.kill(signal) }),
    };
  }

  async intercept(workspaceId: string, what: HostIntercept, props: HookProps, startId: string): Promise<void> {
    this.check(workspaceId);
    this.checkStart(startId);
    // The hook reads the keys of the workspace in its props.
    if (props.workspaceId !== workspaceId) throw new Error('a hook of another workspace');
    const hook = this.deps.hook(props);
    if (what.kind === 'http') await this.deps.container.interceptOutboundHttp(what.addr, hook);
    else if (what.kind === 'all-http') await this.deps.container.interceptAllOutboundHttp(hook);
    else await this.deps.container.interceptOutboundHttps('*', hook);
  }

  async mountBrain(workspaceId: string, startId: string): Promise<void> {
    this.check(workspaceId);
    this.checkStart(startId);
    await this.deps.mounts.mountBrain(workspaceId);
  }

  async interceptHomes(workspaceId: string, startId: string): Promise<void> {
    await this.homes(workspaceId, startId).intercept();
  }

  async saveHome(workspaceId: string, what: HostBackup, startId: string): Promise<BackupRecord> {
    const homes = this.homes(workspaceId, startId);
    if (this.deps.closed.get()) throw new Error('the workspace of this sandbox is deleted');
    const save = homes.backup(what);
    this.saves.add(save);
    try {
      return await save;
    } finally {
      this.saves.delete(save);
    }
  }

  async restoreHome(
    workspaceId: string,
    record: BackupRecord,
    dir: string | undefined,
    startId: string,
  ): Promise<{ unusable: string } | null> {
    const homes = this.homes(workspaceId, startId);
    try {
      await homes.restore(record, dir === undefined ? {} : { dir });
      return null;
    } catch (err) {
      if (!this.deps.container.running) throw err;
      return { unusable: (err as Error).name };
    }
  }

  async destroy(workspaceId: string, reason: string, startId?: string): Promise<void> {
    this.check(workspaceId);
    if (startId !== undefined && !this.over.includes(startId)) {
      this.over.push(startId);
      if (this.over.length > 20) this.over.shift();
    }
    // A stop of an older container that arrives late.
    if (startId !== undefined && this.startId !== null && startId !== this.startId) return;
    if (this.deps.container.running) await this.deps.container.destroy(reason);
  }

  async close(workspaceId: string, reason: string): Promise<void> {
    this.check(workspaceId);
    // First: a start that waits, or comes later, finds it.
    this.deps.closed.set();
    if (this.deps.container.running) await this.deps.container.destroy(reason);
    // A save can still end its upload without the container. The caller deletes the workspace's files next, and after a restart it does
    // not know of that save.
    await Promise.allSettled(this.saves);
  }
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (bytes.length > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}
