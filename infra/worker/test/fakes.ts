// Fakes of the platform for the tests: the Durable Object's SQLite (node:sqlite), its container (Sandbox SDK 1.x
// `ctx.container`), the S3 mount, the session backups, the browsers' sockets, and the upstreams behind the hook (AI
// Gateway and Zernio). The fake container routes a program's requests through the intercepts the object registered, as
// the platform does with `enableInternet: false`: a host with no intercept is not reachable at all.

import { DatabaseSync } from 'node:sqlite';
import { INACTIVITY_MS } from '../src/config.ts';
import { handleOutbound, type HookDeps, type HookProps } from '../src/outbound.ts';
import { CHAT_LANES, SandboxHost, type SandboxHostRpc, type SandboxLane, sandboxName } from '../src/sandbox-host.ts';
import { type LastStart, RemoteContainer, remoteLane } from '../src/sandbox-remote.ts';
import type {
  BackupRecord,
  BackupsLike,
  ContainerLike,
  ExecOptions,
  FetcherLike,
  HookHost,
  Limiter,
  MountsLike,
  ProcessLike,
  Secrets,
  SocketLike,
  SqlLike,
  StartOptions,
  StoredCopy,
} from '../src/ports.ts';
import { Workspace, type WorkspaceDeps } from '../src/workspace.ts';

/** The address that the fake name lookup gives: a public one, so web_fetch lets it through. */
export const PUBLIC_ADDRESS = '93.184.215.14';

export function fakeSql(): SqlLike {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...bindings) {
      const rows = db.prepare(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows.map((r) => ({ ...r })) };
    },
  };
}

/** One program the fake container runs: what it got, and how it ends. */
export type FakeExec = { argv: string[]; options: ExecOptions; stdin: string; pid: number };

/** What a fake program does: write output lines, make requests out, and end with a code (or wait to be killed). */
export type Program = (ctx: {
  exec: FakeExec;
  out(line: string): void;
  request(url: string, init?: RequestInit): Promise<Response>;
  killed: Promise<number>;
  /** A child that holds the CLI's output open after the CLI exits, until the sandbox stops (or `release` is called). */
  holdOutput(): { release(): void };
}) => Promise<number>;

const decoder = new TextDecoder();

async function readAllBytes(stream: ReadableStream<Uint8Array> | undefined): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export class FakeContainer implements ContainerLike {
  running = false;
  starts: StartOptions[] = [];
  execs: FakeExec[] = [];
  destroyed: unknown[] = [];
  /** Every intercept registration, in order. */
  intercepts: { kind: 'http' | 'https' | 'all-http'; addr: string; binding: FetcherLike }[] = [];
  /** Files written in the sandbox (path → text). */
  files = new Map<string, string>();
  /** Every request a program made, and where it went. */
  requests: { url: string; to: string }[] = [];
  /** The CLI's behaviour; one program per run, in order (the last one repeats). */
  programs: Program[] = [];
  private nextPid = 100;
  private runs = 0;
  /** Processes that run now. */
  live = new Map<number, FakeExec>();
  /** Every signal sent to a CLI. */
  signals: number[] = [];
  /** What a stop closes. */
  private onStop: (() => void)[] = [];
  /** The intercepts as they were when each CLI started. */
  interceptsAtCli: string[][] = [];
  /** A test's answer to a helper command (its exit code and stdout); undefined: the default (0, no output). */
  helper: ((argv: string[], stdin: string, raw: Uint8Array) => { code: number; out?: Uint8Array; never?: boolean } | undefined) | null =
    null;

  start(options: StartOptions): void {
    if (this.running) throw new Error('already running');
    this.running = true;
    this.starts.push(structuredClone(options));
    // Intercepts last until the container stops.
    this.intercepts = [];
    this.files = new Map();
  }

  async destroy(reason?: unknown): Promise<void> {
    this.running = false;
    this.destroyed.push(reason);
    this.intercepts = [];
    this.live.clear();
    for (const close of this.onStop.splice(0)) close();
  }

  async setInactivityTimeout(): Promise<void> {}

  async interceptOutboundHttp(addr: string, binding: FetcherLike): Promise<void> {
    this.intercepts.push({ kind: 'http', addr, binding });
  }
  async interceptOutboundHttps(addr: string, binding: FetcherLike): Promise<void> {
    this.intercepts.push({ kind: 'https', addr, binding });
  }
  async interceptAllOutboundHttp(binding: FetcherLike): Promise<void> {
    this.intercepts.push({ kind: 'all-http', addr: '*', binding });
  }

  /** A request from inside the sandbox, routed as the platform routes it with no Internet. */
  async request(url: string, init?: RequestInit): Promise<Response> {
    if (!this.running) throw new Error('the container is not running');
    const u = new URL(url);
    const kind = u.protocol === 'https:' ? 'https' : 'http';
    // A hostname intercept registered before the catch-all wins; one registered after it gets nothing.
    let match: (typeof this.intercepts)[number] | undefined;
    for (const i of this.intercepts) {
      if (kind === 'http' && i.kind === 'all-http') {
        match ??= i;
        break;
      }
      if (i.kind === kind && (i.addr === u.hostname || i.addr === '*')) {
        match = i;
        break;
      }
    }
    if (!match) throw new TypeError(`fetch failed: ${u.hostname} does not resolve (no Internet)`);
    this.requests.push({ url, to: match.addr });
    return match.binding.fetch(new Request(url, init));
  }

  async exec(argv: string[], options: ExecOptions = {}): Promise<ProcessLike> {
    if (!this.running) throw new Error('the container is not running');
    const raw = await readAllBytes(options.stdin);
    const stdin = new TextDecoder().decode(raw);
    const exec: FakeExec = { argv: [...argv], options: { ...options, stdin: undefined }, stdin, pid: this.nextPid++ };
    this.execs.push(exec);
    // Helper commands of the object: mkdir, and a file written through stdin.
    if (argv[0] !== 'claude' && argv[0] !== 'codex' && argv[0] !== 'gemini') {
      const answer = this.helper?.(argv, stdin, raw);
      if (answer) {
        const out = answer.out ?? new Uint8Array();
        return {
          pid: exec.pid,
          stdout: new ReadableStream({
            start(c) {
              if (out.length > 0) c.enqueue(out);
              c.close();
            },
          }),
          stderr: null,
          // `never`: a command that hangs (its exit never comes).
          exitCode: answer.never ? new Promise<number>(() => {}) : Promise.resolve(answer.code),
          kill() {},
        };
      }
      if (argv[0] === 'sh' && argv[5]) this.files.set(argv[5], stdin);
      return { pid: exec.pid, stdout: null, stderr: null, exitCode: Promise.resolve(0), kill() {} };
    }
    this.interceptsAtCli.push(this.intercepts.map((i) => `${i.kind} ${i.addr}`));
    const program = this.programs[Math.min(this.runs, this.programs.length - 1)];
    this.runs++;
    if (!program) throw new Error('no program for this run');
    let push: (line: string) => void = () => {};
    let close: () => void = () => {};
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (line) => controller.enqueue(new TextEncoder().encode(`${line}\n`));
        close = () => {
          try {
            controller.close();
          } catch {
            // closed already
          }
        };
      },
    });
    let onKill: (code: number) => void = () => {};
    const killed = new Promise<number>((resolve) => (onKill = resolve));
    this.live.set(exec.pid, exec);
    let held = false;
    const holdOutput = () => {
      held = true;
      // The platform closes every stream when the container stops.
      this.onStop.push(close);
      return { release: close };
    };
    const exitCode = program({ exec, out: (line) => push(line), request: (url, init) => this.request(url, init), killed, holdOutput }).then(
      (code) => {
        this.live.delete(exec.pid);
        if (!held) close();
        return code;
      },
    );
    return {
      pid: exec.pid,
      stdout,
      stderr: new ReadableStream({ start: (c) => c.close() }),
      exitCode,
      kill: (signal = 15) => {
        this.signals.push(signal);
        onKill(128 + signal);
      },
    };
  }

  /** The process list as `ps` would show it: every program that runs now. */
  processList(): string[] {
    return [...this.live.values()].map((e) => e.argv.join(' '));
  }
}

export class FakeMounts implements MountsLike {
  mounts: string[] = [];
  private container: FakeContainer;
  constructor(container: FakeContainer) {
    this.container = container;
  }
  fail = false;
  async mountBrain(workspaceId: string): Promise<void> {
    if (this.fail) throw new Error('the mount failed');
    this.mounts.push(workspaceId);
    // S3Mount adds its own hostname intercept for its gateway, before the object's catch-all.
    this.container.intercepts.push({ kind: 'http', addr: 's3.sandbox.internal', binding: { fetch: async () => new Response('s3') } });
  }
}

export class FakeBackups implements BackupsLike {
  saved: BackupRecord[] = [];
  restored: BackupRecord[] = [];
  deleted: string[] = [];
  names: (string | undefined)[] = [];
  calls: string[] = [];
  failRestore = false;
  failBackup = false;
  failDelete = false;
  hangBackup = false;
  hangRestore = false;
  private container: FakeContainer;
  /** `bucket`: the backups of another sandbox of the same workspace, whose storage this one shares. */
  constructor(container: FakeContainer, bucket?: FakeBackups) {
    this.container = container;
    if (bucket) {
      this.saved = bucket.saved;
      this.names = bucket.names;
    }
  }
  async intercept(): Promise<void> {
    this.calls.push('intercept');
    this.container.intercepts.push({ kind: 'http', addr: 'backup.sandbox.internal', binding: { fetch: async () => new Response('ok') } });
  }
  async backup(options: { dir: string; name?: string }): Promise<BackupRecord> {
    this.calls.push(`backup ${options.dir}`);
    if (this.failBackup) throw new Error('R2 is not reachable');
    if (this.hangBackup) return new Promise(() => {});
    const record = { id: `backup-${this.saved.length + 1}`, dir: options.dir, size: 1, sha256: 'x', format: 'tar+zstd/1' };
    this.saved.push(record);
    this.names.push(options.name);
    return record;
  }
  async restore(record: BackupRecord, options?: { dir?: string }): Promise<void> {
    this.calls.push(`restore ${record.id} ${options?.dir ?? record.dir}`);
    if (this.failRestore) throw Object.assign(new Error('gone'), { name: 'SandboxBackupError' });
    if (this.hangRestore) return new Promise(() => {});
    this.restored.push(record);
  }
  async delete(record: BackupRecord): Promise<void> {
    if (this.failDelete) throw new Error('R2 is not reachable');
    this.deleted.push(record.id);
  }
  /** Copies that no record names. */
  strays: StoredCopy[] = [];
  failList = false;
  async list(): Promise<StoredCopy[]> {
    if (this.failList) throw new Error('R2 is not reachable');
    const saved = this.saved.map(({ id, size }, i) => ({ id, size, at: 0, ...(this.names[i] ? { name: this.names[i] } : {}) }));
    return [...saved, ...this.strays].filter(({ id }) => !this.deleted.includes(id));
  }
}

export class FakeSocket implements SocketLike {
  sent: Record<string, unknown>[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  /** Why the object closed it, if it did. */
  closedFor: string | null = null;
  close(_code?: number, reason?: string): void {
    this.closedFor = reason ?? '';
  }
  of(type: string): Record<string, unknown>[] {
    return this.sent.filter((e) => e.type === type);
  }
  private payloads(type: string): Record<string, unknown>[] {
    return this.of(type).map((e) => e.payload as Record<string, unknown>);
  }
  /** The turn as the events tell it: running, parked (waits on a card), done, error or interrupted. */
  turns(): string[] {
    return this.sent.flatMap((e) => {
      const p = e.payload as Record<string, unknown>;
      if (e.type === 'session.status' && p.status === 'running') return ['running'];
      if (e.type === 'session.status' && p.status === 'waiting') return ['parked'];
      if (e.type === 'turn.completed') return [p.status === 'success' ? 'done' : String(p.status)];
      return [];
    });
  }
  /** The thread's text: `user: ...`, `assistant: ...` and `notice: ...` (an error event). */
  texts(): string[] {
    return this.sent.flatMap((e) => {
      const p = e.payload as Record<string, unknown>;
      if (e.type === 'user.message') return [`user: ${String(p.text)}`];
      if (e.type === 'assistant.message') return (p.content as { text: string }[]).map((c) => `assistant: ${c.text}`);
      if (e.type === 'error') return [`notice: ${String(p.message)}`];
      return [];
    });
  }
  /** The cards opened (request.opened). */
  cards(): { id: string; chatId: string; tool: string; input: unknown }[] {
    return this.of('request.opened').map((e) => {
      const p = e.payload as Record<string, unknown>;
      return { id: String(p.requestId), chatId: String(e.sessionId), tool: String(p.toolName), input: p.input };
    });
  }
  /** How each card closed: allowed, denied or expired (a deny that nobody gave). */
  closed(): string[] {
    return this.payloads('request.resolved').map((p) =>
      (p.resolution as { decision: string }).decision === 'allow' ? 'allowed' : p.resolvedBy === null ? 'expired' : 'denied',
    );
  }
}

/** The upstreams behind the hook: they record what they got and answer as the real ones would. */
/** When the workspace's model key was saved, for the hook. */
export const KEY_SAVED_AT = 1_799_000_000_000;

export class FakeUpstream {
  got: { url: string; method: string; headers: Record<string, string>; body: string }[] = [];
  /** The answer for one request; default: a JSON-RPC result for MCP, a model answer for the gateway. */
  answer: (url: string, body: string) => Response = (url, body) => {
    if (url.includes('zernio')) {
      const m = body ? (JSON.parse(body) as { id?: unknown }) : {};
      return Response.json({ jsonrpc: '2.0', id: m.id ?? null, result: { content: [{ type: 'text', text: 'ok' }] } });
    }
    return Response.json({ id: 'msg_1', content: [{ type: 'text', text: 'hello' }] });
  };
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const body = init?.body === undefined ? '' : typeof init.body === 'string' ? init.body : decoder.decode(init.body as Uint8Array);
    this.got.push({ url, method: init?.method ?? 'GET', headers, body });
    return this.answer(url, body);
  };
}

export type Harness = {
  workspace: Workspace;
  container: FakeContainer;
  mounts: FakeMounts;
  backups: FakeBackups;
  socket: FakeSocket;
  upstream: FakeUpstream;
  logs: string[];
  alarms: number[];
  /** Why the object ended itself (ctx.abort). */
  restarts: string[];
  clock: { now: number };
  limiterCalls: string[];
  /** The object's SQLite. */
  sql: SqlLike;
  /** The container of the job sandbox's object (`apart`). */
  jobContainer: FakeContainer;
  jobMounts: FakeMounts;
  /** The sandboxes of the chats beside the own one. */
  chatContainers: FakeContainer[];
  chatMounts: FakeMounts[];
  chatBackups: FakeBackups[];
  /** Every call to a sandbox of another object: its lane and the method. */
  calls: string[];
  /** Waits for the runs that the calls started. */
  settle(): Promise<void>;
  /** A staff message (sendMessage): null when it runs, else why not. */
  send(chatId: string, text: string): Promise<string | null>;
  /** Staff's answer on a card of the chat that opened it (answerCard): null when taken, else why not. */
  answer(cardId: string, allow: boolean, message: string | undefined, userId: string): string | null;
};

/** The name of the last start, with no storage. */
export function memory(): LastStart {
  let last: string | null = null;
  return { get: () => last, set: (id) => void (last = id) };
}

/** The mark of a deleted workspace in the storage of the sandbox's object. */
export function mark() {
  let set = false;
  return { get: () => set, set: () => void (set = true) };
}

/**
 * A sandbox in an object of its own (sandbox-host.ts), as the workspace object drives it. The link between the two copies every
 * argument, as RPC does: what cannot be copied (a hook, a stream) fails here too. `calls` lists what crossed.
 */
export function remoteSandbox(options: {
  container: FakeContainer;
  mounts: FakeMounts;
  backups?: FakeBackups;
  hook(props: HookProps): FetcherLike;
  name: string;
  workspaceId(): string;
  log(line: string): void;
  lastStart?: LastStart;
  beatMs?: number;
  closed?: ReturnType<typeof mark>;
  closeOnlyStarted?: boolean;
  called?(method: string): void;
}): { remote: RemoteContainer; calls: string[] } {
  const { container, mounts, hook, name, closed = mark() } = options;
  const { backups = new FakeBackups(container) } = options;
  const host = new SandboxHost({
    name,
    container,
    mounts,
    homes: () => backups,
    hook,
    image: 'agent@sha256:1',
    stub: (process) => process,
    closed,
  });
  const calls: string[] = [];
  const link = new Proxy({} as SandboxHostRpc, {
    get:
      (_, method: keyof SandboxHostRpc) =>
      async (...args: unknown[]) => {
        calls.push(method);
        options.called?.(method);
        return (host[method] as (...a: unknown[]) => unknown).apply(host, structuredClone(args));
      },
  });
  const { workspaceId, log, beatMs, lastStart = memory(), closeOnlyStarted } = options;
  return {
    remote: new RemoteContainer({ host: () => link, workspaceId, lastStart, inactivityMs: INACTIVITY_MS, log, beatMs, closeOnlyStarted }),
    calls,
  };
}

export const WS = 'ws-test-1';

/** `fetchFn` as the Workers runtime's own fetch: called as a method of another object, it throws. Node's fetch does not. */
const asWorkersFetch = (fetchFn: typeof fetch): typeof fetch =>
  function (this: unknown, ...args: Parameters<typeof fetch>) {
    if (this !== undefined && this !== globalThis)
      throw new TypeError('Illegal invocation: function called with incorrect `this` reference.');
    return fetchFn(...args);
  };

/** A Workspace with fakes on every side, its hook wired to it as the platform would. */
export function harness(
  opts: {
    secrets?: Secrets;
    limiter?: Limiter;
    gatewayToken?: string;
    deps?: Partial<WorkspaceDeps>;
    /** web_fetch's DNS answers by name; others are one public address. */
    addresses?: Record<string, string[]>;
    /** Jobs have a sandbox of their own, in another object; a container given here lives on from another harness. */
    apart?: true | FakeContainer;
    /** The sandboxes of the chats beside the object's own: how many, or containers that live on from another harness. */
    chats?: number | FakeContainer[];
  } = {},
): Harness {
  const container = new FakeContainer();
  const jobContainer = opts.apart instanceof FakeContainer ? opts.apart : new FakeContainer();
  const jobMounts = new FakeMounts(jobContainer);
  const mounts = new FakeMounts(container);
  const backups = new FakeBackups(container);
  const { chats = 0 } = opts;
  const chatContainers = typeof chats === 'number' ? Array.from({ length: chats }, () => new FakeContainer()) : chats;
  const calls: string[] = [];
  const chatMounts = chatContainers.map((one) => new FakeMounts(one));
  const chatBackups = chatContainers.map((one) => new FakeBackups(one, backups));
  const socket = new FakeSocket();
  const upstream = new FakeUpstream();
  const logs: string[] = [];
  const alarms: number[] = [];
  const restarts: string[] = [];
  const clock = { now: 1_800_000_000_000 };
  const limiterCalls: string[] = [];
  const pending: Promise<unknown>[] = [];
  let ids = 0;
  let workspace!: Workspace;
  const host: HookHost = {
    scopeOf: (token) => workspace.scopeOf(token),
    scopeAgain: (token) => workspace.scopeAgain(token),
    noteCall: (token) => workspace.noteCall(token),
    holdBody: (token, bytes) => workspace.holdBody(token, bytes),
    releaseBody: (token, id, kept) => workspace.releaseBody(token, id, kept),
    useApproval: (token, toolName, input) => workspace.useApproval(token, toolName, input),
    hold: (token, call) => workspace.hold(token, call),
    modelAllowed: (token, reserve) => workspace.modelAllowed(token, reserve),
    modelUsed: (tokens, reserved, call) => workspace.modelUsed(tokens, reserved, call),
    noteRefusedField: (token) => workspace.noteRefusedField(token),
    webFetch: (token) => workspace.webFetch(token),
    siteRefusal: (token, hosts, from) => workspace.siteRefusal(token, hosts, from),
    askPerson: (token, questions) => workspace.askPerson(token, questions),
    proposePlan: (token, plan) => workspace.proposePlan(token, plan),
    runAction: (token, call) => workspace.runAction(token, call),
    publishReport: (token, report) => workspace.publishReport(token, report),
    showTool: (token, call) => workspace.showTool(token, call),
    holdSearches: (token, asked) => workspace.holdSearches(token, asked),
    releaseSearches: (token, held, used) => workspace.releaseSearches(token, held, used),
    noteModelRefusal: (token, message) => workspace.noteModelRefusal(token, message),
    busyModel: (token) => workspace.busyModel(token),
    noteJobAnswer: (token, model, answer) => workspace.noteJobAnswer(token, model, answer),
    noteJobTokens: (token, tokens) => workspace.noteJobTokens(token, tokens),
  };
  const hookDeps: HookDeps = {
    secrets: opts.secrets ?? {
      modelKey: async (_workspace, _provider, savedAt) => (savedAt?.(KEY_SAVED_AT), 'model-key-of-test'),
      zernioToken: async () => 'zernio-token-of-test',
    },
    host,
    gateway: { accountId: 'acct', name: 'madison', token: opts.gatewayToken ?? 'gateway-token-of-test' },
    zernioMcpUrl: 'https://mcp.zernio.com/v2/mcp',
    fetch: asWorkersFetch(upstream.fetch),
    log: (line) => logs.push(line),
    waitUntil: (p) => {
      pending.push(p);
    },
    // web_fetch's name lookup: every name is a public address, unless a test names it in `addresses`.
    resolve: async (hostname) => opts.addresses?.[hostname] ?? [PUBLIC_ADDRESS],
  };
  const sql = fakeSql();
  const hook = (props: HookProps) => ({ fetch: (req: Request) => handleOutbound(req, props, hookDeps) });
  const log = (line: string) => void logs.push(line);
  workspace = new Workspace({
    sql,
    container,
    mounts,
    backups,
    hook,
    ...(opts.apart || chatContainers.length > 0
      ? {
          sandboxes: {
            lanes: [...(opts.apart ? (['job'] as const) : []), ...CHAT_LANES.slice(0, chatContainers.length)],
            open: (lane: SandboxLane, workspaceId: () => string, lastStart: LastStart) => {
              const n = CHAT_LANES.findIndex((one) => one === lane);
              const sandbox =
                lane === 'job'
                  ? { container: jobContainer, mounts: jobMounts }
                  : { container: chatContainers[n]!, mounts: chatMounts[n]!, backups: chatBackups[n]! };
              const name = sandboxName(WS, lane);
              const called = (method: string) => void calls.push(`${lane} ${method}`);
              return remoteLane(
                remoteSandbox({ ...sandbox, hook, name, workspaceId, lastStart, log, called, closeOnlyStarted: lane !== 'job' }).remote,
              );
            },
          },
        }
      : {}),
    sockets: () => [socket],
    setAlarm: async (at) => {
      alarms.push(at);
    },
    restart: async (reason) => {
      restarts.push(reason);
    },
    sync: async () => {},
    waitUntil: (p) => {
      pending.push(p);
    },
    limiter: opts.limiter ?? {
      allow: async (ws, kind) => {
        limiterCalls.push(`${ws} ${kind}`);
        return { ok: true };
      },
    },
    image: 'registry.example/madison-sandbox@sha256:abc',
    now: () => clock.now,
    randomHex: () => (++ids).toString(16).padStart(64, '0'),
    randomUUID: () => `00000000-0000-4000-8000-${(++ids).toString().padStart(12, '0')}`,
    log: (line) => logs.push(line),
    textFirstMs: 0,
    ...opts.deps,
  });
  workspace.bind(WS, WS);
  let messages = 0;
  return {
    workspace,
    sql,
    container,
    jobContainer,
    jobMounts,
    calls,
    chatContainers,
    chatMounts,
    chatBackups,
    mounts,
    backups,
    socket,
    upstream,
    logs,
    alarms,
    restarts,
    clock,
    limiterCalls,
    async settle() {
      while (pending.length > 0) await pending.shift();
    },
    async send(chatId, text) {
      const answer = await workspace.sendMessage({ chatId, messageId: `m-${++messages}`, text, userEmail: 'staff@example.com' });
      return answer.ok ? null : answer.message;
    },
    answer(cardId, allow, message, userId) {
      const chatId = socket.cards().find((card) => card.id === cardId)?.chatId ?? 'none';
      const answer = workspace.answerCard({ chatId, cardId, allow, message, userId, userEmail: 'staff@example.com' });
      return answer.ok ? null : answer.message;
    },
  };
}

/** Claude Code's stream-json lines for one answer. */
export const claudeLines = (sessionId: string, text: string, structured?: unknown): string[] => [
  JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }),
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: sessionId,
    result: text,
    ...(structured === undefined ? {} : { structured_output: structured }),
  }),
];

/** The addresses a run's CLI got, read back from its command line and environment. */
export function runAddresses(exec: FakeExec): { ai: string; zernio: string; madison: string | null } {
  const config = exec.argv[exec.argv.indexOf('--mcp-config') + 1]!;
  const servers = (JSON.parse(config) as { mcpServers: { zernio: { url: string }; madison?: { url: string } } }).mcpServers;
  return { ai: exec.options.env!.ANTHROPIC_BASE_URL!, zernio: servers.zernio.url, madison: servers.madison?.url ?? null };
}

/** A prompt without the history that a new CLI session starts with (src/replay.ts): most tests look at what comes after it. */
export const afterHistory = (prompt: string): string => prompt.split('\n\n[Madison: the end of the history.]\n\n').at(-1)!;
/** One MCP tools/call body. */
export const toolCall = (name: string, args: Record<string, unknown>, id = 1): string =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

/** What each access level may do next to reading (`rightsOf` of the core gives it to the workspace object). */
export const RIGHTS = {
  view: { chat: false, approve: false },
  chat: { chat: true, approve: false },
  approve: { chat: true, approve: true },
} as const;
