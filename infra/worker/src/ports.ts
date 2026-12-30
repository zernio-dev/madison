// What the Workspace Durable Object and the outbound hook need from the platform and from the other cloud parts. The
// Worker entry (index.ts) gives the real ones; the tests give fakes. Only web APIs here, so the same code runs in Node.

import type { ActionToolName, Question, Report, ShownToolName } from '@madison/chat-tools';

import type { LastCallWord } from '@madison/errors';

/** The agent programs a sandbox runs (cli.ts). */
export type Provider = 'claude' | 'codex' | 'gemini';

/** Who runs in the sandbox right now: a chat turn or a job. A job is read-only (the Zernio job rule, a read-only brain). */
export type Scope =
  /** `plan`: the chat is in plan mode now, so no call of it changes anything. */
  { kind: 'chat'; chatId: string; turnId: string; plan?: true } | { kind: 'job'; jobId: string; turnId: string };

/**
 * The model keys and Zernio token of a workspace: its own, sealed in `madison_secrets` (core secrets/workspace-key.ts).
 * Called per request by the outbound hook only: a value is never stored, logged or passed to the sandbox.
 */
export type Secrets = {
  /**
   * The workspace's own key for `provider`, or null: then every model call of that provider is refused. `savedAt` hears when that key was
   * saved (ms).
   */
  modelKey(workspaceId: string, provider: Provider, savedAt?: (at: number) => void): Promise<string | null>;
  /**
   * What the workspace calls Zernio with, or null: then every Zernio call is refused, and a person connects Zernio in Settings.
   * It throws when the workspace has a login and there is no token now: the call then asks to try again.
   */
  zernioToken(workspaceId: string): Promise<string | null>;
};

/** Sandbox time that a run held at its start (its most), and when (ms): counted at once, and settled when its sandbox stops. */
export type SandboxHold = { seconds: number; at: number };

/**
 * Why a run does not start. `busy`: only because of the runs that go now, so it may start when one of them ends. `places`: the cap of
 * sandboxes at once, when the limiter read it. `unchecked`: the caps could not be read.
 */
export type RunRefusal = { ok: false; message: string; busy?: true; places?: number; unchecked?: true };

/** How long a run may take, and what the chat or the job's answer says when it is stopped at that time. */
export type RunDeadline = { ms: number; message: string };

/** How many sandboxes of the workspace run before a run, and how many of the places it must leave free (a chat: one, for a job). */
export type RunsBefore = { running: number; kept: number };

/**
 * The limiter of runs (packages/core/limits; run-limits.ts), asked before each turn and each job. `allow`
 * counts the new turn or job when it may start; a refusal's message is for the person. `beforeRun`, before each run's
 * sandbox starts (also a chat that goes on after its card, which is not counted again), checks the caps that a run needs
 * and gives its time cap: its turn or job minutes, or less when today's sandbox hours end first. Without `beforeRun` the
 * object's own caps apply (TURN_MAX_MS, JOB_MAX_MS). What it held goes back through `used`, which counts the time a sandbox ran (0 when it never started).
 */
export type Limiter = {
  allow(workspaceId: string, kind: 'turn' | 'job', before?: RunsBefore): Promise<{ ok: true; places?: number } | RunRefusal>;
  /** What `allow` would answer for a new turn now, with nothing counted. None: not asked. */
  roomForTurn?(workspaceId: string, before?: RunsBefore): Promise<{ ok: true; places?: number } | RunRefusal>;
  beforeRun?(
    workspaceId: string,
    kind: 'turn' | 'job',
    before?: RunsBefore,
  ): Promise<{ ok: true; places?: number; deadline: RunDeadline; held?: SandboxHold } | RunRefusal>;
  used?(workspaceId: string, sandboxSeconds: number, held?: SandboxHold): Promise<void>;
  /** Before a model call that makes tokens (the outbound hook): the workspace's status and its model tokens per day. */
  canCallModel?(workspaceId: string, reserve: number): Promise<ModelVerdict>;
  /**
   * Whether what began may go on: the workspace is still active. Asked while a run goes, and before a staged ad change is written. Throws
   * when it cannot be read. None: it may.
   */
  mayGoOn?(workspaceId: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /** After a model call: the tokens its answer used, in place of its reservation. */
  recordTokens?(workspaceId: string, tokens: number, reserved?: Reservation): Promise<void>;
  /** Checks and counts one web_fetch of a chat against the day's cap (`webFetchesPerDay`). None: every fetch is refused. */
  webFetch?(workspaceId: string): Promise<WebVerdict>;
  /** The web searches one run may make (`webSearchesPerTurn`). None, or a failed read: no search. */
  webSearchCap?(workspaceId: string): Promise<number>;
  /** A cap of the day that the object counts itself is reached: staff are told. It does not throw. */
  ownCapReached?(workspaceId: string, cap: OwnCap, used: number, max: number): Promise<void>;
};
/** What the object counts itself: the characters its chats stored, and the reads of the brain mount. */
export type OwnCap = 'storedChatsPerDay' | 'brainReadsPerDay';

/** A check of the outbound hook: allowed, or refused with a message for the model (`unchecked`: the caps could not be read). */
export type WebVerdict = { ok: true } | { ok: false; message: string; unchecked?: boolean };

/** A call of Madison's own tools that the thread draws: its input as the tool's check took it, and the tool's answer. */
export type ShownCall = { name: ShownToolName; input: Record<string, unknown>; answer: string };
/** Whether the chat shows it, or why not, for the model. */
export type ShownVerdict = { ok: true } | { ok: false; message: string };

/** A call of a tool that reads or changes what people edit in the app, checked against the tool's shape. */
export type ActionCall = { name: ActionToolName; input: Record<string, unknown> };
/** The tool's answer, or that the call waits on its card (`waits`), or why it did not run: a text for the model. */
export type ActionVerdict = { ok: boolean; text: string };

/** One call, with who it is for: the person whose words the turn follows, and for a write who allowed it. */
export type Action = {
  chatId: string;
  staffEmail: string;
  approvedBy: string | null;
  tool: ActionToolName;
  input: Record<string, unknown>;
};
/** What the tool answers, or why the app refused the call: nothing was changed then. Anything else throws. */
export type ActionResult = { ok: true; result: unknown } | { ok: false; message: string };

/** The report's id and revision, or why it is not published; `unknown`: the chat has no report with the given id. */
export type ReportVerdict =
  | { ok: true; reportId: string; revision: number }
  | { ok: false; message: string }
  | { ok: false; unknown: true };

/** The Durable Object's side of the hook (RPC on the workspace's object). */
/** The tokens a model call's check counted before it went (its most), and when (ms): its answer settles them. */
export type Reservation = { tokens: number; at: number };

/**
 * May a model call go on (with its reservation), or a refusal for the CLI. `unchecked` (a 503, which the CLIs try again):
 * the limits could not be read, or (`wait`) other calls' open reservations hold the cap for a moment.
 */
/**
 * `model`: the one that the run goes on with, in place of Gemini's first one (busyModel). `leaveOut`: the organization refused a field of
 * Claude Code in this run (noteRefusedField), so the call goes without it.
 */
export type ModelVerdict =
  | { ok: true; reserved?: Reservation; model?: string; leaveOut?: true }
  | { ok: false; message: string; unchecked?: true; wait?: true };

/** What a provider's answer said of the key of the call: `word` null: it took it. `savedAt`: when that key was saved (ms). */
export type KeyCall = { provider: Provider; savedAt: number; word: LastCallWord | null };

export type HookHost = {
  /**
   * The scope of the run that holds `token`; null when no run holds it (a run ended, or a process guessed). Asked once for each request of
   * the sandbox, and counted: `too many` when the run sends more than its share (request-rate.ts).
   */
  scopeOf(token: string): Promise<Scope | 'too many' | null>;
  /** The same, for a request that waited after its first question: not counted again. */
  scopeAgain?(token: string): Promise<Scope | null>;
  /** The organization of the key refused the field that Claude Code adds by itself: the later calls of the run go without it. */
  noteRefusedField?(token: string): Promise<void>;
  /** Before a tool call of the run that holds `token` goes on: from now on its turn did something. */
  noteCall?(token: string): Promise<void>;
  /** Room in the memory of the hook for a large body of the run that holds `token` (request-body.ts); null: no run holds it. */
  holdBody(token: string, bytes: number): Promise<number | 'no room' | null>;
  releaseBody(token: string, id: number, kept?: number): Promise<void>;
  /** Uses up staff's Allow of this exact call in the run's chat; false when there is none, null when it could not be checked (it stays). */
  useApproval(token: string, toolName: string, input: Record<string, unknown>): Promise<boolean | null>;
  /** Opens the Allow / Deny card of a call and parks the run: the sandbox sleeps until staff answer. */
  hold(
    token: string,
    call: { toolName: string; input: Record<string, unknown>; message: string },
  ): Promise<{ held: boolean; reason?: string }>;
  /** Before a model call that makes tokens: whether the run may make it; `reserve` (its most) is counted at once. */
  modelAllowed(token: string, reserve: number): Promise<ModelVerdict>;
  /** After a model call: the tokens its answer used, in place of its reservation. `call`: what the answer said of the key, when it did. */
  modelUsed(tokens: number, reserved?: Reservation, call?: KeyCall): Promise<void>;
  /** web_fetch (web-mcp.ts): checks and counts one fetch of the chat run that holds `token`. None: refused. */
  webFetch?(token: string): Promise<WebVerdict>;
  /** Why the run that holds `token` does not open pages of the first of `hosts` that it may not (a scheduled run: routine-sites.ts); null when it may open all. `from`: after a redirect, the host that was asked for. */
  siteRefusal(token: string, hosts: string | readonly string[], from?: string): Promise<string | null>;
  /** Publishes a checked report in the chat of the run that holds `token`. None: refused. */
  publishReport?(token: string, report: Report): Promise<ReportVerdict>;
  /** Runs a routine, alert or chat tool for the person of the run that holds `token`; a write waits on its card first. None: refused. */
  runAction?(token: string, call: ActionCall): Promise<ActionVerdict>;
  /** Asks the person on a card, and parks the run that holds `token` until the answer. None: refused. */
  askPerson?(token: string, questions: Question[]): Promise<ShownVerdict>;
  /** Shows the plan of a chat in plan mode on a card, and parks the run that holds `token` until the answer. None: refused. */
  proposePlan?(token: string, plan: string): Promise<ShownVerdict>;
  /** Puts a checked call of a tool that the thread draws (a chart, a rule card) into the chat of the run that holds `token`. None: refused. */
  showTool?(token: string, call: ShownCall): Promise<ShownVerdict>;
  /**
   * Anthropic web search (web-search.ts): holds up to `asked` searches of the run's budget and says how many (0: none left,
   * or not a chat run). None: no search.
   */
  holdSearches?(token: string, asked: number): Promise<number>;
  /** Gives back the searches held for one request and not used; `used` null: unknown, nothing is given back. */
  releaseSearches?(token: string, held: number, used: number | null): Promise<void>;
  /** A staged ad change that Zernio's answer named, for the chat of the run that holds `token`; false: not kept. */
  noteStagedChange?(token: string, changeId: string): Promise<boolean>;
  /**
   * The hook itself refused a model call of the run that holds `token` (no provider did). `message` is what the person reads when the run
   * fails of it; null: a call that no person can act on.
   */
  noteModelRefusal?(token: string, message: string | null): Promise<void>;
  /** Google is busy with Gemini's first model: the model that this call, and the rest of the run, goes on with. Null: none, it stays. */
  busyModel?(token: string): Promise<string | null>;
  /** What the provider answered to a model call of a job (workspace.ts `busyJob`). A call with no answer is not told. */
  noteJobAnswer?(token: string, model: string, answer: ModelAnswer): Promise<void>;
  /** The provider's own count of a model call of a job, once for each call; not told for an estimate. */
  noteJobTokens?(token: string, tokens: number): Promise<void>;
};

/**
 * `good`: tokens came. `busy`: too much to do now, no tokens. `refused`: the key, the credit, a limit or the request. `down`: another error of
 * the provider itself. `failed`: any other one, on the way to it.
 */
export type ModelAnswer = 'good' | 'busy' | 'refused' | 'down' | 'failed';

/** A process that `exec` started (a subset of the Workers `ExecProcess`). */
export type ProcessLike = {
  readonly pid: number;
  readonly stdout?: ReadableStream<Uint8Array> | null;
  readonly stderr?: ReadableStream<Uint8Array> | null;
  readonly exitCode: Promise<number>;
  kill(signal?: number): void;
};

export type ExecOptions = {
  cwd?: string;
  env?: Record<string, string>;
  stdin?: ReadableStream<Uint8Array>;
  stdout?: 'pipe' | 'ignore';
  stderr?: 'pipe' | 'ignore' | 'combined';
};

export type StartOptions = {
  image: string;
  instance: 'lite' | 'basic' | 'standard-1' | 'standard-2';
  enableInternet: false;
  env?: Record<string, string>;
  labels?: Record<string, string>;
};

/** The parts of `ctx.container` (Durable Object container API) that the workspace uses. */
export type ContainerLike = {
  readonly running: boolean;
  start(options: StartOptions): void;
  exec(cmd: string[], options?: ExecOptions): Promise<ProcessLike>;
  destroy(reason?: unknown): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  interceptOutboundHttp(addr: string, binding: FetcherLike): Promise<void>;
  interceptOutboundHttps(addr: string, binding: FetcherLike): Promise<void>;
  interceptAllOutboundHttp(binding: FetcherLike): Promise<void>;
};

export type FetcherLike = { fetch(request: Request): Promise<Response> };

/**
 * The workspace's brain, mounted read-only at BRAIN_DIR (S3Mount through the Worker's S3Gateway, with the brain store's
 * `brainMount`). What a chat learns reaches the brain only through a publish, never through the mount.
 */
export type MountsLike = {
  mountBrain(workspaceId: string): Promise<void>;
};

/** A saved folder of the sandbox (DirectoryBackup's record): a plain object kept in the Durable Object. */
export type BackupRecord = {
  readonly id: string;
  readonly dir: string;
  readonly size: number;
  readonly sha256: string;
  readonly format: string;
  readonly name?: string;
};

/** The HOME of a chat (its CLI's session files) saved to and restored from R2 `ws/<id>/chat-homes/` (DirectoryBackup). */
export type BackupsLike = HomeCopies & {
  delete(record: BackupRecord): Promise<void>;
  /** Every copy in the storage, also one that no record names. */
  list(): Promise<StoredCopy[]>;
};
/** The part that works in a sandbox: each sandbox of a chat has its own. */
export type HomeCopies = {
  /** Routes the backup traffic; call before the catch-all intercept. */
  intercept(): Promise<void>;
  backup(options: { dir: string; exclude?: readonly string[]; name?: string; signal?: AbortSignal }): Promise<BackupRecord>;
  restore(record: BackupRecord, options?: { dir?: string; signal?: AbortSignal }): Promise<void>;
};
/** A copy as the storage has it. `name`: the id of its chat. */
export type StoredCopy = { id: string; name?: string; size: number; at: number };

/** A browser's WebSocket as the Durable Object keeps it (hibernation API). */
export type SocketLike = { send(data: string): void; close(code?: number, reason?: string): void };

/** `ctx.storage.sql`: the Durable Object's SQLite. */
export type SqlLike = {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
};

/** One file a chat staged in its brain copy, as madison-agentd's StagedFile (the chat's card shows it). */
export type StagedBrainFile = {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  additions: number;
  deletions: number;
  diff: string;
};
/**
 * A chat's staged change: each path, what was done to it and its base version, the bytes of each added or modified one,
 * and the version of the set (a decision drops only the set that the person saw).
 */
export type StagedBrain = {
  entries: Array<{ path: string; status: 'modified' | 'added' | 'deleted'; base: string | null }>;
  files: Map<string, Uint8Array>;
  version?: string;
  missing?: string[];
};
/** The images of the chats' messages, in the workspace's part of the brain bucket (packages/core/madison/brain/store/chat-images.ts). */
export type ChatImagesLike = {
  /** The type of an image, read from its first bytes; null for any other file. */
  typeOf(image: Uint8Array): string | null;
  save(workspaceId: string, chatId: string, messageId: string, images: Uint8Array[]): Promise<void>;
  read(workspaceId: string, chatId: string, messageId: string, index: number): Promise<{ mediaType: string; data: Uint8Array } | null>;
  /** Removes the images of a chat. */
  drop(workspaceId: string, chatId: string): Promise<void>;
};

/** The brain's R2 versions (path to etag and SHA-256). */
export type BrainBaseLike = Map<string, { etag: string; sha256: string | null }>;

/**
 * The R2 side of a chat's brain edits (packages/core/madison/brain/store/chat-staged.ts, wired in index.ts with the brain
 * bucket): the brain's versions, and what each chat staged, outside the brain. The sandbox's side is brain-copy.ts.
 */
export type BrainEditsLike = {
  base(workspaceId: string): Promise<BrainBaseLike>;
  staged(workspaceId: string, chatId: string): Promise<StagedBrain | null>;
  stage(
    workspaceId: string,
    chatId: string,
    input: {
      base: BrainBaseLike;
      before: ReadonlyMap<string, string>;
      copy: ReadonlyMap<string, string>;
      read: (path: string) => Promise<Uint8Array | null>;
      signal?: AbortSignal;
      overlaid?: ReadonlySet<string>;
    },
  ): Promise<{
    files: StagedBrainFile[];
    /** The version of the staged set that `files` shows. */
    version?: string | null;
    /** Whether the run removed CLAUDE.md, which stays. */
    masterKept?: boolean;
    skipped: string[];
    changed: boolean;
    lost?: boolean;
    /** Changed pages that were not kept because they are not plain text. */
    notText?: string[];
  }>;
  /** Each staged path and what was done to it, with no bytes read, and the version of the set. */
  paths(
    workspaceId: string,
    chatId: string,
  ): Promise<{ files: Array<{ path: string; status: 'modified' | 'added' | 'deleted' }>; version: string | null }>;
  /** What is staged now as the chat's card shows it, with the version of the set. */
  card(workspaceId: string, chatId: string): Promise<{ files: StagedBrainFile[]; version: string | null }>;
  /** Drops the staged set; with `ifVersion`, only that version of it. Gives whether it dropped. */
  drop(workspaceId: string, chatId: string, ifVersion?: string): Promise<boolean>;
  /** Removes the staged entries that the brain now has as staged (published meanwhile). */
  prune(workspaceId: string, chatId: string, signal?: AbortSignal): Promise<void>;
};
