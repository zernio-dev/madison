// The container of another object (sandbox-host.ts), as the workspace object uses its own: the same ContainerLike, so a run
// does not know where its sandbox is.
//
// - `running` is what this side last knew: true from the start to the stop, and false when a beat finds the container gone.
//   After a restart of the workspace object it knows nothing: `sync` asks.
// - A container that is gone ends its programs here too: the platform may never tell their exit.
// - The beat, once a minute: a pending call keeps an object in memory for 15 minutes at most, counted from its start, and a
//   job with its start and end can take longer. Each new call begins a new 15 minutes, for both objects.
//   https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/

import type { HookProps } from './outbound.ts';
import type { BackupRecord, ContainerLike, ExecOptions, FetcherLike, HomeCopies, MountsLike, ProcessLike, StartOptions } from './ports.ts';
import type { HostIntercept, SandboxHostRpc } from './sandbox-host.ts';
import { type LaneSandbox, SandboxLostError } from './sandbox-lane.ts';

const BEAT_MS = 60_000;

/** A hook named by its props: the real one is made in the sandbox's object, for a binding does not go over RPC. */
class RemoteHook implements FetcherLike {
  readonly props: HookProps;
  constructor(props: HookProps) {
    this.props = props;
  }
  async fetch(): Promise<Response> {
    throw new Error("the hook of a remote sandbox is made in the sandbox's object");
  }
}
export const remoteHook = (props: HookProps): FetcherLike => new RemoteHook(props);

/** The last start's name, in the storage of the workspace object: after a restart of it, its stop names that start too. */
export type LastStart = { get(): string | null; set(id: string): void };

/** The container of another object as a lane uses it. */
export const remoteLane = (remote: RemoteContainer): LaneSandbox => ({
  container: remote,
  mounts: remote,
  homes: remote.homes,
  hook: remoteHook,
  sync: () => remote.sync(),
  close: (reason) => remote.close(reason),
});

export type RemoteOptions = {
  /** The object's stub, fresh for each call: one that failed stays broken. */
  host(): SandboxHostRpc;
  workspaceId(): string;
  lastStart: LastStart;
  /** How long the container runs on after its object goes quiet: set at its start. */
  inactivityMs: number;
  /** True: an object that never got a start is not called when the workspace is deleted. */
  closeOnlyStarted?: boolean;
  log(line: string): void;
  beatMs?: number;
};

export class RemoteContainer implements ContainerLike, MountsLike {
  private readonly options: RemoteOptions;
  private up = false;
  private starting: Promise<void> | null = null;
  /** The start came through: before that, a container that does not run is only one that did not start yet. */
  private confirmed = false;
  /** Names the start for the other object, so that a stop that arrives late does not stop a newer container. */
  private startId: string | null;
  /** The start that a beat belongs to: one that answers late says nothing about a newer container. */
  private started = 0;
  private beat: ReturnType<typeof setInterval> | null = null;
  /** Rejects when a beat finds the container of this start gone. */
  private gone: { promise: Promise<never>; tell(): void } | null = null;

  constructor(options: RemoteOptions) {
    this.options = options;
    this.startId = options.lastStart.get();
  }

  get running(): boolean {
    return this.up;
  }

  /** Asks the sandbox's object whether its container runs (after a restart of this object). */
  async sync(): Promise<boolean> {
    // Until the answer, and without one: as running, so that a stop comes before the next start.
    this.up = true;
    const mine = this.started;
    const runs = await this.options.host().running(this.options.workspaceId());
    if (mine === this.started) {
      this.up = runs !== false;
      if (runs) this.startId = runs;
    }
    return runs !== false;
  }

  /** As a container's own `start`: it returns at once, and the next call waits for it and gets its failure. */
  start({ image: _own, ...options }: StartOptions): void {
    if (this.up) throw new Error('the sandbox runs already');
    this.up = true;
    const mine = ++this.started;
    this.gone = goneSignal();
    this.confirmed = false;
    const id = crypto.randomUUID();
    this.startId = id;
    this.options.lastStart.set(id);
    this.starting = this.options.host().start(this.options.workspaceId(), options, this.options.inactivityMs, id);
    this.starting.then(
      () => {
        if (mine === this.started) this.confirmed = true;
      },
      // Kept as running: whether it started after all is not known, and a stop comes before the next start.
      () => {
        if (mine === this.started) this.quiet();
      },
    );
    this.beat = setInterval(() => void this.check(mine), this.options.beatMs ?? BEAT_MS);
  }

  private async check(mine: number): Promise<void> {
    if (!this.confirmed) return;
    try {
      const runs = await this.options.host().running(this.options.workspaceId());
      if (runs !== false || mine !== this.started) return;
      this.up = false;
      this.quiet();
      this.gone?.tell();
    } catch (err) {
      // The run's own calls fail when the object is really gone.
      this.options.log(`sandbox: a beat failed (${(err as Error).name})`);
    }
  }

  private quiet(): void {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  /** Gives the start's name, and never the stub itself: a promise would take it for another promise, and call `then` on the other object. */
  private async ready(): Promise<string> {
    const mine = this.started;
    const id = this.startId;
    // A start that hangs ends with its sandbox (`close`).
    await (this.gone ? Promise.race([this.starting, this.gone.promise]) : this.starting);
    // Not into the container of a newer start.
    if (mine !== this.started || id === null) throw new Error('this sandbox was stopped');
    return id;
  }

  async setInactivityTimeout(ms: number): Promise<void> {
    // It went with the start. The call waits for it, as every call after a start.
    if (ms !== this.options.inactivityMs) throw new Error('the inactivity time of a remote sandbox is set at its start');
    await this.ready();
  }

  async exec(argv: string[], { stdin, ...options }: ExecOptions = {}): Promise<ProcessLike> {
    const input = stdin ? await bytesOf(stdin) : undefined;
    const id = await this.ready();
    const command = { ...options, ...(input ? { stdin: input } : {}) };
    const result = await this.options.host().exec(this.options.workspaceId(), argv, command, id);
    // The stub of the process is let go when it ended: until then the call's context stays open on the other side.
    const exit = result.process.exit().finally(() => (result as Partial<Disposable>)[Symbol.dispose]?.());
    const exitCode = this.gone ? Promise.race([exit, this.gone.promise]) : exit;
    exitCode.catch(() => {});
    return {
      pid: result.pid,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode,
      kill: (signal) => {
        void Promise.resolve(result.process.kill(signal)).catch((err) =>
          this.options.log(`sandbox: a signal failed (${(err as Error).name})`),
        );
      },
    };
  }

  private async intercept(what: HostIntercept, binding: FetcherLike): Promise<void> {
    if (!(binding instanceof RemoteHook)) throw new Error('a remote sandbox takes only a hook named by its props');
    const id = await this.ready();
    await this.options.host().intercept(this.options.workspaceId(), what, binding.props, id);
  }
  interceptOutboundHttp(addr: string, binding: FetcherLike): Promise<void> {
    return this.intercept({ kind: 'http', addr }, binding);
  }
  async interceptOutboundHttps(addr: string, binding: FetcherLike): Promise<void> {
    if (addr !== '*') throw new Error('a remote sandbox intercepts every encrypted host, or none');
    await this.intercept({ kind: 'all-https' }, binding);
  }
  interceptAllOutboundHttp(binding: FetcherLike): Promise<void> {
    return this.intercept({ kind: 'all-http' }, binding);
  }

  async mountBrain(workspaceId: string): Promise<void> {
    const id = await this.ready();
    await this.options.host().mountBrain(workspaceId, id);
  }

  /** The saved HOMEs in and out of this container. An abort and a deadline are the caller's: a copy that still goes ends with the container. */
  readonly homes: HomeCopies = {
    intercept: async () => {
      const id = await this.ready();
      await this.options.host().interceptHomes(this.options.workspaceId(), id);
    },
    // The call itself, also when a beat finds the container gone: a delete of the workspace waits for the last write.
    backup: async ({ signal, ...what }) => {
      const id = await this.ready();
      signal?.throwIfAborted();
      return this.options.host().saveHome(this.options.workspaceId(), what, id);
    },
    restore: async (record: BackupRecord, { dir, signal } = {}) => {
      let said: { unusable: string } | null;
      try {
        const id = await this.ready();
        signal?.throwIfAborted();
        said = await this.options.host().restoreHome(this.options.workspaceId(), record, dir, id);
      } catch (err) {
        throw new SandboxLostError((err as Error).message);
      }
      if (said) throw Object.assign(new Error('the copy could not be restored'), { name: said.unusable });
    },
  };

  /**
   * Stops the container, also one whose start failed or is not known here. The beat ends in any case. A container that could not be
   * stopped still counts as running: its lane tries again for a time, then leaves it to its inactivity time (sandbox-lane.ts).
   */
  async destroy(reason?: unknown): Promise<void> {
    // First, so that it ends also when the start or the stop hangs.
    this.quiet();
    const mine = this.started;
    const id = this.startId;
    const stop = () => this.options.host().destroy(this.options.workspaceId(), String(reason ?? 'stopped').slice(0, 200), id ?? undefined);
    // Not after the start: one that hangs would hold up its own stop. One that still comes through is stopped then.
    let open = true;
    void this.starting?.then(
      () => (open || mine !== this.started ? undefined : stop().catch(() => {})),
      () => {},
    );
    await stop();
    open = false;
    // A stop that was given up and ends late says nothing about a newer container.
    if (mine !== this.started) return;
    this.up = false;
    this.starting = null;
  }

  /** The workspace is deleted: stops whatever runs there, also what is not known here, and nothing starts there any more. */
  async close(reason: string): Promise<void> {
    this.quiet();
    if (this.options.closeOnlyStarted && this.startId === null) return;
    await this.options.host().close(this.options.workspaceId(), reason);
    this.up = false;
    this.starting = null;
    // What still waits for the start, or for a program, ends.
    this.gone?.tell();
  }
}

function goneSignal(): { promise: Promise<never>; tell(): void } {
  let tell!: () => void;
  const promise = new Promise<never>((_, reject) => {
    tell = () => reject(new Error('the sandbox stopped by itself'));
  });
  promise.catch(() => {});
  return { promise, tell };
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream as ConstructorParameters<typeof Response>[0]).arrayBuffer());
}

/** The vars JOB_SANDBOX and CHAT_SANDBOXES: only `shared`, however it is typed, sends the runs back to the workspace object's own container. */
export const apart = (value: string | undefined): boolean => value?.trim().toLowerCase() !== 'shared';
