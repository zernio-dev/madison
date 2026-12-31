// The Workspace Durable Object's logic: one per workspace. It keeps the live chat
// state, talks to the browsers over WebSockets, holds the Allow / Deny cards, and drives the workspace's sandboxes (sandbox-lane.ts):
// - A turn: the limiter (packages/core/limits) first; then the sandbox starts if it sleeps, with no Internet and only the hook's
//   intercepts, the brain prefix mounted from R2 and HOME (the CLIs' session files) restored from R2; the CLI runs, and its
//   output streams to the browsers.
// - A card: the hook asks for it (`hold`). The run stops its CLI, saves HOME to R2 and stops the sandbox: the card waits
//   here for free. On Allow or Deny the chat resumes in a new sandbox, and an Allow lets that exact call pass once.
// - A job (from the scheduler's Workflow): read-only (the Zernio job rule and a read-only brain); its sandbox is stopped after
//   it, so nothing of a job runs on in a chat's sandbox.
// One run at a time in each sandbox. The first chat runs in the object's own container; the chats beside it, and jobs, each have one in
// another object (sandbox-lane.ts, sandbox-remote.ts), so a chat never waits for a job. index.ts gives the platform parts (ports.ts); the tests give fakes.

import { callKey } from '../../../apps/server/src/mcp-message.ts';
import { restoreWaits, resultMemory, savedWaits } from '../../../apps/server/src/ad-change-results.ts';
import { type AdChangeBatches, adChangeBatches, type MayGo, ON_ITS_WAY } from '../../../apps/server/src/ad-change-batches.ts';
import { type AdChangesClient, adChangesClient, confirmTurns, type KnownIds } from '../../../apps/server/src/ad-changes.ts';
import { BRAIN_READS_PER_DAY, BRAIN_READS_PER_RUN, type BrainReader } from './brain-reads.ts';
import { BodyRoom, countValues, MAX_BODY_VALUES, SMALL_BODY } from './request-body.ts';
import { type Allowance, fullAllowance, takeRequest } from './request-rate.ts';
import type {
  ChatAnswer,
  ChatLastEvents,
  RefusedCall,
  RefusedCalls,
  SavedHomes,
  ZernioReply,
  ZernioSource,
  WorkspaceChatMore,
  WorkspaceChatRpc,
} from '../../../packages/core/madison/workspace-chat-rpc.ts';
import { messageRefusal, pausedRun, pausedText } from '@madison/errors/paused';
import type { JobModel, JobResultSchema, JobRunAnswer } from '../../../packages/core/madison/workspace-job-rpc.ts';
import {
  actionAnswer,
  AGENT_WRITE_TOOL_NAMES,
  answersText,
  CHAT_TOOLS,
  type ChatToolName,
  checkHint,
  publishedAnswer,
  type Question,
  type Report,
  REPORT_EVENT,
  cleanTitle,
  inputSchemaOf,
  PLAN_MODE_REFUSAL,
  RULE_DRAFT_FAILED,
  RULE_DRAFT_LATE,
  RULE_DRAFT_PROMPT,
  RULE_WORDS_MAX,
  type RuleDraftAnswer,
  ruleDraftAnswer,
  ruleDraftMessage,
  type RuleDraftRequest,
  ruleDraftSchema,
  STANDS_FOR,
  TITLE_PROMPT,
  titlePrompt,
  siteLeftOut,
  siteRefusal,
  sitesOfRun,
  UNATTENDED_MARK,
  STEP_FAILED,
} from '@madison/chat-tools';
import { messageNote } from './message-note.ts';
import {
  errorForLog,
  keyErrorForLog,
  lastCallText,
  type ModelErrorSignal,
  type ModelErrorKind,
  modelErrorKind,
  modelErrorText,
  noKeyText,
  reportError,
} from '@madison/errors';
import { cardFiles, copyBrain, copyHashes, layDefaults, overlayStaged, readCopyFile, readUpTo } from './brain-copy.ts';
import { GEMINI_DEFAULT_MODEL, GEMINI_MODEL_NAMES, GEMINI_SECOND_MODEL } from '../../../apps/server/src/runtime/gemini-base.ts';
import { jsonAnswer, jsonInstructions } from '../../../apps/server/src/runtime/job-answer.ts';
import { type CliEvent, type CliImage, cliRun, INSTRUCTIONS, jobAnswer, jobMessage, parseLine } from './cli.ts';
import {
  AI_HOST,
  ALLOW_NOT_CHECKED,
  APPROVAL_MS,
  BRAIN_COPY_MS,
  BRAIN_DIR,
  CARD_MS,
  HOME_DIR,
  HOME_EXCLUDE,
  INACTIVITY_MS,
  INSTANCE,
  HOME_COPY_MS,
  JOB_MAX_MS,
  CHECK_MS,
  SANDBOX_SLACK_MS,
  SET_UP_MS,
  START_CLI_MS,
  KILL_GRACE_MS,
  HOME_DELETE_RETRY_MS,
  MAX_HOME_MB,
  MAX_HOMES_MB,
  MAX_CHAT_IMAGE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_MESSAGE,
  MAX_OPEN_CARDS,
  MAX_OUTPUT_LINE,
  MAX_RUN_OUTPUT,
  MAX_SHOWN,
  MAX_STORED_PER_DAY,
  PLAIN_ID,
  REPLAY_PART,
  TOOLS_HOST,
  TURN_MAX_MS,
  WORK_DIR,
  WORKSPACE_ID,
  ZERNIO_HOST,
} from './config.ts';
import type { HookProps } from './outbound.ts';
import type {
  BackupRecord,
  Action,
  ActionCall,
  ActionResult,
  ActionVerdict,
  BackupsLike,
  BrainBaseLike,
  BrainEditsLike,
  ChatImagesLike,
  ContainerLike,
  FetcherLike,
  HookHost,
  Limiter,
  OwnCap,
  KeyCall,
  ModelAnswer,
  ModelVerdict,
  Reservation,
  MountsLike,
  ProcessLike,
  Provider,
  RunDeadline,
  SandboxHold,
  Scope,
  ReportVerdict,
  ShownCall,
  ShownVerdict,
  SocketLike,
  SqlLike,
  StagedBrainFile,
  StoredCopy,
  WebVerdict,
} from './ports.ts';
import { wrongArguments } from './wrong-arguments.ts';
import {
  allowedCall,
  currentEvents,
  earlierConversation,
  filesText,
  forHistory,
  noMark,
  type OldImage,
  oldImages,
  shortTool,
  withoutHeard,
} from './replay.ts';
import { hasPlace } from './run-limits.ts';
import type { SandboxLane as SandboxLaneName } from './sandbox-host.ts';
import { type LaneSandbox, SandboxLane, SandboxLostError } from './sandbox-lane.ts';
import type { LastStart } from './sandbox-remote.ts';
import { type SmallTurn, smallTurnCall, smallTurnText } from './small-turn.ts';
import { Steps } from './steps.ts';
import { type Card, type ChatEvent, type RunStatus, Store } from './store.ts';
import { SEARCHES_USED } from './web-search.ts';

/** Why the object closes a chat's socket that has more stored events than one gets. */
const MORE: WorkspaceChatMore = 'more';

export type WorkspaceDeps = {
  sql: SqlLike;
  container: ContainerLike;
  mounts: MountsLike;
  backups: BackupsLike;
  /** The hook's entrypoint for one route, with props from here (never from the sandbox). */
  hook(props: HookProps): FetcherLike;
  /**
   * The sandboxes in objects of their own (sandbox-remote.ts): one for jobs, so that a chat never waits for a job, and those for the
   * chats that go beside the first one. A run whose kind has none runs in the workspace object's container, one at a time.
   */
  sandboxes?: {
    lanes: readonly SandboxLaneName[];
    open(lane: SandboxLaneName, workspaceId: () => string, lastStart: LastStart): LaneSandbox;
  };
  /**
   * False: jobs, or chats, go to the workspace object's container again, though `sandboxes` is there. The way back after a fault: a
   * deploy that adds a class cannot be rolled back. A sandbox that still runs is stopped and counted either way.
   */
  jobsApart?: boolean;
  chatsApart?: boolean;
  /** The sockets that stream one chat's events to the app Worker (ctx.getWebSockets(<chat tag>)). */
  sockets(chatId: string): SocketLike[];
  /**
   * The workspace's model choice (its sealed row in Postgres), read before each run: the one source of the provider
   * of new chats and of jobs, and of the model. Null (or no reader): Claude, with the CLI's own model.
   */
  modelChoice?(workspaceId: string): Promise<{ provider: Provider; model: string | null } | null>;
  /**
   * Whether the workspace has a key for this provider's CLI (read as the outbound hook reads it, not kept). False: a chat
   * says so at once, with no sandbox started and no model call. A read that fails (or no reader) lets the run go on: the
   * hook then answers the CLI's call.
   */
  hasModelKey?(workspaceId: string, provider: Provider): Promise<boolean>;
  /**
   * What this person may do in the workspace now, or null when they are not in it (`rightsOf` of core members/levels.ts). Asked
   * for a message and an answer on a card, again when a message leaves the line (its turn acts for that person, whose level can have gone
   * down while it waited), for who allowed a call, and before each call to Zernio with ad changes that a person confirmed. None: not asked.
   */
  rightsOf?(workspaceId: string, who: Person): Promise<Rights | null>;
  /** The workspace's own Zernio login or key, read for one list or decision of its staged ad changes (never kept). */
  zernioAccess?(workspaceId: string): Promise<ZernioAccess>;
  /** Whether two logins or keys are of one Zernio workspace (`sameSource` of the core). Without it no change with a source is confirmed. */
  sameZernio?(a: ZernioSource, b: ZernioSource): boolean;
  /** Zernio's ad changes API with that key (ad-changes.ts of the agent service); tests give a fake. */
  adChanges?(apiKey: string): AdChangesClient;
  /** The Zernio API the sandboxes' MCP server speaks (from its address): the changes are listed and decided in the same one. */
  zernioApi?: 'v1' | 'v2';
  /**
   * The R2 side of a chat's brain edits: a chat's writable copy starts from the brain's versions, and what the chat changed
   * is staged for a person to publish (brain-copy.ts). None: chats get the read-only mount, as jobs do.
   */
  brainEdits?: BrainEditsLike;
  /** The images of the chats' messages (R2). Without it a message with an image is refused. */
  chatImages?: ChatImagesLike;
  /** Keeps a chat's report in Postgres, which gives its id and revision; null: no such chat, or no such report in it. */
  saveReport?(workspaceId: string, chatId: string, report: Report): Promise<{ reportId: string; revision: number } | null>;
  /** Runs a routine, alert or chat tool in the workspace, for the person of the turn (actions.ts). */
  runAction?(workspaceId: string, action: Action): Promise<ActionResult>;
  setAlarm(at: number): Promise<void>;
  /** Ends this object with all that hangs in it (ctx.abort), its storage kept: the next request or alarm starts it afresh. */
  restart(reason: string): Promise<void>;
  /** Waits until the storage has all that was written (ctx.storage.sync). */
  sync(): Promise<void>;
  /** When this isolate made its first workspace object: only for the log line of a restart. */
  isolateSince?: number;
  /** Keeps the object alive for a run that a socket message started. */
  waitUntil(promise: Promise<unknown>): void;
  limiter: Limiter;
  /** The sandbox image (a value of ctx.container.images). */
  image: string;
  now?: () => number;
  /** 32 random bytes as hex. */
  randomHex?: () => string;
  randomUUID?: () => string;
  log?: (line: string) => void;
  /** The time caps of a turn and a job (defaults: TURN_MAX_MS, JOB_MAX_MS). */
  turnMaxMs?: number;
  /** How long a run may take to end after a kill or after its CLI exits, before its sandbox is stopped. */
  graceMs?: number;
  /** How long a card waits for the text that the CLI wrote before it; default TEXT_FIRST_MS. */
  textFirstMs?: number;
  /** How long a chat's list waits for the staged ad changes of other chats. */
  othersWaitMs?: number;
  /** The deadline of saveReport; default SAVE_REPORT_MS. */
  saveReportMs?: number;
  /** The deadline of a sandbox's set-up, and of a stop. */
  setUpMs?: number;
  /** The most time for the limiter's check before a run; default CHECK_MS. */
  checkMs?: number;
  /** The most time for each step before a restart of its own; default BEFORE_RESTART_MS. */
  beforeRestartMs?: number;
  /** The most time for the files of the CLI, again for the note of the menus, and again for the start of its process; default START_CLI_MS. */
  startCliMs?: number;
  stopMs?: number;
  /** How long a message or a job waits for the sandbox that a restart left behind. */
  settleMs?: number;
  /** The deadline of runAction; default ACTION_MS. */
  actionMs?: number;
  /** The deadline of a HOME save or restore. */
  homeCopyMs?: number;
  /** The deadline of a chat's brain copy, and of its staging after the run. */
  brainCopyMs?: number;
  /** How long the object waits for R2 to keep a message's images; a test makes it short. */
  imageMs?: number;
  jobMaxMs?: number;
  /** How often a run asks whether its workspace is still active; default STILL_ACTIVE_MS. */
  stillActiveMs?: number;
  /** The caps of what a run and a workspace may write, for the tests; default MAX_RUN_OUTPUT, MAX_STORED_PER_DAY and MAX_HOME_MB. */
  runOutputMax?: number;
  storedPerDay?: number;
  homeMaxMb?: number;
  homesMaxMb?: number;
  /** As brain-reads.ts, for the tests. */
  brainReadsPerRun?: number;
  brainReadsPerDay?: number;
  /** How long a large request body waits for room (request-body.ts); tests give a short one. */
  bodyWaitMs?: number;
};

/**
 * The form of a model's name, and never an API key: the rule of `isCloudModelId` (packages/core/madison/setup/cloud-keys-contract.ts), which
 * the type check of this package cannot import. The web app has checked that the workspace may choose the model.
 */
const isModelId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) && !/^(sk[-_]|AIza|AQ\.)/i.test(value);
const MODEL_ERROR_LOG_CHARS = 300;
const SIGTERM = 15;
/** While a run goes, the alarm comes this often: well under the 70 to 140 seconds after which a quiet object is put away. */
const WATCH_MS = 30_000;
/** The most time for the alarm, and again for the storage, before the object starts itself afresh: what hangs must end also without them. */
const BEFORE_RESTART_MS = 5_000;
/** For the log line of a restart (`logRestart`): when the alarm last came while a run went, and why this object started itself afresh. */
const WATCHED_AT = 'watched_at';
const OWN_RESTART = 'own_restart';
/** The last job that started, with its provider and model: a restart loses them from memory (`closeCutJob`). */
const LAST_JOB = 'last_job';
/** A run asks this often whether its workspace is still active: a suspended one stops within a minute. */
const STILL_ACTIVE_MS = 30_000;
const SIGKILL = 9;
/** A run hangs when it goes on for this long after its time cap (`hangs`). So a younger run never hangs, whatever its cap is. */
const HANG_SLACK_MS = SANDBOX_SLACK_MS + 4 * BRAIN_COPY_MS + CHECK_MS + 2 * 60_000;

/** The promise, or an error once `ms` have passed (also aborting the work through `signal`). */
async function withDeadline<T>(ms: number, what: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error(`${what} took too long`), { name: 'DeadlineError' }));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const READS_ONLY =
  'Madison can only read the brain in this turn: what she changes in it now is not kept. To change it, send your message again.';
const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'gemini'];

type RuleWords = Pick<RuleDraftRequest, 'text' | 'customerId' | 'context'>;
/** The app sends at most 2,000 characters of a message for its title, and 40,000 of a rule's data. */
const MAX_TITLE_TEXT = 4_000;
const MAX_RULE_CONTEXT = 40_000;
/** The time limits of the two short model calls, and how many of them go at the same time. */
const TITLE_MS = 20_000;
const RULE_DRAFT_MS = 60_000;
const MAX_SMALL_TURNS = 3;
type SentMessage = Parameters<WorkspaceChatRpc['sendMessage']>[1];
/** The most of an app's note that a message keeps. */
const MAX_NOTE = 10_000;
/** The most confirms that one call of the app names. */
const MAX_CONFIRMS = 500;
/** When a confirm whose result Zernio did not give may be read again (`savedWaits`). */
const RESULT_WAITS = 'ad_change_result_waits';

/** One sandbox of the workspace, with the run in it. */
type Lane = SandboxLane<Run>;

/** A run that goes now, in its lane. */
type Run = {
  id: string;
  startedAt: number;
  /** Its place among the runs of this object, in the order of their starts. */
  order: number;
  lane: Lane;
  token: string;
  scope: Scope;
  provider: Provider;
  process: ProcessLike | null;
  /** Set when a card parked the run: the CLI was stopped on purpose. */
  parkedBy: string | null;
  /** Starts the grace time after which a run that has not ended is cut off (set while the CLI runs). */
  stopLater: (() => void) | null;
  /** The CLI's session of this run: the chat's once HOME is saved with it. */
  session: string | null;
  /** The bytes of images that this run gave its session. */
  imageBytes: number;
  /** The model answered on what its CLI sent, the images too. */
  accepted: boolean;
  /** Its CLI began a tool call, also one whose result never came: what it did would be done twice by the same message. */
  called: boolean;
  /** Codex told an error of its own as an item, and it answered or thought: together they count as work, because the turn went on. */
  noticed: boolean;
  spoke: boolean;
  /** Its turn failed, maybe for an image it had (`mayRefuseImages`). */
  imagesRefused: boolean;
  /** Set when the CLI ended: from then on the run's addresses serve nobody (a process it left behind is refused). */
  cliDone: boolean;
  stoppedFor: string | null;
  /** A call waits to open its Allow card (hold): no other call goes on, because the card then stops the CLI. */
  holding: boolean;
  /** The checks of Allows that go now (useApproval), and how many calls were let through: a card does not stop such a call (beforeCard). */
  allowChecks: Set<Promise<unknown>>;
  letThrough: number;
  /** Set when staff stopped the turn (interruptChat): it ends as interrupted, not as an error. */
  interrupted: boolean;
  texts: string[];
  /** The text of the answer that Gemini gave so far in pieces: one message once it called a tool or ended. */
  piece: string;
  /** The tool calls that the chat shows. */
  steps: Steps;
  /** A job's result schema; null for a chat. */
  resultSchema: JobResultSchema | null;
  /** Claude Code's structured output of a job (its result line). */
  structured: unknown;
  /** What the provider or the CLI said when the run failed, raw: for the log, and to pick the person's text. */
  modelError: ModelErrorSignal | null;
  /** Madison's own refusal of the run's last model call (the hook's); its `message` is the person's text, when there is one. */
  refusal: { message: string | null } | null;
  /** The organization of the key refused a field that Claude Code adds by itself (noteRefusedField). */
  refusedField: boolean;
  /** Its model calls that the limiter let through, and how many of them found Gemini's first model busy (busyModel). */
  modelCalls: number;
  busyCalls: number;
  /** A person chose the model of this run. */
  modelChosen: boolean;
  /** The chosen model. */
  model: string | null;
  /** The model that was chosen for its chat (`model` null: the provider's default); null when the workspace's runs. */
  chatModel: { model: string | null } | null;
  /** What the provider answered to the calls of a job (noteJobAnswer): the last one, the models that gave tokens, and whether it refused one. */
  last: { model: string; answer: ModelAnswer } | null;
  goodModels: Set<string>;
  refusedCall: boolean;
  /** The tokens of a job's calls, and how many of its calls are in the sum (noteJobTokens). */
  tokens: number;
  countedCalls: number;
  /** The Gemini model that it starts with; null for another provider. */
  geminiModel: string | null;
  /** The model that it goes on with, and whether the chat says so already. */
  secondModel: string | null;
  secondModelSaid: boolean;
  /** What the person reads when the run failed, with its error id. */
  failure: string | null;
  /** What went wrong at the provider, when it did: the page offers the owner what can be changed. */
  failureKind: ModelErrorKind | null;
  /** Set once the CLI's process started. */
  cliStarted: boolean;
  /** The CLI session of before that this run goes on in; null: a new one. */
  resumes: string | null;
  /** It goes on from the answers on a card, and not from a message. */
  resumed: boolean;
  /** Those cards. */
  answered: string[];
  /** The limiter refused it only because of the other runs that go now: it may come again. */
  busy: boolean;
  /**
   * A chat's writable brain copy (brain-copy.ts): the brain's R2 versions it was made from, and each file's SHA-256 right
   * after it was made; null: no copy. With the run, not the object: another run may start or end meanwhile.
   */
  brainCopied: { base: BrainBaseLike; before: Map<string, string>; overlaid: Set<string> } | null;
  /** The run's time cap from the limiter (`beforeRun`); null: the object's own (TURN_MAX_MS, JOB_MAX_MS). */
  deadline: RunDeadline | null;
  /** The web searches the run has left (`webSearchesPerTurn`); null until its first search request reads the cap. */
  searchesLeft: number | null;
  /** The charts and cards of Madison's own tools that the run put in the chat (showTool). */
  shown: number;
  /** The requests that its sandbox may still send now (scopeOf). */
  requests: Allowance;
  /** The sites that a scheduled run asked for and may not open: each is said once in the chat. */
  leftOut: Set<string>;
  /** Room for its large request bodies (holdBody). */
  bodies: BodyRoom;
  /** The log says once that it sent too many. */
  tooMany: boolean;
  /** When each step of its start ended, in milliseconds from `startedAt`, and what was copied: one line of the log (logTimes). */
  times: Map<string, number>;
  copied: { files: number; bytes: number } | null;
  /** The units of brain reads that it may still take (takeBrainReads). */
  brainReadsLeft: number;
  /** Why it was refused more reads of the brain mount (takeBrainReads): the chat says so also when the run ends well. */
  readsFull: string | null;
  /** The message that started it; empty for a run that goes on from a card, and for a job. */
  message: string;
  /** The event of that message; null for a run that goes on from its cards. */
  messageSeq: number | null;
  /** The app told something with that message. */
  hasNews: boolean;
  /** It was refused only because its caps could not be read. */
  unchecked: boolean;
  /** How many runs had ended (`ends`) when it was refused because of the others. */
  askedAt: number | null;
  /** The images of the message that started it, until the CLI has them. */
  images: CliImage[];
  /** Its brain edits, being staged because its chat went into plan mode: its sandbox waits for it. */
  staging: Promise<void>;
  /** How many of them go now: their edits are not kept yet. */
  stagingNow: number;
  /** A chat that was in plan mode when the run started: its folder is read-only, and its instructions say so. */
  plan: boolean;
  /** Its calls of the routine, alert and chat tools: all of them, and those that wait for the app now. */
  actions: number;
  acting: number;
};

/** The CLI's text comes on its output and a card by the hook: a card waits this long, so that the words before it are stored first. */
const TEXT_FIRST_MS = 200;
/** The small models that a CLI asks beside the one of the run, for a choice or a title. */
const HELPER_MODEL = /flash-lite|haiku/;
/** Above the answer of the second model (busyModel). */
const SECOND_MODEL = `Google is busy with ${GEMINI_MODEL_NAMES[GEMINI_DEFAULT_MODEL]}. ${GEMINI_MODEL_NAMES[GEMINI_SECOND_MODEL]} answers this message.`;
/** Google's day: a limit of a day starts again at midnight there (https://ai.google.dev/gemini-api/docs/rate-limits). */
const GOOGLE_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });
/** A model for the page to offer. `isDefault`: a workspace that chose none runs on it. */
type OtherModel = { model: string; name: string; isDefault?: true };
/** Where the workspace keeps the day on which its key used up a model. */
const usedUpKey = (model: string) => `used_up:${model}`;
/** Where the workspace keeps the last call of a provider that did not take it (noteKeyCall). */
const refusedCallKey = (provider: Provider) => `refused_call:${provider}`;
/** The most of one thought in the chat. */
const MAX_THINKING = 8_000;
/** A report is saved in this time, or the model hears that it was not (less than the tools host waits, SHOW_MS). */
const SAVE_REPORT_MS = 10_000;
/** A routine, alert or chat tool ends in this time, or the model hears that it may have run (less than SHOW_MS). */
const ACTION_MS = 10_000;
/** launch_chat: the new chat, its first message (LAUNCH_MS), and its delete when that fails. Less than LAUNCH_SHOW_MS. */
const LAUNCH_ACTION_MS = 52_000;
/** The routine, alert and chat calls of one run, and those at the same time: each one is a transaction in the database. */
const MAX_ACTIONS = 50;
const MAX_ACTING = 4;
/** The most web searches one model request may hold (holdSearches). */
const SEARCHES_PER_REQUEST = 2;
/** A Zernio ad change id (ad-changes.ts). */
const STAGED_CHANGE_ID = /^[0-9a-f]{24}$/;
/** A refusal in Zernio's own shape (`{ error }`), which the app passes on as Zernio's. */
const CONNECTED_AGAIN = 'Zernio was connected again after this change was made. Discard it, and ask Madison to make it again.';
const zernioRefusal = (status: number, error: string): ZernioReply => ({ status, body: { error } });

/** What a workspace calls Zernio with now: null without a login or key. */
export type ZernioAccess = { secret: string | null; source: ZernioSource | null };

/** What a person of the workspace may do next to reading it. */
export type Rights = { chat: boolean; approve: boolean };

/**
 * Whether the change was staged in the Zernio workspace that Madison calls now. For a change of before the sources were kept: it was, when
 * the login or key of now was there already.
 */
const stagedWith = (
  { stagedAt, source }: { stagedAt: number; source: ZernioSource | null },
  now: ZernioSource | null,
  same: (a: ZernioSource, b: ZernioSource) => boolean = () => false,
): boolean => now !== null && (source ? same(source, now) : stagedAt >= Date.parse(now.since));
/** The sandbox did not start, or the workspace's files could not be read: the CLI did not run, or did not end by itself. */
const NOT_RUN_CHAT = 'Madison could not start this answer. Send your message again in a minute.';
/** For each kind of answer, and as true tomorrow: an Allow counts for a short time only, and is then asked again. */
const ANSWER_KEPT = 'Madison has your answer on the card: write in the chat to go on. She may ask for an Allow again.';
const CALL_SENT = 'Madison may already have made the call that you allowed: check it before you ask for it again.';
const NOT_FINISHED = 'Madison could not finish this answer.';
/** The most that a job used before it may run once more: the two runs together cost less than two whole ones. */
const SECOND_TRY_TOKENS = 32_000;
const IMAGE_REFUSED = `${NOT_FINISHED} Maybe the model cannot read an image of this chat, so she goes on without the images that you sent up to now.`;
const BRAIN_MAYBE_LOST =
  'Madison restarted right after this answer. If she changed files of the brain in it, look at the changes of this chat: ask again for those that are missing.';
const BRAIN_LOST =
  'The sandbox of this answer stopped too early. If Madison changed files of the brain in it, those changes are lost: ask again for them.';
const TOO_MANY = 'Madison made too many calls at once in this answer. Send your message again.';
const TOO_MANY_JOB = 'Madison made too many calls at once in this job. Later checks run as planned.';
/** When the UTC day of `now` ends: a cap of a day starts again then. */
const dayEnd = (now: number) => new Date(Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`) + 24 * 60 * 60 * 1000);
const READS_RUN_FULL = 'Madison read too many files of the brain at once and was stopped from reading more. Ask for less in one message.';
const LOST =
  'She still has the newest text of this chat, but long messages can be cut and images can be missing. She no longer has what she read before now: send again what she needs.';
const HOME_TOO_BIG = `Madison's own files of this chat got too big to keep. ${LOST}`;
const HOMES_FULL = `Madison's own files of all chats together got too big, so those of this chat were not kept. ${LOST}`;
/** The events that say what the chat's card of staged brain files shows. */
const CARD_EVENTS = ['session.staged', 'session.committed', 'session.discarded'];
/** The set-up's step waits this long for a card that is made for it: less than the app waits for the object (OBJECT_CALL_MS). */
const STEP_CARD_MS = 20_000;
const BRAIN_NOT_KEPT =
  'Not all changes to the brain were kept: too many wait already, or a file could not be read. Publish or discard some, then ask again.';
const notTextLine = (paths: string[]) =>
  `Not kept: ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}. A page of the brain must be plain UTF-8 text. Ask Madison to write it again as UTF-8.`;
const MASTER_KEPT = 'CLAUDE.md stays in the brain: Madison reads it in every chat, so a chat can change it, not remove it.';
const NOT_GONE_ON = `Madison could not go on from your answer. ${ANSWER_KEPT}`;
const NOT_RUN_JOB = 'Madison could not run the job.';
const ANOTHER_RUN = 'Another run of this workspace is going.';
const RESTARTING = 'Madison is restarting in this workspace. Try again in a minute.';
/** Under the 25 seconds that the app gives a message. */
const SETTLE_MS = 10_000;
/** All waits before a chat goes back to an edited message, also under those 25 seconds: the page must not read "failed" for a cut that still comes. */
export const EDIT_CHECK_MS = 15_000;
/** Why a card does not open now: the agent makes the call again. */
const ALLOWED_CALL_RUNS = 'A call that staff allowed runs now. Wait for its answer, then make this call again.';
/** Who allowed a call is read in this time. With the time of the call itself, less than the tools host waits (SHOW_MS, LAUNCH_SHOW_MS). */
const ALLOWED_BY_MS = 2_500;
/** How long the read of a person's level may take before a message or an answer on a card. */
const ROLE_MS = 10_000;
/** A person of the workspace, by the id or by the address that the caller has. */
export type Person = { userId: string } | { email: string };
/** The rest of a record for a copy that has none: its delete goes by the id, and nothing restores it. */
const UNRECORDED = { dir: HOME_DIR, sha256: '0'.repeat(64), format: 'tar+zstd/1' };
/** What a call reads once the workspace is being deleted (`destroy`). */
export const DELETED = 'This workspace is being deleted.';
/** How long `destroy` waits for the run it stopped: the grace time after a kill, and a minute for its tidy-up. */
const DESTROY_WAIT_MS = KILL_GRACE_MS + 60_000;
/** So many chats of a workspace wait at most: each waits with a stored message. */
const MAX_LINE = 50;
const LINE_FULL = 'Too many chats of this workspace wait for Madison already. Try again when some of them have their answer.';
/** The most characters of a call's input on a card. The object reads the cards that wait whole, and a person has to read them too. */
const MAX_CARD_INPUT = 256 * 1024;
const CARD_TOO_LARGE = 'This call is too large for a card that staff can read. Make it smaller, or split it into several calls.';
/** As the agent service says it in a scheduled run. */
const NOBODY_WATCHES =
  'This Zernio write is not available in a scheduled routine run: nobody is watching to approve it. Say in the summary what you would change, and staff can ask for it in a chat.';
const NOBODY_ASKED = 'Madison does not know who asked for this.';
const NOT_MEMBER = 'The person who sent this message is not in this workspace any more, so Madison did not start.';
const ONLY_VIEWS_NOW = 'The person who sent this message can only view this workspace now, so Madison did not start.';
const NOT_IN_WORKSPACE = 'You are not in this workspace any more.';
const ONLY_VIEWS = 'You can only view this workspace. Its owner can change that in Settings, Members.';
const NO_APPROVAL = 'Only the owner and people who may approve can confirm or reject an ad change.';
const LOOK_AGAIN_MS = 5 * 60_000;
/** The open ad changes of other chats that a list looks at: those of the last 30 days, some of them read for each list. */
const OTHERS_AT_ONCE = 4;
const MAX_CAMPAIGNS_KEPT = 1000;
const OTHERS_MS = 30 * 24 * 60 * 60_000;
/** How long a list waits for that read, and when a failed one is tried again. */
const OTHERS_WAIT_MS = 1_500;
const OTHERS_RETRY_MS = 60_000;
const IMAGE_TRIES = 3;
const IMAGE_LOST = 'Madison could not read the image of this message. Send the message again.';
const BUSY_HERE = 'Madison is busy with another turn in this chat. Try again when it ends.';
/** The page asked to send a message once more, and a newer one is there, or a call could be done twice. */
const NOT_THE_LAST = 'This chat has a newer message. Read it first.';
const WORKED_ALREADY = 'Madison may have worked on this message already. Read the chat, then write what is still missing.';
const refused = (status: 400 | 403 | 404 | 409 | 429 | 503, message: string): ChatAnswer<never> => ({ ok: false, status, message });

/** How long the object waits for R2 to keep a message's images. */
const IMAGE_MS = 10_000;

/** In steps: `fromCharCode` takes only so many arguments at once. */
const base64Of = (bytes: Uint8Array): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** How long a job's answer is kept for a step the Workflow runs again (its retries end long before). */
const JOB_ANSWER_KEEP_MS = 14 * 24 * 3_600_000;
/** A short model call that goes now. `refused`: by the hook, before the provider saw it; `refusal`: its text for the person, if it has one. */
/** So many left-out sites of one run are said in its chat. */
const MAX_LEFT_OUT = 5;

type SmallTurnEntry = { scope: Scope; refused: boolean; refusal: string | null };

type LastJob = JobModel & { jobId: string; second: boolean };
/** The answer to a job that started and that no run goes on with. */
const CUT_OFF = { status: 'failed' as const, error: 'The run of this job was cut off (the workspace restarted).' };

/** The largest result schema a job may send (the kinds' schemas are a few KiB). */
const MAX_RESULT_SCHEMA = 64 * 1024;

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

export class Workspace implements HookHost {
  private store: Store;
  /** The workspace object's own container: the first chat, and what has no sandbox of its own. */
  private readonly own: Lane;
  /** The sandboxes in other objects: the one of jobs, and those of chats. */
  private readonly others: ReadonlyMap<SandboxLaneName, Lane>;
  /** The cap of sandboxes at once, as the limiter said it last. Null: it did not say. */
  private places: number | null = null;
  /** The runs that this object started (`Run.order`). */
  private runs = 0;
  /** Chats with a message coming in or images being written, by how many (`holdChat`), and chats that are being deleted for good. */
  private readonly held = new Map<string, number>();
  /** How often each chat of `held` was closed: a message that was still coming in then starts nothing in the deleted chat. */
  private readonly closes = new Map<string, number>();
  private readonly purging = new Set<string>();
  /** The campaigns of staged ad changes by change id, read for the lists of other chats (`chatsOnSameCampaign`). */
  private readonly campaignsOf = new Map<string, string[]>();
  private readingCampaigns: Promise<void> | null = null;
  private campaignsAgainAt = 0;
  /** The changes that Zernio did not give, the last failed one at the end: the ones that were not tried go first. */
  private readonly campaignsFailed = new Set<string>();
  /** What the clients for Zernio's ad changes share: the ids they read, one confirm at a time in the workspace, and what came of the confirms. */
  private readonly knownIds: KnownIds = new Map();
  private readonly confirmTurn = confirmTurns();
  /** The changes whose confirm, alone, is on its way: a click on several does not take them. */
  private readonly confirming = new Set<string>();
  private readonly confirmResults = resultMemory();
  private areWaitsRead = false;
  /** Sends the ad changes that an owner confirmed together, on the alarm. */
  private readonly adBatches: AdChangeBatches;
  private sending: Promise<void> | null = null;
  /** The short model calls of this object itself, by the token of each: no sandbox ever has one. */
  private readonly smallTurns = new Map<string, SmallTurnEntry>();
  /**
   * The job ids whose row is written and whose answer is not yet kept, in this object's life (a restart empties it), each
   * with the token of the call that runs it: a call that ends removes only its own entry, never that of a later run of the
   * same id (one whose CLI never started frees its id before it ends).
   */
  private readonly jobsInFlight = new Map<string, symbol>();
  /** Second tries that the limiter is asked for now. */
  private readonly secondAsked = new Set<string>();
  /** The caps have no room for a chat beside the runs that go now: none goes on from a card or from the line until one of them ends. */
  private full = false;
  /** The line moves now (`moveLine`); `again`: something changed meanwhile, so it looks once more. */
  private moving = false;
  private again = false;
  /** The runs that ended: a refusal "because of the others" is old news when one ended since it was asked for. */
  private ends = 0;
  /** When the alarm last forgot that there is no room (`full`, `places`). */
  private lookedAt: number;
  /** The message in the line whose images could not be read: how often, and when last. */
  private imagesFailed = { message: '', times: 0, at: 0 };
  /** Chats whose staged set was published while a turn of theirs ran: pruned when that turn ends. */
  private readonly publishedInTurn = new Set<string>();
  /** The workspace is being deleted (`destroy`): nothing starts any more, and a run that ends saves nothing. */
  private closed = false;
  /** What is being written outside this object: a message's images, staged brain edits, the time of a sandbox (`writes`). */
  private readonly writing = new Set<Promise<unknown>>();
  private now: () => number;
  private randomHex: () => string;
  private randomUUID: () => string;
  private log: (line: string) => void;

  private deps: WorkspaceDeps;

  constructor(deps: WorkspaceDeps) {
    this.deps = deps;
    this.lookedAt = deps.now?.() ?? Date.now();
    this.store = new Store(deps.sql);
    this.now = deps.now ?? Date.now;
    this.randomHex = deps.randomHex ?? (() => hex(crypto.getRandomValues(new Uint8Array(32))));
    this.randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
    this.log = deps.log ?? (() => {});
    this.adBatches = adChangeBatches({
      store: this.store,
      client: (asked) => this.clientFor(asked),
      mayGo: (batch) => this.mayConfirm(batch),
      wake: () => void this.keepWatch(),
      log: (line) => this.log(`workspace ${this.workspaceId}: ${line}`),
      now: this.now,
      newId: this.randomUUID,
      onTaken: (changeId) => this.store.adChangeDecided(changeId),
      isConfirming: (changeId) => this.confirming.has(changeId),
    });
    // Before anything reads a session: the HOME that all chats shared is put aside.
    if (this.store.retireSharedHome(this.now()))
      this.log(`workspace ${this.store.meta('workspace_id') ?? '?'}: the shared HOME is put aside; its chats start new CLI sessions`);
    this.store.checkHomes();
    // A restart cut off any run that was going: nothing in memory runs it any more.
    const stale = this.store.failStaleRuns(this.now());
    if (stale.runs.length > 0) {
      this.logRestart(stale.runs);
      this.closeCutJob(stale.runs);
    }
    this.noteMark(OWN_RESTART, null);
    // Their chats would show a turn that runs for ever, and keep the person's next message waiting. A chat with a card
    // to answer or to go on from still has its turn: the card carries it.
    const carried = new Set([...this.store.waitingCards(), ...this.store.unresumed()].map((card) => card.chatId));
    // An answered card that waits to go on resumes on the alarm, not here: a restart starts no run by itself.
    // Nor does a message that waits in the line.
    const goesOn = this.store.unresumed().length > 0 || this.store.line().length > 0;
    if (goesOn) void deps.setAlarm(this.now()).catch((err) => this.log(`workspace: alarm not set: ${(err as Error).message}`));
    for (const { id: chatId, answered } of stale.chats.filter(({ id }) => !carried.has(id))) {
      // The whole answer is in the chat: only its tidy-up was cut off. The next turn goes on from the saved session, or from the history when that misses this answer.
      if (answered) {
        if (answered === 'to keep') this.notice(chatId, BRAIN_MAYBE_LOST);
        this.closeTurn(chatId, 'success');
        continue;
      }
      const carry = this.store.carry(chatId);
      const next = carry?.answered
        ? 'Send your message again, or write in the chat to go on: she still has your answer on the card.'
        : carry?.sent
          ? CALL_SENT
          : 'Send your message again.';
      this.notice(chatId, `Madison restarted during this turn, so it stopped. ${next}`);
      this.closeTurn(chatId, 'error');
    }
    // Last: a sandbox that a restart left is stopped and counted by its lane.
    this.own = this.lane('', {
      container: deps.container,
      mounts: deps.mounts,
      homes: deps.backups,
      hook: (props) => deps.hook(props),
    });
    this.others = new Map(
      (deps.sandboxes?.lanes ?? []).map((name) => {
        const start = `${name}_sandbox_start`;
        const lastStart = { get: () => this.store.meta(start), set: (id: string) => this.store.setMeta(start, id) };
        return [
          name,
          this.lane(
            `${name}_`,
            deps.sandboxes!.open(name, () => this.workspaceId, lastStart),
          ),
        ];
      }),
    );
    // Its stop goes on by itself; if this object ends before that, the alarm starts it again. (An answered card set a nearer one.)
    if ((this.restarting || this.store.nextHomeDelete() !== null) && !goesOn) void this.keepWatch();
  }

  /**
   * What tells the causes of a restart apart. An isolate that is older than the last sign of life: only this object was reset. A younger one:
   * the platform put the whole isolate away (a deploy has another version at this line; memory, a new runtime and a move to another
   * host look the same here).
   */
  private logRestart(runs: { kind: string; startedAt: number }[]): void {
    const now = this.now();
    const ago = (at: number) => Math.round((now - at) / 1000);
    const seen = Math.max(Number(this.markOf(WATCHED_AT)) || 0, ...runs.map((run) => run.startedAt));
    const list = runs.map((run) => `${run.kind} of ${ago(run.startedAt)} s`).join(', ');
    this.log(
      `workspace ${this.store.meta('workspace_id') ?? '?'}: ${runs.length} run(s) cut off by a restart: ${list}; ` +
        `last sign of life ${ago(seen)} s ago; isolate ${ago(this.deps.isolateSince ?? now)} s old; ` +
        `own restart: ${this.markOf(OWN_RESTART) ?? 'no'}`,
    );
  }

  /** A mark for what follows a restart (`logRestart`, `closeCutJob`): a storage that does not take it stops neither the start, nor the alarm, nor a restart. */
  private noteMark(key: string, value: string | null): void {
    try {
      this.store.setMeta(key, value);
    } catch (err) {
      this.log(`workspace ${this.idInLog}: a mark for the log is not written: ${(err as Error).message}`);
    }
  }

  /**
   * The answer of a job that a restart of the platform cut off: it says which model ran, so the Workflow may run a report once more
   * (`JobRunAnswer.cutModel`). Not after a restart of our own, where a run hung and could hang again: the storage has no mark of one, and,
   * as that mark is not always written, no run was old enough to hang. In every other case `knownJob` gives the answer with no model.
   */
  private closeCutJob(runs: { kind: string; owner: string; startedAt: number }[]): void {
    const cut = runs.find((run) => run.kind === 'job');
    if (!cut || this.markOf(OWN_RESTART) !== null || runs.some((run) => this.now() - run.startedAt >= HANG_SLACK_MS)) return;
    try {
      const { jobId, second, provider, model } = JSON.parse(this.store.meta(LAST_JOB) ?? '{}') as Partial<LastJob>;
      if (jobId !== cut.owner || second !== false || !provider || model === undefined) return;
      const job = this.store.job(jobId);
      if (job && !job.answer) this.store.setJobAnswer(jobId, { ...CUT_OFF, cutModel: { provider, model } });
    } catch (err) {
      this.log(`workspace ${this.idInLog}: the model of a cut job is not known: ${(err as Error).message}`);
    }
  }

  private markOf(key: string): string | null {
    try {
      return this.store.meta(key);
    } catch {
      return 'not known';
    }
  }

  /** Starts this object afresh: something in it hangs. The next constructor says in its log that it was no restart of the platform. */
  private async restart(reason: string): Promise<void> {
    this.noteMark(OWN_RESTART, reason);
    const ms = this.deps.beforeRestartMs ?? BEFORE_RESTART_MS;
    // The alarm starts the fresh object also when nobody asks it anything.
    await withDeadline(ms, 'the alarm', () => this.deps.setAlarm(this.now() + 1000)).catch((err) =>
      this.log(`workspace ${this.idInLog}: alarm not set: ${(err as Error).message}`),
    );
    await withDeadline(ms, 'the sync', () => this.deps.sync()).catch((err) =>
      this.log(`workspace ${this.idInLog}: the storage is not in step: ${(err as Error).message}`),
    );
    await this.deps.restart(reason);
  }

  /** For a log line that is also written when the storage gives no answer. */
  private get idInLog(): string {
    return this.boundTo ?? this.markOf('workspace_id') ?? '?';
  }

  private lane(prefix: string, sandbox: LaneSandbox): Lane {
    return new SandboxLane<Run>({
      prefix,
      sandbox,
      meta: (key) => this.store.meta(key),
      setMeta: (key, value) => this.store.setMeta(key, value),
      used: (seconds, held) => this.countTime(seconds, held),
      now: this.now,
      stopMs: this.deps.stopMs,
      // Later: the first lanes are made before this object is complete.
      stuck: () => void Promise.resolve().then(() => this.keepWatch()),
      waitUntil: (promise) => this.deps.waitUntil(promise),
      log: this.log,
    });
  }

  private get lanes(): Lane[] {
    return [this.own, ...this.others.values()];
  }

  /** Where jobs go. */
  private get jobLane(): Lane {
    return (this.deps.jobsApart !== false && this.others.get('job')) || this.own;
  }

  /** Where chats go, the object's own container first. */
  private get chatLanes(): Lane[] {
    if (this.deps.chatsApart === false) return [this.own];
    return [this.own, ...[...this.others].filter(([name]) => name !== 'job').map(([, lane]) => lane)];
  }

  /** A sandbox where a chat can start now; null when each has a run, or is not stopped yet. */
  private freeChatLane(): Lane | null {
    const free = this.chatLanes.filter((lane) => !lane.run && !lane.restarting);
    // One that still runs could not be stopped before (sandbox-lane.ts): the others first.
    return free.find((lane) => !lane.container.running) ?? free[0] ?? null;
  }

  /** Whether the cap has no place for one more chat, as far as the limiter said it. With no wait, right before a start. */
  private noPlace(): boolean {
    return this.places !== null && !hasPlace(this.places, this.runsBefore('chat'));
  }

  /** A chat or a job runs now: its end moves the line. */
  private get someRun(): boolean {
    return this.lanes.some((lane) => lane.run);
  }

  /** No sandbox is free, and one of those with no run is not stopped yet: a chat waits for that, and for no other chat. */
  private get onlyStopping(): boolean {
    return !this.freeChatLane() && this.chatLanes.some((lane) => !lane.run);
  }

  /** Whether one more chat can start now, as far as this object knows. */
  private get hasRoom(): boolean {
    if (!this.freeChatLane()) return false;
    // With no run there is nothing to wait for: the limiter says what is wrong.
    return !this.someRun || !(this.full || this.noPlace());
  }

  /** The run that holds `token`; null when none does. The token is the run's own, so one run never acts for another. */
  private runOf(token: string): Run | null {
    return this.lanes.find((lane) => lane.run?.token === token)?.run ?? null;
  }

  /** The run of this chat that goes now. */
  private runInChat(chatId: string): Run | null {
    return this.lanes.find((lane) => lane.run?.scope.kind === 'chat' && lane.run.scope.chatId === chatId)?.run ?? null;
  }

  /**
   * How many sandboxes there are now before a new run, or before `run`: those of the runs that began before it (else runs that begin
   * together would refuse each other), and those not stopped yet. `kept`: the places that it must leave free. A chat leaves one for a
   * job, so that many chats never stop the checks.
   */
  private runsBefore(kind: 'chat' | 'job', run: Run | null = null): { running: number; kept: number } {
    const before = this.lanes.filter((lane) => (lane.run ? !run || lane.run.order < run.order : lane.restarting));
    const jobsApart = this.jobLane !== this.own;
    return { running: before.length, kept: kind === 'chat' && jobsApart && !before.includes(this.jobLane) ? 1 : 0 };
  }

  /** True while a sandbox that a restart left behind is not stopped yet: what its run held still counts. */
  get restarting(): boolean {
    return this.lanes.some((lane) => lane.restarting);
  }

  /**
   * Waits until a sandbox for a run of this kind is stopped and its time settled, but not for ever: false when that takes too long. It
   * never waits for one that the run does not need: a job's sandbox that hangs must not hold up a chat, nor one chat's another.
   */
  async settled(kind: 'chat' | 'job'): Promise<boolean> {
    const ms = this.deps.settleMs ?? SETTLE_MS;
    if (kind === 'job') return this.jobLane.settled(ms);
    if (this.freeChatLane()) return true;
    const waits = this.chatLanes.filter((lane) => !lane.run).map((lane) => lane.settled(ms));
    // Each has a run: nothing to wait for here.
    if (waits.length === 0) return true;
    return Promise.any(waits.map(async (done) => ((await done) ? true : Promise.reject(new Error('not stopped'))))).catch(() => false);
  }

  /**
   * The limiter's answer. A refusal while the sandbox of another lane still stops after a restart may be only about what that one
   * holds: then it waits for it, and asks once more.
   */
  private async asked<T extends { ok: boolean; places?: number }>(lane: Lane | null, ask: () => Promise<T>): Promise<T> {
    const once = async () => {
      const said = await ask();
      if (said.places !== undefined) this.places = said.places;
      return said;
    };
    // Before the first answer: one that is stopped while the limiter reads was still counted. Not one whose stop failed: that takes longer
    // than a person waits.
    const others = this.lanes.filter((one) => one !== lane && one.restarting && !one.stuck);
    const answer = await once();
    if (answer.ok || others.length === 0) return answer;
    await Promise.all(others.filter((one) => !one.stuck).map((one) => one.settled(this.deps.settleMs ?? SETTLE_MS)));
    return once();
  }

  /** `asked` for the check before a run, with a deadline: a run that hangs there would end the whole object (`hangs`), and other runs. */
  private async checked(lane: Lane, ask: () => ReturnType<NonNullable<Limiter['beforeRun']>>) {
    const answer = this.asked(lane, ask);
    try {
      return await withDeadline(this.deps.checkMs ?? CHECK_MS, 'the check of the limits', () => answer);
    } catch (err) {
      // One that still comes holds time for a run that is over.
      void this.writes(answer.then((late) => void (late.ok && late.held && this.countTime(0, late.held)))).catch(() => {});
      throw err;
    }
  }

  /** The workspace this object is for: set once, from the app's call, and checked on every call after. */
  bind(workspaceId: string, objectName: string | null): void {
    if (!WORKSPACE_ID.test(workspaceId)) throw new Error('not a workspace id');
    // The app names each object by its workspace: an id for another name (or none) would mix two workspaces' files.
    if (objectName !== workspaceId) throw new Error('this Durable Object belongs to another workspace');
    const bound = this.store.meta('workspace_id');
    if (bound === null) this.store.setMeta('workspace_id', workspaceId);
    else if (bound !== workspaceId) throw new Error('this Durable Object belongs to another workspace');
  }

  /** The workspace this object is bound to; null before the first call. */
  boundWorkspace(): string | null {
    return this.store.meta('workspace_id');
  }

  /** Kept in memory too: what still waits when the storage goes (`destroy`) names the workspace in its log lines. */
  private boundTo: string | null = null;
  private get workspaceId(): string {
    this.boundTo ??= this.store.meta('workspace_id');
    if (!this.boundTo) throw new Error('the workspace is not bound yet');
    return this.boundTo;
  }

  /**
   * The workspace is deleted (index.ts then removes the object's storage). From here nothing starts. The runs that go, in
   * every lane, are stopped with their sandboxes at once: the calls of their CLIs are refused, and no HOME and no brain edit
   * is saved, or they would come back to R2 after the delete. Returns when nothing of them runs or writes any more; throws
   * when a sandbox is not stopped or a run does not end in time, and the delete is then run again. Calling it again is safe.
   */
  async destroy(waitMs = DESTROY_WAIT_MS): Promise<void> {
    this.closed = true;
    // The hook refuses the short model calls too.
    this.smallTurns.clear();
    for (const { run } of this.lanes) {
      if (!run) continue;
      run.interrupted = true;
      run.stoppedFor = DELETED;
      // From now on the hook refuses this run's addresses (`scopeOf`): no call of it reaches Zernio or a model.
      run.cliDone = true;
      try {
        run.process?.kill(SIGKILL);
      } catch {
        // it ended already
      }
      run.stopLater?.();
    }
    // One deadline for all of it: a stop that never answers must not hold the next try.
    await withDeadline(waitMs, 'stopping the runs', async () => {
      await Promise.all(this.lanes.map((lane) => lane.close('the workspace is deleted')));
      await Promise.all(this.lanes.map((lane) => lane.going));
      while (this.writing.size > 0) await Promise.allSettled([...this.writing]);
    }).catch(async (error: unknown) => {
      // What hangs is never let go by itself. The next try finds a fresh object, whose constructor stops the sandbox.
      await this.restart('the delete hangs');
      throw error;
    });
  }

  /** Whether `destroy` began: no call of the app is taken any more (index.ts `bind`). */
  get deleted(): boolean {
    return this.closed;
  }

  /** `destroy` waits for `work`, also when its own caller did not. */
  private writes<T>(work: Promise<T>): Promise<T> {
    const done: Promise<unknown> = work.catch(() => {}).finally(() => this.writing.delete(done));
    this.writing.add(done);
    return work;
  }

  /** The agent CLI and model of new chats (from the app's settings). */
  configure(settings: { provider?: Provider; model?: string | null }): void {
    if (settings.provider !== undefined) {
      if (!PROVIDERS.includes(settings.provider)) throw new Error('not a provider');
      this.store.setMeta('provider', settings.provider);
    }
    if (settings.model !== undefined) {
      if (settings.model !== null && !/^[A-Za-z0-9._:@/-]{1,100}$/.test(settings.model)) throw new Error('not a model name');
      this.store.setMeta('model', settings.model);
    }
  }

  // The agent service's small local store (it does not survive in the sandbox).
  storeGet(key: string): string | null {
    return this.store.kvGet(key);
  }
  storePut(key: string, value: string | null): void {
    if (key.length > 200 || (value !== null && value.length > 100_000)) throw new Error('key or value too large');
    this.store.kvPut(key, value);
  }

  // ---- The chats (RPC from the app Worker, which signed the member in) ----

  /**
   * A socket of the app Worker's chat stream: the chat's events after `after`, then the live ones (`sockets(chatId)`). With more than one
   * part of them (REPLAY_PART), it gets that part and is closed: no live event may come before the rest.
   */
  replay(socket: SocketLike, chatId: string, after: number): void {
    if (!PLAIN_ID.test(chatId)) return;
    let sent = 0;
    for (let last = after; ;) {
      // Few at a time: one event can be a whole tool answer.
      const events = this.store.eventsAfter(chatId, last, 8);
      if (events.length === 0) return;
      for (const event of events) {
        if (sent >= REPLAY_PART) return socket.close(1000, MORE);
        sent += this.sendTo(socket, event);
      }
      last = events[events.length - 1]!.seq;
    }
  }

  /** A part of the chat's events after `after`, for the export of the workspace: about 4 MB at most in one answer. Empty: no more. */
  chatEvents(chatId: string, after: number): ChatEvent[] {
    if (!PLAIN_ID.test(chatId)) return [];
    const part: ChatEvent[] = [];
    let size = 0;
    for (let last = after; part.length < 500 && size < 4_000_000;) {
      // Few at a time: one event can be a whole tool answer.
      const events = this.store.eventsAfter(chatId, last, 8);
      if (events.length === 0) break;
      part.push(...events);
      size += JSON.stringify(events).length;
      last = events[events.length - 1]!.seq;
    }
    return part;
  }

  /**
   * A staff message in a chat: a new turn. The answer is the seq of the stored message, or why it does not run, with the
   * HTTP status the app answers (400 a bad call, 409 a turn or a card in this chat, 429 the limiter, 503 just after a restart). With
   * no sandbox or place for it now, the message is stored and waits in the line (`moveLine`): that is no refusal.
   */
  async sendMessage(message: SentMessage): Promise<ChatAnswer<{ seq: number }>> {
    const release = this.holdChat(message.chatId);
    try {
      return await this.takeMessage(message);
    } catch (err) {
      // It waited while the workspace was deleted, and its storage is gone.
      if (this.closed) return refused(409, DELETED);
      throw err;
    } finally {
      release();
    }
  }

  /** The chat is not deleted for good before `release`: a message is coming in, or its images are still being written. */
  private holdChat(chatId: string): () => void {
    this.held.set(chatId, (this.held.get(chatId) ?? 0) + 1);
    return () => {
      const left = (this.held.get(chatId) ?? 1) - 1;
      if (left > 0) this.held.set(chatId, left);
      else {
        this.held.delete(chatId);
        this.closes.delete(chatId);
      }
    };
  }

  private async takeMessage(message: SentMessage): Promise<ChatAnswer<{ seq: number }>> {
    const { chatId, messageId, text, images = [], files = [], stills = [], userEmail } = message;
    if (!PLAIN_ID.test(chatId) || !PLAIN_ID.test(messageId)) return refused(400, 'Not a chat or message id.');
    if (typeof text !== 'string' || (text.trim() === '' && images.length === 0 && files.length === 0) || text.length > MAX_MESSAGE)
      return refused(400, 'The message is empty or too long.');
    // The stills of videos are kept after the images. The model gets the images only.
    const toKeep = [...images, ...stills];
    const types = toKeep.map((image) => this.deps.chatImages?.typeOf(image) ?? null);
    const bytesOf = (list: Uint8Array[]) => list.reduce((total, image) => total + image.length, 0);
    const imageBytes = bytesOf(images);
    if (toKeep.length > MAX_IMAGES || files.length > MAX_IMAGES || bytesOf(toKeep) > MAX_IMAGE_BYTES || types.includes(null))
      return refused(400, `A message takes at most ${MAX_IMAGES} images (PNG, JPEG, GIF or WebP), 4 MB together.`);
    // A message sent again (its answer was lost; the browser keeps its id) is the one stored: no second turn.
    const known = this.store.messageSeq(chatId, messageId);
    if (known !== null) return { ok: true, seq: known };
    const closes = this.closes.get(chatId);
    if (this.closed) return refused(409, DELETED);
    if (this.purging.has(chatId)) return refused(409, 'This chat is being deleted.');
    if (this.hasTurn(chatId)) return refused(409, BUSY_HERE);
    if (this.store.waitingCards(chatId).length > 0) return refused(409, 'Answer the open card in this chat first.');
    if (images.length > 0 && this.store.imageBytes(chatId) + imageBytes > MAX_CHAT_IMAGE_BYTES)
      return refused(400, 'This chat has no room for more images. Start a new chat to send this one.');
    const chosen = await this.choice();
    // Read once: the key is looked up for the provider that the chat then starts on.
    const provider = this.store.chatModel(chatId)?.provider ?? chosen;
    // A chat keeps the provider it started with. With no key, the message is answered here. It takes a turn all the same: it is stored too.
    const keyMissing = !(await this.hasKey(this.store.chat(chatId)?.provider ?? provider));
    // What a run cut off by a restart held goes back first: else the day can look used up.
    // Not a 409: the page sends a queued message again after one only when the chat says something new, and nothing does here.
    // While other chats run the message waits in the line for it.
    if (!(await this.settled('chat')) && !this.someRun) return refused(503, RESTARTING);
    if (this.closed) return refused(409, DELETED);
    // Looked at again before anything is counted: it may have waited, and this message or another turn come in meanwhile.
    const meanwhile = this.store.messageSeq(chatId, messageId);
    if (meanwhile !== null) return { ok: true, seq: meanwhile };
    if (this.hasTurn(chatId)) return refused(409, BUSY_HERE);
    if (this.dayIsFull()) return refused(429, messageRefusal(pausedText(dayEnd(this.now()))));
    // A message that waits is counted when it leaves the line. A cap that is reached is said now all the same.
    const { limiter } = this.deps;
    let counted = false;
    const turn = await this.asked<Awaited<ReturnType<Limiter['allow']>>>(null, async () => {
      if (keyMissing) return limiter.allow(this.workspaceId, 'turn');
      if (!this.mustWait) {
        const answer = await limiter.allow(this.workspaceId, 'turn', this.runsBefore('chat'));
        counted = answer.ok;
        return answer;
      }
      return limiter.roomForTurn ? limiter.roomForTurn(this.workspaceId, this.runsBefore('chat')) : { ok: true };
    });
    if (this.closed) return refused(409, DELETED);
    if (!turn.ok && !turn.busy) {
      // The same message, sent twice, may have taken the last turn: then it is stored.
      const taken = this.store.messageSeq(chatId, messageId);
      return taken !== null ? { ok: true, seq: taken } : refused(429, messageRefusal(turn.message));
    }
    // The caps have room again beside the runs that go: staff raised one.
    if (turn.ok && !keyMissing) this.full = false;
    // A message that no model reads (no key) has nothing kept.
    const kept = toKeep.length > 0 && !keyMissing;
    if (kept) {
      const { chatImages } = this.deps;
      try {
        if (!chatImages) throw new Error('no place for images');
        // Counted before the save: one that is late or fails may still have written.
        this.countToday('stored_day', bytesOf(toKeep));
        // A save that is late may still write: the chat is held until it ends.
        await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'image save', () => {
          const release = this.holdChat(chatId);
          return this.writes(chatImages.save(this.workspaceId, chatId, messageId, toKeep).finally(release));
        });
      } catch (error) {
        // The same message, sent twice, may have run with its images: they stay.
        const taken = this.store.messageSeq(chatId, messageId);
        if (taken !== null) return { ok: true, seq: taken };
        // What was written stays: the message sent again writes the same objects, and they go with the chat.
        const { text: said } = reportError({
          where: `workspace ${this.workspaceId}: chat ${chatId}: images not saved`,
          error,
          text: 'Madison could not save your image. Send the message again.',
          log: this.log,
        });
        return refused(503, said);
      }
    }
    if (this.closed) return refused(409, DELETED);
    // The choice, the key and the limiter are async: another turn (or this message, sent again) may have started meanwhile.
    const sent = this.store.messageSeq(chatId, messageId);
    if (sent !== null) return { ok: true, seq: sent };
    if (this.closes.get(chatId) !== closes) return refused(409, 'This chat was deleted.');
    if (this.hasTurn(chatId)) return refused(409, BUSY_HERE);
    const waits = !keyMissing && (!counted || this.mustWait);
    if (waits && this.store.line().length >= MAX_LINE) return refused(429, LINE_FULL);
    this.store.addChat(chatId, provider, this.now());
    // Only with a message that is taken: one that was refused leaves the chat as it is.
    const own = message.onWorkspaceModel === true ? this.store.chatModel(chatId) : null;
    if (own) {
      this.store.dropChatModel(chatId);
      this.emit(chatId, 'model.changed', { provider: own.provider, model: null });
    }
    const stored = this.emit(chatId, 'user.message', {
      messageId,
      text,
      images: images.map((image, i) => ({ mediaType: types[i], bytes: image.length, ...(kept ? { stored: true } : {}) })),
      ...(files.length > 0 ? { files: kept ? files : files.map((file) => ({ ...file, image: null })) } : {}),
      ...(typeof message.note === 'string' && message.note ? { note: message.note.slice(0, MAX_NOTE) } : {}),
      userEmail: String(userEmail ?? '').slice(0, 320),
    });
    if (keyMissing) {
      // As the hook's refusal says it (outbound.ts), in the chat: the turn ends here.
      this.refuseMessage(chatId, stored.seq, noKeyText(this.store.chat(chatId)?.provider ?? provider), 'no-key');
    } else if (waits) {
      this.store.joinLine(chatId, { seq: stored.seq, counted });
      this.showPlaces();
      // A place may have come free while this message came in. The alarm is for when nothing else moves the line.
      this.moveLine();
      await this.keepWatch();
    } else {
      this.startFromMessage(
        chatId,
        { text, seq: stored.seq },
        images.map((image, i) => ({ mediaType: types[i]!, base64: base64Of(image) })),
      );
    }
    return { ok: true, seq: stored.seq };
  }

  /** The chat's turn starts with this message. Answers on its cards that it did not go on from yet go with it, and not into a run after it. */
  private startFromMessage(chatId: string, message: { text: string; seq: number }, images: CliImage[]): void {
    this.startChatRun(chatId, message, images, this.takeAnswers(chatId));
  }

  // ---- The line: messages that wait for a sandbox ----

  /** A turn of this chat goes, or its message waits for one: the next message comes after it. */
  private hasTurn(chatId: string): boolean {
    return this.runsIn(chatId) || this.store.inLine(chatId);
  }

  /** Whether a new message waits: chats whose cards are answered and those in the line go before it. */
  private get mustWait(): boolean {
    return !this.hasRoom || this.nextToResume() !== null || this.store.line().length > 0;
  }

  /** Tells each chat in the line its place, when that changed. */
  private showPlaces(): void {
    this.store.line().forEach(({ chatId, shown }, i) => {
      if (shown === i + 1) return;
      this.store.shownInLine(chatId, i + 1);
      this.emit(chatId, 'session.status', { status: 'queued', position: i + 1 });
    });
  }

  /** What waits goes on, while there is room: first the chats whose cards are answered, then the line. */
  private goOn(): void {
    this.resumeNext();
    this.moveLine();
  }

  /**
   * Starts the chats at the head of the line while there is room. One at a time, also when more places come free together: the limiter
   * counts each turn before the next one is asked for.
   */
  private moveLine(): void {
    this.again = true;
    if (this.moving) return;
    this.moving = true;
    const move = async () => {
      try {
        while (this.again) {
          this.again = false;
          while (await this.moveFirst());
        }
      } catch (err) {
        // The message stays in the line, and the alarm tries again.
        if (!this.closed) this.log(`workspace ${this.workspaceId}: the line does not move: ${(err as Error).message}`);
      } finally {
        this.moving = false;
      }
    };
    this.deps.waitUntil(move());
  }

  /** Starts or refuses the first message of the line; false when it stays, or when there is none. */
  private async moveFirst(): Promise<boolean> {
    if (this.closed) return false;
    this.resumeNext();
    const first = this.store.line()[0];
    if (!first || !this.hasRoom || this.nextToResume() !== null) return false;
    const { chatId, seq } = first;
    const inTime = <T>(what: string, ask: () => Promise<T>) => withDeadline(this.deps.checkMs ?? CHECK_MS, what, ask);
    if (!this.store.isLastMessage(chatId, seq)) {
      this.log(`workspace ${this.workspaceId}: chat ${chatId} went on without its waiting message`);
      this.store.leaveLine(chatId);
      this.showPlaces();
      return true;
    }
    // After each wait: the person may have cancelled it, and may have sent another one.
    const gone = () => this.closed || !this.store.line().some((one) => one.chatId === chatId && one.seq === seq);
    const message = this.store.eventsAfter(chatId, seq - 1, 1)[0]?.payload;
    if (this.dayIsFull()) return this.refuseWaiting(chatId, seq, messageRefusal(pausedText(dayEnd(this.now()))));
    // The model and the key can have changed since the message came.
    const provider = await inTime('the model choice', () => this.choice());
    if (gone()) return !this.closed;
    const keyOf = this.store.chat(chatId)?.provider ?? provider;
    const hasKey = await inTime('the check of the key', () => this.hasKey(keyOf));
    if (gone()) return !this.closed;
    if (!hasKey) return this.refuseWaiting(chatId, seq, noKeyText(keyOf), 'no-key');
    const images = await this.imagesOf(chatId, seq, message);
    if (gone()) return !this.closed;
    if (!images) return this.refuseWaiting(chatId, seq, IMAGE_LOST);
    const { rightsOf } = this.deps;
    if (rightsOf) {
      const rights = await inTime('the check of the sender', () => rightsOf(this.workspaceId, { email: String(message?.userEmail ?? '') }));
      if (gone()) return !this.closed;
      if (!rights?.chat) return this.refuseWaiting(chatId, seq, rights === null ? NOT_MEMBER : ONLY_VIEWS_NOW);
    }
    if (!first.counted) {
      if (!this.hasRoom) return false;
      const { ends } = this;
      const answer = await inTime('the check of the limits', () =>
        this.asked(null, async () => {
          const said = await this.deps.limiter.allow(this.workspaceId, 'turn', this.runsBefore('chat'));
          // Also when this answer is late: the turn is counted, and not again at the next try.
          if (said.ok) this.store.countedInLine(chatId, seq);
          return said;
        }),
      );
      if (gone()) return !this.closed;
      if (!answer.ok) {
        // Not known is no refusal: the message waits on.
        if (answer.unchecked) throw new Error('the limits could not be read');
        if (!answer.busy) return this.refuseWaiting(chatId, seq, messageRefusal(answer.message));
        if (this.ends !== ends) return true;
        this.full = true;
        return false;
      }
    }
    // A chat that goes on from a card may have taken the place meanwhile.
    if (!this.hasRoom) return false;
    this.store.leaveLine(chatId);
    // The others read their new places when its run has passed its checks (`executeRun`): until then it can come back.
    this.startFromMessage(chatId, { text: String(message?.text ?? ''), seq }, images);
    return true;
  }

  /** A waiting message does not run after all: the chat says why, as for a turn that a cap refuses. */
  private refuseWaiting(chatId: string, seq: number, why: string, kind?: ModelErrorKind): true {
    this.store.leaveLine(chatId, true);
    this.refuseMessage(chatId, seq, why, kind);
    this.showPlaces();
    return true;
  }

  /** The images of a stored message, from the storage; null when one is not there, or cannot be read again and again. */
  private async imagesOf(chatId: string, seq: number, message: Record<string, unknown> | undefined): Promise<CliImage[] | null> {
    const count = Array.isArray(message?.images) ? message.images.length : 0;
    try {
      const found = await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'image read', () =>
        Promise.all(
          Array.from({ length: count }, (_, i) => this.deps.chatImages?.read(this.workspaceId, chatId, String(message!.messageId), i)),
        ),
      );
      return found.every((image) => !!image)
        ? found.map((image) => ({ mediaType: image!.mediaType, base64: base64Of(image!.data) }))
        : null;
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: chat ${chatId}: an image of a waiting message was not read: ${(err as Error).message}`);
      const failed = `${chatId} ${seq}`;
      if (this.imagesFailed.message !== failed) this.imagesFailed = { message: failed, times: 0, at: 0 };
      const { times, at } = this.imagesFailed;
      // The line can move many times in a moment: that is one try.
      if (times === 0 || this.now() - at >= WATCH_MS) this.imagesFailed = { message: failed, times: times + 1, at: this.now() };
      // The message waits on, and the alarm tries again; but not for ever: the others wait behind it.
      if (this.imagesFailed.times < IMAGE_TRIES) throw err;
      return null;
    }
  }

  /** An image of a message, for a browser that no longer has the file. The app checked that the chat is the workspace's. */
  async chatImage(image: {
    chatId: string;
    messageId: string;
    index: number;
  }): Promise<ChatAnswer<{ mediaType: string; data: Uint8Array }>> {
    const { chatId, messageId, index } = image;
    if (!PLAIN_ID.test(chatId) || !PLAIN_ID.test(messageId) || !Number.isInteger(index) || index < 0 || index >= MAX_IMAGES)
      return refused(400, 'Not an image of a chat.');
    const found = await this.deps.chatImages?.read(this.workspaceId, chatId, messageId, index);
    return found ? { ok: true, ...found } : refused(404, 'Image not found');
  }

  /**
   * Why this person may not write in the chats of the workspace, or null when they may. Asked before a message and before an answer on a
   * card, also when the app checked it: the level is the one of now.
   */
  async notAllowedToChat(who: Person): Promise<Extract<ChatAnswer, { ok: false }> | null> {
    const { rightsOf } = this.deps;
    if (!rightsOf) return null;
    try {
      const rights = await withDeadline(this.deps.checkMs ?? ROLE_MS, 'the check of the person', () => rightsOf(this.workspaceId, who));
      if (rights?.chat) return null;
      return refused(403, rights === null ? NOT_IN_WORKSPACE : ONLY_VIEWS);
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the level of a person was not read (${(err as Error).name})`);
      return refused(503, 'Madison could not check your access. Try again in a minute.');
    }
  }

  /** Staff's answer on a card of `chatId`. */
  answerCard(answer: { chatId: string; cardId: string; allow: boolean; message?: string; userId: string; userEmail: string }): ChatAnswer {
    const found = this.openCard(answer);
    if (!found.ok) return found;
    const { card } = found;
    if (isQuestion(card)) return refused(400, 'This card asks a question: it needs an answer, not an Allow or a Deny.');
    if (isPlan(card)) return refused(400, 'This card shows a plan: approve it, or say what to change.');
    const note = (typeof answer.message === 'string' ? answer.message : '').trim().slice(0, 1000) || null;
    if (!this.store.closeCard(card.id, answer.allow ? 'allowed' : 'denied', answer.userId, note))
      return refused(409, 'This card is already closed.');
    if (answer.allow) this.store.addApproval(card.chatId, card.callKey, this.now());
    this.emit(card.chatId, 'request.resolved', {
      requestId: card.id,
      resolution: { kind: 'permission', decision: answer.allow ? 'allow' : 'deny', ...(note ? { message: note } : {}) },
      resolvedBy: String(answer.userEmail ?? '').slice(0, 320) || null,
    });
    this.goOnFrom(card.chatId);
    return { ok: true };
  }

  /** The person's answers on a question card of `chatId`: the turn goes on with them. */
  answerQuestion(answer: {
    chatId: string;
    cardId: string;
    answers: Record<string, string>;
    userId: string;
    userEmail: string;
  }): ChatAnswer {
    const found = this.openCard(answer);
    if (!found.ok) return found;
    const { card } = found;
    if (!isQuestion(card)) return refused(400, 'This card is not a question.');
    // Only answers to what the card asks, each by the text of its question.
    const given = isRecord(answer.answers) ? answer.answers : {};
    const answers: Record<string, string> = {};
    for (const { question } of questionsOf(card)) {
      const text = Object.hasOwn(given, question) ? given[question] : undefined;
      if (typeof text === 'string' && text.trim()) answers[question] = text.trim().slice(0, 4000);
    }
    if (Object.keys(answers).length === 0) return refused(400, 'Answer the question first.');
    const text = answersText(questionsOf(card), answers);
    if (!this.store.closeCard(card.id, 'allowed', answer.userId, text)) return refused(409, 'This card is already closed.');
    this.closeAsked(card, { answers }, String(answer.userEmail ?? '').slice(0, 320) || null, text);
    this.goOnFrom(card.chatId);
    return { ok: true };
  }

  /** Staff's answer on the plan of `chatId`: approved, the chat leaves plan mode and carries it out; else it plans again. */
  answerPlan(answer: {
    chatId: string;
    cardId: string;
    approve: boolean;
    feedback?: string;
    userId: string;
    userEmail: string;
  }): ChatAnswer {
    const found = this.openCard(answer);
    if (!found.ok) return found;
    const { card } = found;
    if (!isPlan(card)) return refused(400, 'This card is not a plan.');
    const approve = answer.approve === true;
    const feedback = (!approve && typeof answer.feedback === 'string' ? answer.feedback : '').trim().slice(0, 4000);
    if (!this.store.closeCard(card.id, approve ? 'allowed' : 'denied', answer.userId, feedback || null))
      return refused(409, 'This card is already closed.');
    const resolution = { decision: approve ? 'approve' : 'reject', ...(feedback ? { feedback } : {}) };
    const by = String(answer.userEmail ?? '').slice(0, 320) || null;
    this.closeAsked(card, resolution, by, answerOf({ ...card, status: approve ? 'allowed' : 'denied', answer: feedback || null }));
    // Not approved: it plans again, also when plan mode was turned off meanwhile.
    this.changeMode(card.chatId, !approve);
    this.goOnFrom(card.chatId);
    return { ok: true };
  }

  /**
   * Takes a chat back to just before one of its messages, which a person edits and sends again. Only a chat at rest: the CLI's session
   * holds the removed part, so the next message starts a new one, with what was said before the cut (replay.ts). `ifNothingDone`: only for
   * the last message, and only when Madison did nothing for it. The page sends that message once more, and a call would be done twice.
   */
  async rewindChat({
    chatId,
    messageId,
    ifNothingDone = false,
  }: {
    chatId: string;
    messageId: string;
    ifNothingDone?: boolean;
  }): Promise<ChatAnswer<{ seq: number }>> {
    if (!PLAIN_ID.test(chatId) || !PLAIN_ID.test(messageId)) return refused(400, 'Not a chat or message id.');
    const blocked = this.cannotRewind(chatId);
    if (blocked) return blocked;
    const asked = this.lastAsked(chatId);
    // Else the old message would be gone, and the edited one refused.
    const full = await this.noRoomForTurn();
    if (this.closed) return refused(409, DELETED);
    if (full) return full;
    // The check waited: a turn or a card may have come meanwhile, or a whole turn that is over.
    const now = this.cannotRewind(chatId);
    if (now) return now;
    if (this.dayIsFull()) return refused(429, messageRefusal(pausedText(dayEnd(this.now()))));
    if (this.onlyStopping && !this.someRun) return refused(503, RESTARTING);
    if (this.store.line().length >= MAX_LINE) return refused(429, LINE_FULL);
    if (this.lastAsked(chatId) !== asked) return refused(409, 'This chat has a new message. Read it, then edit again.');
    const message = currentEvents(forHistory(this.store.talk(chatId))).find(
      (e) => e.type === 'user.message' && e.payload.messageId === messageId,
    );
    if (!message) return refused(404, 'This message is not in the chat any more.');
    const notAgain = ifNothingDone ? this.whyNotAgain(chatId, messageId) : null;
    if (notAgain) return refused(409, notAgain);
    this.store.startOver(chatId);
    return { ok: true, seq: this.emit(chatId, 'session.rewound', { messageId, seq: message.seq }).seq };
  }

  /** The id of the chat's last message from a person. */
  private lastAsked(chatId: string): unknown {
    return this.store.lastEvents(chatId, ['user.message'], 1)[0]?.payload.messageId;
  }

  /**
   * Why this message must not go out once more: it is not the last one, or a turn for it did not end before any call began. When that is not
   * sure, it did not. What an edit cut away does not count.
   */
  private whyNotAgain(chatId: string, messageId: string): string | null {
    const events = currentEvents(this.store.lastEvents(chatId, ['user.message', 'turn.completed', 'session.rewound'], 1000));
    const at = events.findLastIndex((event) => event.type === 'user.message');
    if (events[at]?.payload.messageId !== messageId) return NOT_THE_LAST;
    const ends = events.slice(at + 1);
    return ends.length > 0 && ends.every((end) => end.payload.didNothing === true) ? null : WORKED_ALREADY;
  }

  private cannotRewind(chatId: string): ChatAnswer<never> | null {
    if (this.closed) return refused(409, DELETED);
    if (this.hasTurn(chatId) || this.held.has(chatId))
      return refused(409, 'Madison is still working in this chat. Stop her first, or wait.');
    // Also a card that is answered and that the chat did not go on from yet: its answer is for the part that would go.
    if (this.store.waitingCards(chatId).length > 0 || this.store.unresumed().some((card) => card.chatId === chatId))
      return refused(409, 'Answer the open card in this chat first.');
    return null;
  }

  /** Why a turn could not start now, as `takeMessage` would say it; null when it could. Nothing is counted or held. */
  private async noRoomForTurn(): Promise<ChatAnswer<never> | null> {
    if (this.dayIsFull()) return refused(429, messageRefusal(pausedText(dayEnd(this.now()))));
    const { limiter } = this.deps;
    try {
      return await withDeadline(this.deps.checkMs ?? EDIT_CHECK_MS, 'the check before an edit', async () => {
        if (!(await this.settled('chat')) && !this.someRun) return refused(503, RESTARTING);
        if (!limiter.roomForTurn) return null;
        const room = await this.asked(null, () => limiter.roomForTurn!(this.workspaceId, this.runsBefore('chat')));
        // Only other chats are in the way: the edited message waits in the line.
        return room.ok || room.busy ? null : refused(429, messageRefusal(room.message));
      });
    } catch (err) {
      if (this.closed) return refused(409, DELETED);
      this.log(`workspace ${this.workspaceId}: an edit was refused, its check failed: ${(err as Error).message}`);
      return refused(503, 'Madison could not check this workspace. Try again in a moment.');
    }
  }

  /**
   * A title for a new chat from its first message, on the provider of that chat: its words go to no other company. The chat has its first
   * line until then, and keeps it when this fails. An older app gives no `chatId`: then the workspace's provider writes it.
   */
  async writeTitle({ chatId, text }: { chatId?: string; text: string }): Promise<ChatAnswer<{ title: string }>> {
    if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_TITLE_TEXT) return refused(400, 'No text to name a chat from.');
    if (chatId !== undefined && !PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    const own = chatId === undefined ? null : (this.store.chat(chatId)?.provider ?? this.store.chatModel(chatId)?.provider ?? null);
    const turn = await this.smallTurn({ instructions: TITLE_PROMPT, text: titlePrompt(text), small: true }, TITLE_MS, own);
    if (!turn.ok) return refused(503, turn.message ?? 'The title was not written.');
    const title = cleanTitle(turn.text);
    return title ? { ok: true, title } : refused(503, 'The model answered no title.');
  }

  /** One rule from a person's words, as a draft: nothing is saved (packages/core/madison/user-rules/rule-from-words.ts reads its data). */
  async draftRule({ text, customerId, context }: RuleWords): Promise<ChatAnswer<{ draft: RuleDraftAnswer }>> {
    if (
      typeof text !== 'string' ||
      text.trim() === '' ||
      text.length > RULE_WORDS_MAX ||
      JSON.stringify(context ?? null).length > MAX_RULE_CONTEXT
    )
      return refused(400, 'The words are empty or too long.');
    const instructions = `${RULE_DRAFT_PROMPT}\n\n${jsonInstructions(inputSchemaOf(ruleDraftSchema.shape))}`;
    const turn = await this.smallTurn({ instructions, text: ruleDraftMessage({ text, customerId, context }), small: false }, RULE_DRAFT_MS);
    if (!turn.ok)
      return turn.message !== null
        ? refused(409, `${turn.message} You can also fill in the form.`)
        : refused(503, turn.late ? RULE_DRAFT_LATE : RULE_DRAFT_FAILED);
    const output = jsonAnswer(turn.text);
    if (output === null) return refused(503, RULE_DRAFT_FAILED);
    return { ok: true, draft: ruleDraftAnswer(output, customerId, (line) => this.log(`workspace ${this.workspaceId}: ${line}`)) };
  }

  /**
   * One model call of this object, by the hook: the workspace's key and its tokens per day. `on`: a provider other than the workspace's.
   * `message`: Madison's own reason, for the person.
   */
  private async smallTurn(
    turn: SmallTurn,
    ms: number,
    on: Provider | null = null,
  ): Promise<{ ok: true; text: string } | { ok: false; message: string | null; late: boolean }> {
    if (this.smallTurns.size >= MAX_SMALL_TURNS)
      return { ok: false, message: 'Madison is writing other texts now. Try again in a minute.', late: false };
    const token = this.randomHex();
    const entry: SmallTurnEntry = {
      scope: { kind: 'chat', chatId: 'small-turn', turnId: this.randomUUID() },
      refused: false,
      refusal: null,
    };
    this.smallTurns.set(token, entry);
    try {
      const provider = on ?? (await this.choice());
      const call = smallTurnCall(provider, this.store.meta('model'), turn);
      return await withDeadline(ms, 'short model call', async (signal) => {
        const request = new Request(`http://${AI_HOST}/t/${token}/${call.provider}${call.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(call.provider === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {}) },
          body: JSON.stringify(call.body),
          signal,
        });
        const response = await this.deps.hook({ workspaceId: this.workspaceId, route: 'ai' }).fetch(request);
        if (!response.ok) {
          // The start of the answer only picks the text: it is not shown, and not in the log.
          const text = new TextDecoder().decode(await readUpTo(response.body, 4_000).catch(() => undefined));
          this.log(`workspace ${this.workspaceId}: short model call: answer ${response.status}`);
          const kind = entry.refused ? 'other' : modelErrorKind({ status: response.status, text });
          const why = kind === 'other' || kind === 'too-long' ? null : modelErrorText({ provider, kind, run: 'draft' });
          return { ok: false as const, message: entry.refusal ?? why, late: false };
        }
        return { ok: true as const, text: smallTurnText(provider, await response.json()) };
      });
    } catch (error) {
      reportError({ where: `workspace ${this.workspaceId}: short model call`, error, text: '', log: this.log });
      return { ok: false, message: null, late: (error as Error).name === 'DeadlineError' };
    } finally {
      this.smallTurns.delete(token);
    }
  }

  /** Plan mode of a chat, on or off; also before its first message. It holds from the next call of a turn that runs now. */
  setChatMode({ chatId, permissionMode }: { chatId: string; permissionMode: 'default' | 'plan' }): ChatAnswer {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    if (permissionMode !== 'default' && permissionMode !== 'plan') return refused(400, 'Not a mode of a chat.');
    this.changeMode(chatId, permissionMode === 'plan');
    return { ok: true };
  }

  /**
   * The provider and the model of a chat from its next message on; also before its first one. A turn that runs, or waits on a card, ends on the
   * model that it has. A chat that had a message keeps its provider: its history goes to no other company. The app checked the model against
   * the workspace's list; here it is only a name that is safe in an argument and in a path.
   */
  setChatModel({ chatId, provider, model }: { chatId: string; provider: Provider; model: string | null }): ChatAnswer {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    if (!PROVIDERS.includes(provider) || (model !== null && (typeof model !== 'string' || !isModelId(model))))
      return refused(400, 'Not a model.');
    if (this.closed) return refused(409, DELETED);
    if (this.purging.has(chatId)) return refused(409, 'This chat is being deleted.');
    const known = this.store.chat(chatId);
    if (known && known.provider !== provider) return refused(409, 'This chat stays with its provider. Start a new chat for another one.');
    const now = this.store.chatModel(chatId);
    if (now?.provider === provider && now.model === model) return { ok: true };
    this.store.setChatModel(chatId, provider, model);
    this.emit(chatId, 'model.changed', { provider, model });
    return { ok: true };
  }

  private changeMode(chatId: string, plan: boolean): void {
    if (this.store.planMode(chatId) === plan) return;
    this.store.setPlanMode(chatId, plan);
    const run = this.runInChat(chatId);
    // A turn that runs now: the brain edits it made until here are staged, and none after. The other way round its folder stays read-only.
    if (run && !run.cliDone && !run.parkedBy) {
      // With an earlier one that still goes: a turn waits for both.
      if (plan) run.staging = Promise.all([run.staging, this.stageBrain(run, chatId)]).then(() => undefined);
      else if (this.deps.brainEdits && (run.plan || (run.cliStarted && !run.brainCopied))) this.notice(chatId, READS_ONLY);
    }
    this.emit(chatId, 'mode.changed', { permissionMode: plan ? 'plan' : 'default' });
  }

  /** A card of `chatId` that still waits, or why there is none. */
  private openCard({ chatId, cardId }: { chatId: string; cardId: string }): ChatAnswer<{ card: Card }> {
    // Before a new answer: an Allow of this chat that is old by now does not become new with it (`takeAnswers`).
    this.store.pruneApprovals(this.now() - APPROVAL_MS);
    const card = this.store.card(cardId);
    // A card of another chat is no card of this one: the app checked that the chat is the workspace's, not the card.
    if (!card || card.chatId !== chatId) return refused(404, 'No such card.');
    if (card.status !== 'waiting') return refused(409, 'This card is already closed.');
    if (card.expiresAt <= this.now()) {
      this.expireCards();
      return refused(409, 'This card has expired.');
    }
    return { ok: true, card };
  }

  /** The end of a question or plan card in the chat, as madison-agentd's: how it closed, and what the tool call answered. */
  private closeAsked(card: Card, resolution: Record<string, unknown>, by: string | null, answer: string | null): void {
    this.emit(card.chatId, 'request.resolved', {
      requestId: card.id,
      kind: isPlan(card) ? 'plan' : 'question',
      resolution,
      resolvedBy: by,
    });
    this.emit(card.chatId, 'tool.result', { toolUseId: card.id, content: answer ?? 'Nobody answered.', isError: answer === null });
  }

  /**
   * Stops the turn of `chatId`: the run that goes, or the wait on a card, which closes unanswered. It ends as interrupted.
   * Nothing else runs then, and an Allow that no call used yet is no longer valid. A message that waits in the line is cancelled.
   */
  interruptChat(chatId: string): void {
    if (!PLAIN_ID.test(chatId)) return;
    this.store.dropApprovals(chatId);
    this.store.stopCarry(chatId, STOPPED);
    if (this.stopRun(chatId)) return;
    this.endWait(chatId, 'interrupted', 'The turn was stopped before an answer.');
  }

  /** The end of what a chat with no run waits for: a sandbox, or an answer on its cards. */
  private endWait(chatId: string, reason: 'interrupted' | 'closed', message: string): void {
    const waited = this.store.leaveLine(chatId, true);
    if (!this.closeCards(chatId, reason, message) && waited) this.closeTurn(chatId, 'interrupted');
    if (!waited) return;
    this.showPlaces();
    this.moveLine();
  }

  /**
   * A chat moved to Deleted: its turn stops, its open cards close unanswered, and an answered card does not resume it. A
   * restored chat goes on at its next message.
   */
  closeChat(chatId: string): void {
    if (!PLAIN_ID.test(chatId)) return;
    if (this.held.has(chatId)) this.closes.set(chatId, (this.closes.get(chatId) ?? 0) + 1);
    this.store.dropApprovals(chatId);
    this.store.stopCarry(chatId, STOPPED);
    this.stopRun(chatId);
    this.endWait(chatId, 'closed', 'The chat was deleted.');
  }

  /** Stops the run of `chatId` whose CLI works now; false when there is none (also when a card parked it). */
  private stopRun(chatId: string): boolean {
    const run = this.runInChat(chatId);
    if (!run || run.cliDone || run.parkedBy) return false;
    run.interrupted = true;
    run.stoppedFor = 'Stopped by staff.';
    run.process?.kill(SIGTERM);
    run.stopLater?.();
    return true;
  }

  /** Closes the cards of `chatId` that wait, and drops an answer that the chat did not go on from yet. True: its turn is over by that. */
  private closeCards(chatId: string, reason: 'interrupted' | 'closed', message: string): boolean {
    let closed = false;
    for (const card of this.store.waitingCards(chatId)) {
      if (!this.store.closeCard(card.id, 'expired', null, null)) continue;
      closed = true;
      if (isQuestion(card) || isPlan(card)) this.closeAsked(card, { cancelled: true, reason }, null, null);
      else
        this.emit(chatId, 'request.resolved', {
          requestId: card.id,
          resolution: { kind: 'permission', decision: 'deny', message },
          resolvedBy: null,
        });
    }
    const cards = this.store.unresumed().filter((card) => card.chatId === chatId);
    const answered = cards.length > 0;
    this.store.markResumed(chatId);
    if (closed) this.store.setCarry(chatId, NOT_ANSWERED);
    else if (answered) this.store.setCarry(chatId, `${STOPPED}\n${cards.map(answerOf).join('\n')}`);
    // A run of the chat that still ends (a parked one saving HOME) closes the turn itself (endTurn).
    const over = (closed || answered) && !this.runsIn(chatId);
    if (over) this.closeTurn(chatId, 'interrupted');
    return over;
  }

  /**
   * The runtime of a chat (null before its first turn, when nobody chose one for it) and that of new chats. `chosen`: the model that was chosen
   * for this chat.
   */
  async chatRuntime(chatId: string): Promise<{
    runtime: Provider | null;
    newChats: Provider;
    chosen: { provider: Provider; model: string | null } | null;
  }> {
    const newChats = await this.choice();
    const plain = PLAIN_ID.test(chatId);
    const chosen = plain ? this.store.chatModel(chatId) : null;
    return { runtime: (plain ? this.store.chat(chatId)?.provider : null) ?? chosen?.provider ?? null, newChats, chosen };
  }

  /**
   * Forgets a chat for good (the app's purge of a deleted chat). Refused while its turn runs or a message of it comes in. Its images go
   * first, and its saved copies are looked up: when that fails, the chat stays, and the app purges it again.
   */
  async purgeChat(chatId: string): Promise<ChatAnswer> {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    if (this.hasTurn(chatId) || this.held.has(chatId))
      return refused(409, 'This chat is still running. Try again when its turn has stopped.');
    const { chatImages } = this.deps;
    this.purging.add(chatId);
    try {
      if (chatImages) await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'image delete', () => chatImages.drop(this.workspaceId, chatId));
      // Also a copy that no record names (a restart in the middle of a save): the storage has the chat's id on each.
      const copies = await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'the list of saved copies', () => this.deps.backups.list());
      const its = copies.filter(({ name }) => name === chatId);
      // The workspace's delete takes all of it, and the tables may be gone.
      if (this.closed) return refused(409, DELETED);
      // A card of it was answered meanwhile.
      if (this.runsIn(chatId)) return refused(409, 'This chat is still running. Try again when its turn has stopped.');
      this.store.purgeChat(
        chatId,
        this.now(),
        its.map(({ id, size }) => ({ id, size, ...UNRECORDED })),
      );
    } catch (error) {
      if (this.closed) return refused(409, DELETED);
      const { text } = reportError({
        where: `workspace ${this.workspaceId}: chat ${chatId}: images or copies not removed`,
        error,
        text: 'Madison could not delete this chat. Try again.',
        log: this.log,
      });
      return refused(503, text);
    } finally {
      this.purging.delete(chatId);
    }
    this.dropStagedBrain(chatId);
    this.deps.waitUntil(this.writes(this.deleteHomes()));
    return { ok: true };
  }

  /**
   * The saved copies of the chats, for the scheduler's daily log line. `unrecorded`: copies older than a day that no record names. They are
   * only counted: a missing record does not prove that nobody needs them.
   */
  async savedHomes(): Promise<SavedHomes> {
    const copies = await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'the list of saved copies', () => this.deps.backups.list());
    if (this.closed) throw new Error(DELETED);
    const { kept, toRemove } = this.store.knownHomes();
    const sum = (some: StoredCopy[]) => ({ copies: some.length, bytes: some.reduce((total, { size }) => total + size, 0) });
    const dayAgo = this.now() - 24 * 60 * 60 * 1000;
    return {
      all: sum(copies),
      toRemove: sum(copies.filter(({ id }) => toRemove.has(id))),
      unrecorded: sum(copies.filter(({ id, at }) => at < dayAgo && !kept.has(id) && !toRemove.has(id))),
    };
  }

  /** The next run of a chat: from a message, or (null) from the answers on its cards, which it carries. */
  private startChatRun(
    chatId: string,
    message: { text: string; seq: number } | null,
    images: CliImage[] = [],
    answered: string[] = [],
  ): void {
    // One that still stops after a restart is waited for in the run. The caller looked, with no wait since.
    const lane = this.freeChatLane() ?? this.chatLanes.find((one) => !one.run && !one.stuck);
    if (!lane) throw new Error('no sandbox is free for this chat');
    // The own container ends by itself only when this object is quiet: one that could not be stopped is tried again with each new run.
    if (lane !== this.own) this.own.stopLeft();
    const run = this.newRun(
      lane,
      { kind: 'chat', chatId, turnId: this.randomUUID() },
      this.store.chat(chatId)?.provider ?? this.provider(),
    );
    run.resumed = message === null;
    run.chatModel = this.store.turnModel(chatId, message !== null);
    run.answered = answered;
    run.message = message?.text ?? '';
    run.messageSeq = message?.seq ?? null;
    run.images = images;
    run.plan = this.store.planMode(chatId);
    // It stays in the store until the chat's session is saved with it (execute).
    const carry = this.store.carry(chatId);
    const parts = [
      carry?.facts ? `${HAPPENED}\n${carry.facts}` : '',
      carry?.text,
      carry?.answered && message !== null ? NEWER : '',
      // In the message too: a session that goes on may hold older instructions of the CLI.
      run.plan ? PLANNING : '',
    ];
    const prompt = parts.filter(Boolean).join('\n\n');
    this.deps.waitUntil(this.execute(run, prompt).catch((err) => this.log(`workspace: run ${run.id} failed: ${(err as Error).message}`)));
  }

  /**
   * What the app told with this message, for the agent only. It is stored with it: the message can wait in the line, also over a restart. The app
   * tells the ends of ad changes with each message for some days, and a session that has heard one does not hear it
   * again (runCli).
   */
  private noteOf(chatId: string, seq: number): string {
    const { note } = this.store.eventsAfter(chatId, seq - 1, 1)[0]?.payload ?? {};
    return typeof note === 'string' ? note : '';
  }

  /** The files that the person added to a stored message, as the agent reads them. */
  private filesOf(chatId: string, seq: number): string {
    return filesText(this.store.eventsAfter(chatId, seq - 1, 1)[0]?.payload ?? {}, this.now());
  }

  /**
   * A job of the scheduler's Workflow (WorkspaceJobRpc): read-only, and its sandbox stops after it. The CLI answers with
   * JSON that fits `resultSchema`. Each job runs once: its answer is stored, and a step the Workflow runs again gets the
   * stored answer (or `busy` while the job still runs), never a second run of the agent. `second`: the one later try of a job that
   * found its model busy (`busyJob`) or that a restart cut off (`closeCutJob`), under an id of its own.
   */
  async runJob(rowId: string, prompt: string, resultSchema: JobResultSchema, second?: JobModel): Promise<JobRunAnswer> {
    const jobId = second ? `${rowId}_2` : rowId;
    if (!PLAIN_ID.test(jobId)) return { status: 'not-started', error: 'Not a job id.' };
    if (this.closed) return { status: 'not-started', error: DELETED, plain: true };
    const known = this.knownJob(jobId);
    if (known) return known;
    if (!isRecord(resultSchema) || new TextEncoder().encode(JSON.stringify(resultSchema)).length > MAX_RESULT_SCHEMA)
      return { status: 'not-started', error: 'The result schema is not a JSON schema object of at most 64 KiB.' };
    if (this.jobLane.run) return { status: 'busy', error: ANOTHER_RUN };
    // As a turn: what a run cut off by a restart held goes back first.
    const free = await this.settled('job');
    if (this.closed) return { status: 'not-started', error: DELETED, plain: true };
    if (!free) return { status: 'busy', error: RESTARTING };
    // As a chat: with no key no sandbox starts, and no job is counted.
    const provider = await this.choice();
    if (second && (second.provider !== provider || second.model !== (this.store.meta('model') ?? null)))
      return this.knownJob(jobId) ?? { status: 'not-started', error: 'Another model is chosen now.' };
    const keyed = await this.hasKey(provider);
    if (this.closed) return { status: 'not-started', error: DELETED, plain: true };
    // `failed`, not `not-started`: the hourly sweep would ask again each hour for a job that nobody looked at.
    if (!keyed) return this.knownJob(jobId) ?? { status: 'failed', error: noKeyText(provider), plain: true };
    // Another call of the same second try came as far meanwhile (a Workflow that started again): it counts once in the limits.
    const begun = second && (this.knownJob(jobId) ?? (this.secondAsked.has(jobId) && { status: 'busy', error: 'This job starts now.' }));
    if (begun) return begun;
    if (second) this.secondAsked.add(jobId);
    const limit = await this.asked(this.jobLane, () => this.deps.limiter.allow(this.workspaceId, 'job', this.runsBefore('job'))).finally(
      () => this.secondAsked.delete(jobId),
    );
    if (this.closed) return { status: 'not-started', error: DELETED, plain: true };
    // The limiter waited: the same job may have started meanwhile (a retried step), and then that run's
    // answer counts, also when this call was refused.
    const again = this.knownJob(jobId);
    if (again) return again;
    // Only the runs that go now are in the way: the Workflow asks again.
    if (!limit.ok)
      return limit.busy ? { status: 'busy', error: limit.message } : { status: 'not-started', error: limit.message, plain: true };
    if (this.jobLane.run) return { status: 'busy', error: ANOTHER_RUN };
    this.store.pruneJobs(this.now() - JOB_ANSWER_KEEP_MS);
    const started: LastJob = { jobId, second: Boolean(second), provider, model: this.store.meta('model') ?? null };
    this.noteMark(LAST_JOB, JSON.stringify(started));
    this.store.startJob(jobId, this.now());
    const mine = Symbol(jobId);
    this.jobsInFlight.set(jobId, mine);
    try {
      return await this.runStartedJob(jobId, prompt, resultSchema, provider);
    } finally {
      if (this.jobsInFlight.get(jobId) === mine) this.jobsInFlight.delete(jobId);
    }
  }

  /** The job, whose row exists: its run, and its answer kept (or, when its CLI never started, its row deleted). */
  private async runStartedJob(jobId: string, prompt: string, resultSchema: JobResultSchema, provider: Provider): Promise<JobRunAnswer> {
    const run = this.newRun(this.jobLane, { kind: 'job', jobId, turnId: this.randomUUID() }, provider, resultSchema);
    const status = await this.execute(run, jobMessage(provider, prompt, resultSchema));
    const answer = this.jobAnswerOf(run, status);
    // The sandbox failed before the CLI started (it did not start, or the mount failed): the agent never ran, so the answer
    // says so and is not kept, and a step the Workflow runs again may run the job. Anything after the CLI started is kept:
    // the agent may have acted.
    if (!run.cliStarted) {
      this.store.forgetJob(jobId);
      if (run.busy) return { status: 'busy', error: run.stoppedFor ?? ANOTHER_RUN };
      return answer.status === 'failed' ? { ...answer, status: 'not-started' } : answer;
    }
    this.store.setJobAnswer(jobId, answer);
    return answer;
  }

  /** A job that started before: its stored answer, `busy` while it runs, or a failure when its run was cut off. */
  private knownJob(jobId: string): JobRunAnswer | null {
    const job = this.store.job(jobId);
    if (!job) return null;
    if (job.answer) return job.answer;
    // In flight from its row until its answer is kept: also after its run ended, while the answer is written.
    if (this.jobsInFlight.has(jobId)) return { status: 'busy', error: 'This job runs now.' };
    // It started and has no answer, and no run of it goes on: the object restarted during it. It is not run again.
    this.store.setJobAnswer(jobId, CUT_OFF);
    return CUT_OFF;
  }

  private jobAnswerOf(run: Run, status: RunStatus): JobRunAnswer {
    if (status === 'stopped') return { status: 'failed', error: run.stoppedFor ?? 'The job was stopped.', plain: true };
    if (status !== 'done') {
      const busyModel = this.busyJob(run);
      const begunModel = busyModel ? null : this.begunJob(run);
      return {
        status: 'failed',
        error: run.failure ?? 'The job did not finish.',
        ...(busyModel && { busyModel }),
        ...(begunModel && { begunModel }),
      };
    }
    const result = jobAnswer(run.provider, { structured: run.structured, texts: run.texts });
    if (result === null) return { status: 'failed', error: 'The job ended without a JSON answer.' };
    return { status: 'done', result };
  }

  /**
   * The model of a job that failed because the provider was too busy: the job may run once more later. The last answer said "busy", and a call
   * with no answer changes nothing. Not after a refusal (the key, the credit, a limit), and not when that model gave tokens or the agent did
   * something: nobody pays twice. Tokens of another, small model are a helper call of the CLI and no part of the job.
   */
  private busyJob(run: Run): JobModel | null {
    const did = run.called || run.accepted || run.texts.length > 0 || run.structured !== undefined;
    if (did || run.refusal || run.refusedCall || run.last?.answer !== 'busy') return null;
    const { model } = run.last;
    const paid = [...run.goodModels].some((good) => good === model || good === run.model || !HELPER_MODEL.test(good));
    if (paid) return null;
    return { provider: run.provider, model: run.model };
  }

  /**
   * The model of a job that had begun when the provider was too busy or down, at the end of its run. It may run once more when it used few
   * tokens and each of its calls is in the sum: a call with no count of the provider can have cost anything. A refusal is no passing trouble.
   */
  private begunJob(run: Run): JobModel | null {
    if (run.refusal || run.refusedCall || !(run.last?.answer === 'busy' || run.last?.answer === 'down')) return null;
    if (run.failureKind !== 'overloaded' && run.failureKind !== 'down') return null;
    if (run.countedCalls !== run.modelCalls || run.tokens > SECOND_TRY_TOKENS) return null;
    return { provider: run.provider, model: run.model };
  }

  private newRun(lane: Lane, scope: Scope, provider: Provider, resultSchema: JobResultSchema | null = null): Run {
    const token = this.randomHex();
    const run: Run = {
      id: scope.turnId,
      startedAt: this.now(),
      order: ++this.runs,
      lane,
      token,
      scope,
      provider,
      process: null,
      parkedBy: null,
      stopLater: null,
      cliDone: false,
      session: null,
      imageBytes: 0,
      accepted: false,
      called: false,
      noticed: false,
      spoke: false,
      imagesRefused: false,
      stoppedFor: null,
      interrupted: false,
      holding: false,
      allowChecks: new Set(),
      letThrough: 0,
      texts: [],
      piece: '',
      steps: new Steps(token),
      resultSchema,
      structured: undefined,
      modelError: null,
      refusal: null,
      refusedField: false,
      modelCalls: 0,
      busyCalls: 0,
      modelChosen: true,
      model: null,
      chatModel: null,
      last: null,
      goodModels: new Set(),
      refusedCall: false,
      tokens: 0,
      countedCalls: 0,
      geminiModel: null,
      secondModel: null,
      secondModelSaid: false,
      failure: null,
      failureKind: null,
      cliStarted: false,
      resumes: null,
      resumed: false,
      answered: [],
      busy: false,
      brainCopied: null,
      deadline: null,
      searchesLeft: null,
      shown: 0,
      message: '',
      messageSeq: null,
      hasNews: false,
      unchecked: false,
      askedAt: null,
      images: [],
      staging: Promise.resolve(),
      stagingNow: 0,
      plan: false,
      actions: 0,
      acting: 0,
      requests: fullAllowance(this.now()),
      leftOut: new Set(),
      bodies: new BodyRoom(() => this.now(), this.deps.bodyWaitMs),
      tooMany: false,
      times: new Map(),
      copied: null,
      brainReadsLeft: 0,
      readsFull: null,
    };
    lane.run = run;
    this.store.addRun(run.id, scope.kind, scope.kind === 'chat' ? scope.chatId : scope.jobId, this.now());
    return run;
  }

  /** The first time only: a step can come again. */
  private mark(run: Run, step: string): void {
    if (!run.times.has(step)) run.times.set(step, this.now() - run.startedAt);
  }

  /** Where the start of a run spent its time: numbers only, never a text or a path. */
  private logTimes(run: Run): void {
    if (run.times.size === 0) return;
    const steps = [...run.times].map(([step, ms]) => `${step} ${ms}`).join(', ');
    const brain = run.copied ? `; brain: ${run.copied.files} files, ${run.copied.bytes} bytes` : '';
    this.log(`run ${run.id}: ms from its start: ${steps}${brain}`);
  }

  private async copyBrain(run: Run, assets?: 'link'): Promise<void> {
    run.copied = await copyBrain(run.lane.container, assets);
    this.mark(run, 'brain copied');
  }

  /** `executeRun`, kept in its lane for `destroy`. */
  private execute(run: Run, prompt: string): Promise<RunStatus> {
    const work = this.executeRun(run, prompt);
    run.lane.going = work.catch(() => {});
    return work;
  }

  /** Runs the CLI in the sandbox to the end of the turn (or until a card parks it), then saves and tidies up. */
  private async executeRun(run: Run, prompt: string): Promise<RunStatus> {
    const chatId = run.scope.kind === 'chat' ? run.scope.chatId : null;
    if (chatId) this.emit(chatId, 'session.status', { status: 'running' });
    await this.keepWatch();
    let status: RunStatus = 'failed';
    let note: string | null = null;
    try {
      // A sandbox that a restart left is stopped first: its time, and what its run held, are settled before the next check.
      const free = await run.lane.settled();
      // The caps before the sandbox starts, also for a chat that goes on after its card (that is not counted again).
      const kind = run.scope.kind === 'job' ? 'job' : 'turn';
      // Our own first: `beforeRun` holds the run's minutes of the day, which only a run that goes on gives back.
      const readsFull = this.today('brain_reads_day').count >= this.brainReadsPerDay;
      const { beforeRun } = this.deps.limiter;
      const ask = () => beforeRun!.call(this.deps.limiter, this.workspaceId, kind, this.runsBefore(run.scope.kind, run));
      let limit: Awaited<ReturnType<typeof ask>> | null = null;
      const { ends } = this;
      if (!free) limit = { ok: false, message: RESTARTING, busy: true };
      else if (readsFull) limit = { ok: false, message: pausedText(dayEnd(this.now())) };
      else if (beforeRun && !this.closed) limit = await this.checked(run.lane, ask);
      // The workspace is being deleted: no sandbox starts.
      if (this.closed) limit = { ok: false, message: DELETED };
      if (limit && !limit.ok) {
        run.stoppedFor = limit.message;
        // Not known is no refusal of a message: it waits on.
        run.unchecked = limit.unchecked === true && run.messageSeq !== null;
        run.busy = limit.busy === true || run.unchecked;
        run.askedAt = ends;
      } else {
        // It runs now: those behind it in the line move up.
        this.showPlaces();
        run.brainReadsLeft = this.deps.brainReadsPerRun ?? BRAIN_READS_PER_RUN;
        run.deadline = limit?.deadline ?? null;
        if (limit?.held) run.lane.hold(limit.held);
        this.mark(run, 'sandbox asked');
        await withDeadline(this.deps.setUpMs ?? SET_UP_MS, 'the set-up of the sandbox', (signal) => this.prepare(run, signal));
        this.mark(run, 'sandbox ready');
        status = await this.runCli(run, prompt);
        // It answers: also after another key came, which has a limit of its own.
        if (status === 'done') this.noteUsedUp(run, false);
      }
      if (run.parkedBy) status = 'parked';
      else if (run.stoppedFor) {
        status = 'stopped';
        note = run.stoppedFor;
      } else if (chatId && status === 'done' && run.readsFull) this.notice(chatId, run.readsFull);
    } catch (err) {
      const { id, text } = reportError({
        where: `workspace ${this.workspaceId}: run ${run.id} did not run`,
        error: err,
        text:
          run.refusal?.message ??
          (run.scope.kind === 'job' ? NOT_RUN_JOB : this.keepsAnswer(run) ? NOT_GONE_ON : this.callSent(run) ? NOT_FINISHED : NOT_RUN_CHAT),
        log: this.log,
      });
      run.failure = text;
      note = `error ${id}`;
      // A CLI that starts after its deadline must not act: its addresses are closed before the sandbox stops.
      run.cliDone = true;
    } finally {
      this.logTimes(run);
      await this.finish(run, status).catch((err) => {
        this.log(`workspace ${this.workspaceId}: tidy-up after run ${run.id} failed: ${(err as Error).message}`);
      });
      // Not waited for, as in the alarm.
      this.deps.waitUntil(this.writes(this.deleteHomes()));
      // No sandbox started for the time it held (one that did gave it back when it stopped).
      run.lane.releaseHold();
      if (chatId) await this.pruneAfterTurn(chatId);
      this.store.endRun(run.id, status, this.now(), note);
      run.lane.run = null;
      if (chatId) this.endTurn(chatId, run, status);
    }
    // After a refusal that is only about the runs that go now, the end of one of them asks again. One may have ended since it was asked for.
    if (!run.busy) this.ends += 1;
    // One that was stopped meanwhile does not go back in the line: the next one is first.
    if (this.ends !== run.askedAt || run.interrupted) {
      this.full = false;
      this.showPlaces();
      this.goOn();
    }
    return status;
  }

  /**
   * The sandbox, set up for a job or for one chat. One set up for anything else, or before a restart of this object (its
   * intercepts are not known here), is stopped and started again: no chat runs beside the HOME of another, nor a job beside any.
   */
  private async prepare(run: Run, signal: AbortSignal): Promise<void> {
    const { lane } = run;
    const { kind } = run.scope;
    const chatId = run.scope.kind === 'chat' ? run.scope.chatId : null;
    const setUpFor = chatId === null ? 'job' : `chat ${chatId}`;
    const { container } = lane;
    // Past its deadline the run is over, and its sandbox stops: what still hangs here must not touch the next one.
    const step = async (work: Promise<unknown>) => {
      await work;
      signal.throwIfAborted();
      // Deleted meanwhile: `destroy` may have seen no sandbox, so none starts now.
      if (this.closed) throw new Error(DELETED);
    };
    await step(lane.settled());
    if (container.running && lane.ready === setUpFor) return;
    await step(lane.clear());
    // Counted from now, at most until the latest end that its run can have (its time cap, the HOME copies, the grace time and
    // the container's inactivity time).
    const runMs = run.deadline?.ms ?? (kind === 'job' ? (this.deps.jobMaxMs ?? JOB_MAX_MS) : (this.deps.turnMaxMs ?? TURN_MAX_MS));
    lane.started(runMs + SANDBOX_SLACK_MS);
    container.start({ image: this.deps.image, instance: INSTANCE, enableInternet: false, labels: { workspace: this.workspaceId, kind } });
    await step(container.setInactivityTimeout(INACTIVITY_MS));
    // Order matters: hostname intercepts before the catch-alls, which take every hostname registered after them.
    // Only a chat's HOME is saved: a job's sandbox has no way to the saved sessions.
    if (kind === 'chat') await step(lane.homes.intercept());
    await step(this.exec(container, ['mkdir', '-p', WORK_DIR, BRAIN_DIR, HOME_DIR]));
    this.mark(run, 'sandbox up');
    await step(lane.mounts.mountBrain(this.workspaceId));
    const ws = this.workspaceId;
    await step(container.interceptOutboundHttp(AI_HOST, lane.hook({ workspaceId: ws, route: 'ai' })));
    await step(container.interceptOutboundHttp(ZERNIO_HOST, lane.hook({ workspaceId: ws, route: 'zernio' })));
    await step(this.interceptTools(run));
    const deny = lane.hook({ workspaceId: ws, route: 'deny' });
    await step(container.interceptAllOutboundHttp(deny));
    await step(container.interceptOutboundHttps('*', deny));
    if (chatId !== null) await step(this.restoreHome(lane, chatId, signal));
    lane.ready = setUpFor;
  }

  /** The chat's HOME back from R2. A copy that cannot be restored is kept, and not tried again: the chat starts a new CLI session. */
  private async restoreHome(lane: Lane, chatId: string, setUp: AbortSignal): Promise<void> {
    const record = this.store.home(chatId);
    if (!record) return;
    try {
      await withDeadline(this.deps.homeCopyMs ?? HOME_COPY_MS, 'HOME restore', (signal) =>
        lane.homes.restore(record, { dir: HOME_DIR, signal }),
      );
    } catch (err) {
      // Too slow: the run fails and the backup is kept for the next one (a restore past its download may still swap HOME).
      if ((err as Error).name === 'DeadlineError') throw err;
      // The sandbox stopped under it (the set-up took too long, a crash): that says nothing about the backup.
      if (setUp.aborted || !lane.container.running || err instanceof SandboxLostError) throw err;
      this.log(
        `workspace ${this.workspaceId}: the HOME of chat ${chatId} could not be restored (${(err as Error).name}); it starts a new CLI session`,
      );
      this.store.retireHome(chatId);
    }
  }

  /**
   * The chat's HOME to R2, in place of its copy before; true when it is kept with the run's session. Over a limit nothing is saved and
   * nothing is removed: the copy before stays, is not restored any more (it misses this turn), and the chat goes on from its history. A
   * restart between the end of the upload and `setHome` leaves a copy that no record names: its name in the storage is the chat's id.
   */
  private async saveHome(run: Run, chatId: string, status: RunStatus): Promise<boolean> {
    // Before its CLI starts a run changes nothing in HOME. A CLI that never named a session left nothing to go on from.
    const session = run.session ?? run.resumes;
    if (!run.cliStarted || !session) return false;
    const mb = 1024 * 1024;
    // A chat that waits on a card, or on its turn to go on from one, needs its session: twice the room then.
    const waits = [...this.store.waitingCards(), ...this.store.unresumed()].some((card) => card.chatId === chatId);
    const ofChat = (this.deps.homeMaxMb ?? MAX_HOME_MB) * (waits ? 2 : 1);
    const left = () => Math.max(0, Math.floor((this.deps.homesMaxMb ?? MAX_HOMES_MB) - this.store.homesSize(chatId) / mb));
    const room = () => Math.min(ofChat, left());
    const maxMb = room();
    const notKept = (): false => {
      this.log(
        `workspace ${this.workspaceId}: the HOME of chat ${chatId} is over ${room()} MB (all others leave ${left()} MB) and is not kept`,
      );
      if (this.store.tellNotKept(chatId)) this.notice(chatId, left() < ofChat ? HOMES_FULL : HOME_TOO_BIG);
      return false;
    };
    if (await withDeadline(this.deps.homeCopyMs ?? HOME_COPY_MS, 'HOME size', () => this.homeTooBig(run.lane, maxMb))) return notKept();
    // Deleted meanwhile: a copy made now would come back after the delete.
    if (this.closed) return false;
    const record = await withDeadline(this.deps.homeCopyMs ?? HOME_COPY_MS, 'HOME save', (signal) => {
      const saving = this.writes(run.lane.homes.backup({ dir: HOME_DIR, exclude: HOME_EXCLUDE, name: chatId, signal }));
      // One that still ends after its time is no chat's copy: it goes.
      const late = saving.then((copy) => (signal.aborted ? this.removeHome(copy) : undefined));
      late.catch(() => {});
      return saving;
    });
    // The size above comes from inside the sandbox; this one is what the storage holds. The other chats may have saved theirs meanwhile,
    // so what they leave is read again, with no wait before this one is counted too.
    const fits = record.size <= room() * mb;
    // Images count for the chat once its CLI has them, and it says so by its session.
    // The agent heard the note of its message for sure when it answered, or called a tool that waits for a card.
    const heard =
      run.hasNews && (status === 'done' || status === 'parked') ? { heard: run.messageSeq } : run.resumes ? {} : { heard: null };
    if (fits)
      this.store.setHome(
        chatId,
        { record, session, imageBytes: run.session ? run.imageBytes : 0, unproven: this.imagesUnproven(run, chatId), ...heard },
        this.now(),
      );
    else this.store.addHomeDelete(record, this.now());
    return fits || notKept();
  }

  private removeHome(copy: BackupRecord): void {
    // All files of a deleted workspace go, and its storage may be gone already.
    if (this.closed) return;
    this.store.addHomeDelete(copy, this.now());
    this.deps.waitUntil(this.writes(this.deleteHomes()));
  }

  /**
   * Removes the copies on the store's list from the storage: a chat's copy that a newer one replaced, those of chats deleted for good, and
   * new ones that are not kept (too big, or too late).
   * One that fails stays on the list, and the alarm tries it again. The HOME that all chats shared is never on it.
   */
  private async deleteHomes(): Promise<void> {
    if (this.closed) return;
    const due = this.store.takeHomeDeletes(this.now(), this.now() + HOME_DELETE_RETRY_MS);
    if (due.length === 0) return;
    // First the alarm: if this object goes away meanwhile, it tries them again.
    await this.keepWatch();
    for (const record of due) {
      // The workspace's delete removes the rest, and the list goes with the object's storage.
      if (this.closed) return;
      try {
        await withDeadline(this.deps.homeCopyMs ?? HOME_COPY_MS, 'HOME delete', () => this.deps.backups.delete(record));
        this.store.homeDeleted(record.id);
      } catch (err) {
        this.log(`workspace ${this.workspaceId}: an old copy of a chat's HOME is not deleted yet: ${(err as Error).name}`);
      }
    }
  }

  private async homeTooBig(lane: Lane, maxMb: number): Promise<boolean> {
    // A file that goes away meanwhile makes `du` fail, but it still says the size. No size: HOME is not saved.
    const script = 'mb=$(timeout 30 du -sm "${@:3}" -- "$1" 2>/dev/null | cut -f1); [ -n "$mb" ] || exit 4; [ "$mb" -le "$2" ] || exit 3';
    const excludes = HOME_EXCLUDE.map((path) => `--exclude=${path.replace(/\/$/, '')}`);
    const proc = await lane.container.exec(['bash', '-c', script, 'bash', HOME_DIR, String(maxMb), ...excludes], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const code = await proc.exitCode;
    if (code !== 0 && code !== 3) throw new Error(`the size of HOME was not read (${code})`);
    return code === 3;
  }

  private async runCli(run: Run, prompt: string): Promise<RunStatus> {
    const chatId = run.scope.kind === 'chat' ? run.scope.chatId : null;
    // The time cap of this run (its turn or job minutes, or the rest of today's sandbox hours). With no time left, the CLI
    // does not start.
    const limit = run.deadline;
    if (limit && limit.ms <= 0) {
      run.stoppedFor = limit.message;
      return 'stopped';
    }
    const kept = await this.buildFolder(run);
    this.mark(run, 'folder ready');
    // After the folder: it can say that the session is gone.
    const resume = chatId ? (this.store.chat(chatId)?.cliSession ?? null) : null;
    const again = chatId && !resume ? await this.imagesAgain(chatId, run) : [];
    // The chat's own model, else the workspace's. That one goes with the provider it was chosen for: a chat that keeps an older provider runs
    // its default model.
    const ofWorkspace = run.provider === this.provider() ? this.store.meta('model') : null;
    const model = (run.chatModel ? run.chatModel.model : ofWorkspace) ?? undefined;
    run.modelChosen = model !== undefined;
    run.model = model ?? null;
    run.geminiModel = run.provider === 'gemini' ? (model ?? GEMINI_DEFAULT_MODEL) : null;
    const cli = cliRun({
      provider: run.provider,
      runPath: `/t/${run.token}`,
      resume,
      newSessionId: this.randomUUID(),
      model,
      // Madison's own tools (web_fetch) are a chat's: a job has none, as a self-hosted job.
      tools: run.scope.kind === 'chat',
      readsOnly: !kept,
      plan: run.plan,
      images: [...again, ...run.images],
      ...(run.resultSchema ? { resultSchema: run.resultSchema } : {}),
    });
    await withDeadline(this.deps.startCliMs ?? START_CLI_MS, 'the files of the CLI', async (signal) => {
      for (const file of cli.files) {
        signal.throwIfAborted();
        await this.writeFile(run.lane.container, file.path, file.content, file.base64);
      }
    });
    const history = chatId && !resume ? this.history(chatId, run.resumed, again) : null;
    // What the person picked in the menus; without it the message still says its name.
    const note = run.message
      ? await withDeadline(this.deps.startCliMs ?? START_CLI_MS, 'the note of the menus', () =>
          messageNote(run.lane.container, run.message),
        ).catch((err) => {
          this.log(`workspace ${this.workspaceId}: run ${run.id}: the note of the menus is left out: ${(err as Error).message}`);
          return null;
        })
      : null;
    // A message of only an image says so: Codex takes no empty prompt, and a new session must know what to do with it.
    const says = (run.message.trim() && run.message) || (run.images.length > 0 ? 'Look at the image.' : '');
    const allowed = chatId && !resume && !run.plan ? this.allowedCalls(chatId) : [];
    // The history can be cut before the message of an image, and the person speaks of the new ones.
    const whose =
      again.length > 0
        ? `[Madison: the first ${again.length === 1 ? 'image' : `${again.length} images`} of this prompt ${again.length === 1 ? 'is' : 'are'} from earlier in this chat. ${run.images.length > 0 ? 'The others came with the new message.' : 'The new message has none.'}]`
        : '';
    const news = chatId && run.messageSeq !== null ? this.noteOf(chatId, run.messageSeq) : '';
    const heard = chatId && resume ? this.store.heardNote(chatId) : null;
    const told = news && heard !== null ? withoutHeard(news, this.noteOf(chatId!, heard)) : news;
    run.hasNews = news !== '';
    const files = chatId && run.messageSeq !== null ? this.filesOf(chatId, run.messageSeq) : '';
    const full = [history, whose, ...allowed, told, files, prompt, note, says].filter(Boolean).join('\n\n');
    const input = cli.input?.(full) ?? full;
    // Counted when the CLI has them: its session sends them with each later message.
    run.imageBytes = [...again, ...run.images].reduce((total, { base64 }) => total + (base64.length * 3) / 4, 0);
    run.images = [];
    // Stopped while its sandbox started (Stop, a card of the turn closed meanwhile): the agent does not start.
    if (run.stoppedFor) return 'stopped';
    // From here the agent may run, even when exec then fails: such a job is kept, never run a second time.
    run.cliStarted = true;
    run.resumes = resume;
    if (chatId) this.store.turnStarts(chatId);
    const starting = run.lane.container.exec(cli.argv, {
      // As madison-agentd, a chat and a job run in the agent's folder: their texts name its files (knowledge/..., .claude/skills/...).
      cwd: WORK_DIR,
      env: cli.env,
      stdin: textStream(input),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const proc = await withDeadline(this.deps.startCliMs ?? START_CLI_MS, 'the start of the CLI', () => starting);
    run.process = proc;
    this.mark(run, 'agent started');
    // A process can hold the CLI's output open after a kill or after the CLI ends. Past a grace time the sandbox is stopped,
    // so a run always ends and the workspace never stays busy.
    let forceStop: () => void = () => {};
    const forced = new Promise<'forced'>((resolve) => {
      forceStop = () => resolve('forced');
    });
    let grace: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const stopLater = (): void => {
      if (!over) grace ??= setTimeout(forceStop, this.deps.graceMs ?? KILL_GRACE_MS);
    };
    let exitedWith: number | null = null;
    run.stopLater = stopLater;
    // Stopped, or parked on a card, while exec was called: there was no process to stop then.
    if (run.stoppedFor || run.parkedBy) {
      proc.kill(SIGTERM);
      stopLater();
    }
    const max = limit?.ms ?? (run.scope.kind === 'job' ? (this.deps.jobMaxMs ?? JOB_MAX_MS) : (this.deps.turnMaxMs ?? TURN_MAX_MS));
    const timer = setTimeout(() => {
      run.stoppedFor = limit?.message ?? `${run.scope.kind === 'job' ? 'The job' : 'This answer'} took too long and was stopped.`;
      proc.kill(SIGTERM);
      stopLater();
    }, max);
    // Staff can suspend the workspace while the run goes: it stops then, and with it its calls to Zernio. A read that fails stops nothing:
    // the next one asks again, and each model call reads the limits itself.
    let asking = false;
    const stillActive = setInterval(() => {
      if (asking || run.stoppedFor) return;
      asking = true;
      void this.mayGoOn()
        .then((verdict) => {
          if (!verdict.ok) stopRun(verdict.message);
        })
        .catch((err) => this.log(`workspace ${this.workspaceId}: not read whether it is active (${(err as Error).name})`))
        .finally(() => {
          asking = false;
        });
    }, this.deps.stillActiveMs ?? STILL_ACTIVE_MS);
    const stopRun = (message: string): void => {
      if (over || run.stoppedFor) return;
      run.stoppedFor = message;
      proc.kill(SIGTERM);
      stopLater();
    };
    const tooMuch = (): void =>
      stopRun(
        `${run.scope.kind === 'job' ? 'The job' : 'This answer'} read or wrote too much at once and was stopped. Ask for less in one message.`,
      );
    let failed = false;
    try {
      const exited = proc.exitCode.then((code) => {
        // The CLI ended: its addresses close now, and its output has a grace time to close too.
        run.cliDone = true;
        exitedWith = code;
        stopLater();
        return code;
      });
      const reading = Promise.all([
        readLines(proc.stdout, this.deps.runOutputMax ?? MAX_RUN_OUTPUT, tooMuch, (line) => {
          // After the run was cut off, its output is no longer the chat's.
          if (over) return;
          if (line.length > SMALL_BODY && countValues(new TextEncoder().encode(line)) > MAX_BODY_VALUES) {
            this.log(`workspace ${this.workspaceId}: run ${run.id}: a line of its output has too many values and is left out`);
            // It can be the call, or its result.
            run.called = true;
            return;
          }
          const event = parseLine(run.provider, line);
          if (!event) return;
          if (event.calls || event.acts || event.toolCall) run.called = true;
          if (event.notice) run.noticed = true;
          if (event.speaks) run.spoke = true;
          if (run.noticed && run.spoke) run.called = true;
          if (event.sessionId && chatId && !run.parkedBy) run.session = event.sessionId;
          // Not for Gemini: it reads an image with a tool, after its first words.
          if (run.provider !== 'gemini' && (event.text || event.thinking || event.calls)) run.accepted = true;
          // As madison-agentd's Gemini job: only the text after the last tool call is the answer.
          if (event.toolCall && run.scope.kind === 'job') run.texts = [];
          if (event.text && run.scope.kind === 'job') run.texts.push(event.text);
          if (chatId) this.showLine(run, chatId, event);
          if (event.text || event.calls) this.mark(run, 'first word');
          // The end of the turn stores nothing more: a finished answer is not stopped.
          if (chatId && !event.done && this.dayIsFull()) stopRun(pausedRun(dayEnd(this.now())));
          if (event.structured !== undefined && !run.parkedBy) run.structured = event.structured;
          if (event.error) {
            failed = true;
            run.modelError = event.error;
          } else if (event.succeeded) {
            failed = false;
            run.modelError = null;
          }
        }),
        exited,
        // stderr is read so the process never blocks on it; it can hold the user's text, so it is not logged.
        drain(proc.stderr),
      ]);
      reading.catch(() => {});
      const ended = await Promise.race([reading, forced]);
      if (chatId) this.showText(run, chatId);
      // Cut off: the run ends now, and finish() saves HOME and stops the sandbox with what is left in it.
      const exit = ended === 'forced' ? exitedWith : ended[1];
      if (ended === 'forced') {
        run.cliDone = true;
        // A CLI that ignored the stop is killed; finish() then saves HOME (with a deadline) and stops the sandbox.
        try {
          proc.kill(SIGKILL);
        } catch {
          // it ended already
        }
        this.log(`workspace ${this.workspaceId}: run ${run.id} did not end in time; its sandbox is stopped`);
      }
      if (run.parkedBy || run.stoppedFor) return 'stopped';
      if (exit === 0 && !failed) {
        run.accepted = true;
        return 'done';
      }
      run.imagesRefused = chatId !== null && this.mayRefuseImages(run, chatId, exit);
      run.failure = this.modelFailure(run, exit);
      return 'failed';
    } finally {
      over = true;
      run.cliDone = true;
      clearTimeout(timer);
      clearInterval(stillActive);
      if (grace) clearTimeout(grace);
      run.stopLater = null;
      run.process = null;
    }
  }

  /** One line of a chat's CLI in the chat's log, as madison-agentd stores it: the thinking, the text, and each call once it has its answer. */
  private showLine(run: Run, chatId: string, event: CliEvent): void {
    // Parked: the card stands for the call, and what the CLI says about its answer is not for the person.
    if (run.parkedBy) return;
    if (run.secondModel && !run.secondModelSaid && (event.thinking || event.text || event.calls)) {
      run.secondModelSaid = true;
      this.emit(chatId, 'error', { code: 'cloud_notice', message: SECOND_MODEL, info: true });
    }
    if (event.thinking)
      this.emit(chatId, 'assistant.message', {
        messageId: this.randomUUID(),
        content: [{ type: 'thinking', thinking: run.steps.clean(event.thinking).slice(0, MAX_THINKING) }],
      });
    if (event.text) {
      run.piece += event.text;
      if (run.provider !== 'gemini') this.showText(run, chatId);
    }
    if (event.calls || event.results || event.done) this.showText(run, chatId);
    run.steps.called(event.calls);
    for (const { name, input, content, isError } of run.steps.ended(event.results)) {
      const id = this.randomUUID();
      this.emit(chatId, 'assistant.message', { messageId: this.randomUUID(), content: [{ type: 'tool_use', id, name, input }] });
      // The budget of the searches is no fault: the answer goes on without more of them.
      const used = isError && name === 'WebSearch' && content.includes(SEARCHES_USED);
      this.emit(chatId, 'tool.result', {
        toolUseId: id,
        content: used
          ? 'Madison used all the web searches that one answer has.'
          : isError
            ? this.failedStep(run, chatId, { name, input, content })
            : content,
        isError: isError && !used,
      });
    }
  }

  /**
   * What the person reads of a step that failed. What went wrong is for Madison, who reads it from her tool. The log has it for Madison's own
   * tools and Zernio's only: a command that fails can print the workspace's files.
   */
  private failedStep(run: Run, chatId: string, { name, input, content }: { name: string; input: unknown; content: string }): string {
    if (run.stoppedFor) return 'Stopped.';
    const where = `workspace ${this.workspaceId}: chat ${chatId}: a step failed`;
    // A command says how it ended on its first line.
    const code = /^\s*(?:exit code|exit status|process exited with code):? {0,2}(\d{1,3})\b/i.exec(content)?.[1];
    const why = /^mcp__(?:madison|zernio)__/.test(name)
      ? (wrongArguments(input, content) ?? errorForLog(content, 300))
      : `${code ? `exit code ${code}, ` : ''}its output is not in the log`;
    return reportError({ where, error: `${name}: ${why}`, text: STEP_FAILED, log: this.log }).text;
  }

  private showText(run: Run, chatId: string): void {
    const text = run.steps.clean(run.piece);
    run.piece = '';
    if (text && !run.parkedBy) this.emit(chatId, 'assistant.message', { messageId: this.randomUUID(), content: [{ type: 'text', text }] });
  }

  /**
   * After a run: a chat's HOME is saved, and the sandbox is stopped, after every run. A process that a run leaves behind
   * could otherwise read the next run's addresses (every process in the sandbox can read the others) and act in its
   * name: in another chat, or with an Allow meant for another call.
   */
  private async finish(run: Run, status: RunStatus): Promise<void> {
    const { lane } = run;
    if (!lane.container.running) {
      // It stopped on its own (its inactivity time, a crash): its time is counted up to now, and its brain copy is gone.
      const lost = run.brainCopied !== null && run.cliStarted && !this.closed;
      run.brainCopied = null;
      lane.stopped();
      lane.ready = null;
      if (run.scope.kind === 'chat' && lost && this.deps.brainEdits) this.notice(run.scope.chatId, BRAIN_LOST);
      try {
        this.settleAnswer(run, status);
      } finally {
        try {
          this.settleChat(run, status, false);
        } finally {
          // What still reads files of it ends before the next run starts: it must not read those of that run.
          await run.staging;
        }
      }
      return;
    }
    if (this.closed) {
      // The workspace is being deleted: nothing of the run is saved.
      run.brainCopied = null;
      await lane.stop(DELETED);
      return;
    }
    let saved = false;
    // The sandbox stops even when HOME cannot be saved: a process left in it must not meet the next run.
    try {
      this.settleAnswer(run, status);
      await run.staging;
      if (run.scope.kind === 'chat') await this.stageBrain(run, run.scope.chatId);
      if (run.scope.kind === 'chat' && status === 'done') this.store.runAnswered(run.id, 'kept');
      // Only a HOME that was restored (or had nothing to restore) is saved: else an empty one would replace the good backup.
      if (run.scope.kind === 'chat' && lane.ready === `chat ${run.scope.chatId}` && !run.imagesRefused)
        saved = await this.saveHome(run, run.scope.chatId, status);
    } finally {
      try {
        this.settleChat(run, status, saved);
      } finally {
        await lane.stop(run.parkedBy ? 'a card waits' : `the ${run.scope.kind} ended`);
      }
    }
  }

  /**
   * What the end of the agent decides, written before the first wait of `finish`: a restart in the tidy-up, which can take minutes, must make
   * no order again of what is done, must not tell the person that a good answer stopped, and must not send a refused image again.
   */
  private settleAnswer(run: Run, status: RunStatus): void {
    if (run.scope.kind !== 'chat') return;
    const { chatId } = run.scope;
    if (run.imagesRefused) this.store.refuseImages(chatId);
    if (status !== 'done') return;
    // What the person answered is something that happened now, and no order any more. After any other end the next prompt has it again.
    this.store.closeCarry(chatId);
    this.store.runAnswered(run.id, run.stagingNow > 0 || (run.brainCopied && this.deps.brainEdits) ? 'to keep' : 'kept');
  }

  /** What the chat carries into its next prompt after a run, and whether that goes on in the saved session (`saved`: it has this run). */
  private settleChat(run: Run, status: RunStatus, saved: boolean): void {
    if (run.scope.kind !== 'chat') return;
    const { chatId } = run.scope;
    if (saved) {
      // The session has the answers now. That of a parked run has what was before its card; what the person did on that card stays.
      if (status === 'done') this.store.dropCarry(chatId);
      if (status === 'parked') this.store.dropFacts(chatId);
      return;
    }
    // The copy before misses this turn, so the next one starts from the history.
    if (run.cliStarted) this.store.retireHome(chatId);
  }

  /** Whether what began may go on: the workspace is still active (the limiter's `mayGoOn`). */
  private async mayGoOn(): Promise<{ ok: true } | { ok: false; message: string }> {
    return (await this.deps.limiter.mayGoOn?.(this.workspaceId)) ?? { ok: true };
  }

  /** Tells the limiter how long a sandbox ran, in place of what its run held for it. */
  private countTime(seconds: number, held: SandboxHold | undefined): void {
    const used = this.deps.limiter.used;
    if (!used || this.boundWorkspace() === null) return;
    const counted: Promise<unknown> = used
      .call(this.deps.limiter, this.workspaceId, seconds, held)
      .catch((err) => this.log(`workspace: sandbox time not counted: ${(err as Error).message}`));
    this.deps.waitUntil(this.writes(counted));
  }

  // ---- The hook's side (RPC from outbound.ts) ----

  /** The storage gateway takes units of the brain mount's reads (brain-reads.ts): how many of them the run of that sandbox gets. None without a run. */
  takeBrainReads(units: number, sandbox: BrainReader = 'own'): number {
    const run = (sandbox === 'own' ? this.own : this.others.get(sandbox))?.run;
    if (this.closed || !run || !Number.isSafeInteger(units) || units <= 0) return 0;
    const today = this.today('brain_reads_day').count;
    const day = this.brainReadsPerDay - today;
    const given = Math.max(0, Math.min(units, run.brainReadsLeft, day));
    if (given === 0) {
      const message = day <= 0 ? pausedText(dayEnd(this.now())) : READS_RUN_FULL;
      if (run.readsFull !== message) this.log(`workspace ${this.workspaceId}: run ${run.id} reads too much of the brain mount`);
      run.refusal = { message };
      run.readsFull = message;
      return 0;
    }
    run.brainReadsLeft -= given;
    this.countToday('brain_reads_day', given);
    return given;
  }

  async scopeOf(token: string): Promise<Scope | 'too many' | null> {
    const small = this.smallTurns.get(token);
    if (small) return small.scope;
    const run = this.runOf(token);
    if (!run || !this.holds(token)) return null;
    if (!takeRequest(run.requests, this.now())) {
      if (!run.tooMany) this.log(`workspace ${this.workspaceId}: run ${run.id} sends too many requests; those over its share are refused`);
      run.tooMany = true;
      // The person's text when the run fails of it; a model call that passes ends it (modelAllowed).
      run.refusal = { message: run.scope.kind === 'job' ? TOO_MANY_JOB : TOO_MANY };
      return 'too many';
    }
    // Each request of the sandbox shows that it still runs.
    run.lane.seen();
    return this.scopeNow(run);
  }

  private scopeNow({ scope }: Run): Scope {
    return scope.kind === 'chat' && this.store.planMode(scope.chatId) ? { ...scope, plan: true } : scope;
  }

  /** The scope of the run that holds `token` now, for a request that waited after scopeOf: its body came, or room for it did. */
  async scopeAgain(token: string): Promise<Scope | null> {
    const small = this.smallTurns.get(token);
    if (small) return small.scope;
    const run = this.runOf(token);
    return run && this.holds(token) ? this.scopeNow(run) : null;
  }

  /** From the outbound hook, before a tool call goes on: the call counts also when the CLI is cut off before it says so. */
  async noteCall(token: string): Promise<void> {
    const run = this.runOf(token);
    if (run) run.called = true;
  }

  /** Room for a large request body of the run that holds `token` (request-body.ts). It waits its turn; `no room`: none came free. */
  async holdBody(token: string, bytes: number): Promise<number | 'no room' | null> {
    // The object itself wrote the body of a short model call: it is small, and their number has a limit (MAX_SMALL_TURNS).
    if (this.smallTurns.has(token)) return 0;
    const run = this.runOf(token);
    if (!run || !this.holds(token)) return null;
    const id = await run.bodies.take(bytes);
    if (id !== null) return id;
    this.log(`workspace ${this.workspaceId}: run ${run.id} has no room for a request of ${bytes} bytes`);
    return 'no room';
  }

  async releaseBody(token: string, id: number, kept?: number): Promise<void> {
    this.runOf(token)?.bodies.give(id, kept);
  }

  /** A run that goes now holds `token`, and its sandbox may still call: not after its end, and not while it is being stopped. */
  private holds(token: string): boolean {
    const run = this.runOf(token);
    return !!run && !run.parkedBy && !run.stoppedFor && !run.cliDone;
  }

  /** From the outbound hook. For this run only: the feature can be on again at the next one, and the key another one. */
  async noteRefusedField(token: string): Promise<void> {
    const run = this.runOf(token);
    if (run) run.refusedField = true;
  }

  /** Before a model call that makes tokens: the run holds `token`, and the limiter allows it (model tokens per day). */
  async modelAllowed(token: string, reserve: number): Promise<ModelVerdict> {
    if (!this.smallTurns.has(token) && !this.holds(token))
      return { ok: false, message: 'This run of Madison has ended: its addresses no longer work.' };
    const check = this.deps.limiter.canCallModel;
    const verdict: ModelVerdict = check ? await check.call(this.deps.limiter, this.workspaceId, reserve) : { ok: true };
    if (this.closed) return { ok: false, message: DELETED };
    // A call that passes ends an older refusal: what fails now is another error.
    const run = this.runOf(token);
    if (run && !verdict.ok && !verdict.unchecked) run.refusedCall = true;
    if (verdict.ok && run) {
      run.refusal = null;
      this.mark(run, 'first AI call');
      run.modelCalls++;
      if (run.secondModel) return { ...verdict, model: run.secondModel };
      if (run.refusedField) return { ...verdict, leaveOut: true };
    }
    return verdict;
  }

  /**
   * From the outbound hook: Google is busy with Gemini's first model. At the second time a chat's run goes on with another model, once, when
   * nobody chose a model and nothing was done or said yet: each call of the run found the model busy, and it is not one that goes on from a
   * card or after a call that was let through.
   */
  async busyModel(token: string): Promise<string | null> {
    const run = this.runOf(token);
    if (!run || !this.holds(token) || run.provider !== 'gemini' || run.scope.kind !== 'chat') return null;
    run.busyCalls++;
    if (run.modelChosen || run.secondModel || run.resumed || this.callSent(run)) return null;
    if (run.busyCalls < 2 || run.busyCalls !== run.modelCalls) return null;
    run.secondModel = GEMINI_SECOND_MODEL;
    return run.secondModel;
  }

  /** From the outbound hook: the provider's answer to a model call of a job. */
  async noteJobAnswer(token: string, model: string, answer: ModelAnswer): Promise<void> {
    const run = this.runOf(token);
    if (!run) return;
    run.last = { model, answer };
    if (answer === 'good') run.goodModels.add(model);
    if (answer === 'refused') run.refusedCall = true;
  }

  /** From the outbound hook: the provider's own count of a model call of a job. */
  async noteJobTokens(token: string, tokens: number): Promise<void> {
    const run = this.runOf(token);
    if (!run || !(tokens >= 0)) return;
    run.tokens += tokens;
    run.countedCalls++;
  }

  /** From the outbound hook: it refused a model call of the run that holds `token`, before any provider saw it. */
  async noteModelRefusal(token: string, message: string | null): Promise<void> {
    const small = this.smallTurns.get(token);
    if (small) Object.assign(small, { refused: true, refusal: message });
    const run = this.runOf(token);
    if (run) run.refusal = { message: message === null ? null : message.slice(0, 300) };
  }

  /**
   * After a model call: its tokens, counted for the workspace. No run check: the answer may end after its run did. The
   * sandbox cannot reach this RPC (only the hook, whose props come from here); the other Workers that bind the object
   * never call it, and the limiter takes a reservation only once and only one that it gave.
   */
  async modelUsed(tokens: number, reserved?: Reservation, call?: KeyCall): Promise<void> {
    try {
      if (tokens >= 0 && Number.isFinite(tokens)) await this.deps.limiter.recordTokens?.(this.workspaceId, Math.round(tokens), reserved);
    } finally {
      if (call) this.noteKeyCall(call);
    }
  }

  /**
   * Keeps the last call that the provider did not take, until it takes one. An answer to a key from before the one of the note says nothing
   * of it. Only a change is written: a workspace whose calls are good writes nothing. A note that cannot be kept never ends a call.
   */
  private noteKeyCall({ provider, savedAt, word }: KeyCall): void {
    if (this.closed || !PROVIDERS.includes(provider)) return;
    try {
      const was = this.refusedCall(provider);
      if (was && was.savedAt > savedAt) return;
      if (word === null ? !was : was?.savedAt === savedAt && was.word === word) return;
      this.store.setMeta(refusedCallKey(provider), word && JSON.stringify({ savedAt, word, at: this.now() } satisfies RefusedCall));
      this.log(`workspace ${this.workspaceId}: last call of ${provider}: ${word ? lastCallText(word) : 'the key was taken again'}`);
    } catch (error) {
      this.log(`workspace ${this.workspaceId}: last call of ${provider}: not kept: ${(error as Error).name}`);
    }
  }

  /** A row that cannot be read is none. */
  private refusedCall(provider: Provider): RefusedCall | null {
    const kept = this.store.meta(refusedCallKey(provider));
    if (kept === null) return null;
    try {
      return JSON.parse(kept) as RefusedCall | null;
    } catch {
      return null;
    }
  }

  /** For Settings: the providers that did not take the last call. */
  refusedCalls(): RefusedCalls {
    if (this.closed) return {};
    return Object.fromEntries(
      PROVIDERS.flatMap((provider) => {
        const call = this.refusedCall(provider);
        return call ? [[provider, call]] : [];
      }),
    );
  }

  /**
   * Uses up the Allow of this call. It counts only while the person who gave it is a member: else it is gone, and the call gets a new card.
   * Null: that was not known in time. The Allow stays, for the next try of the call.
   */
  async useApproval(token: string, toolName: string, input: Record<string, unknown>): Promise<boolean | null> {
    const run = this.chatRun(token);
    if (!run || run.holding || run.stoppedFor || run.scope.kind !== 'chat') return false;
    const check = this.takeAllow(run, run.scope.chatId, toolName, input);
    run.allowChecks.add(check);
    try {
      return await check;
    } finally {
      run.allowChecks.delete(check);
    }
  }

  private async takeAllow(run: Run, chatId: string, toolName: string, input: Record<string, unknown>): Promise<boolean | null> {
    const key = callKey(toolName, input);
    const since = this.now() - APPROVAL_MS;
    if (this.store.approval(chatId, key, since) === null) return false;
    const { rightsOf } = this.deps;
    const { by } = this.store.allowed(chatId, key);
    let member: boolean | null = true;
    if (rightsOf) {
      // The Allow is used up after this wait, not before. A card of another call opens after it (beforeCard).
      member = await withDeadline(this.deps.checkMs ?? ALLOWED_BY_MS, 'the check of who allowed a call', async () =>
        by === null ? false : ((await rightsOf(this.workspaceId, { userId: by }))?.chat ?? false),
      ).catch((err: unknown) => {
        this.log(`workspace ${this.workspaceId}: who allowed a call was not read (${(err as Error).name})`);
        return null;
      });
      if (this.chatRun(run.token) !== run || run.stoppedFor || this.store.planMode(chatId)) return false;
    }
    if (member === null) return null;
    if (!this.store.useApproval(chatId, key, since) || !member) return false;
    run.letThrough += 1;
    // The call runs now: no later prompt may ask for it again, also when this run is cut off before its session is saved.
    this.store.settleCarry(
      chatId,
      `The call of ${shortTool(toolName)} that staff allowed was let through. Check what it did before you call it again.`,
    );
    return true;
  }

  /** The chat run of `token`, when a call of it may wait on a card now; else why not. */
  private mayHold(token: string): { run: Run; chatId: string } | string {
    const run = this.runOf(token);
    if (!run || run.cliDone || run.scope.kind !== 'chat') return 'Nobody can allow this call here.';
    if (run.parkedBy || run.holding) return 'Another call of this turn already waits for staff.';
    if (run.stoppedFor) return 'This turn was stopped.';
    const { chatId } = run.scope;
    return this.store.waitingCards(chatId).length >= MAX_OPEN_CARDS
      ? 'Other calls of this chat already wait for staff on their cards.'
      : { run, chatId };
  }

  async hold(
    token: string,
    call: { toolName: string; input: Record<string, unknown>; message: string },
  ): Promise<{ held: boolean; reason?: string }> {
    const first = this.mayHold(token);
    if (typeof first === 'string') return { held: false, reason: first };
    if (this.store.lastMessage(first.chatId)?.text.includes(UNATTENDED_MARK)) return { held: false, reason: NOBODY_WATCHES };
    if (JSON.stringify(call.input).length > MAX_CARD_INPUT) return { held: false, reason: CARD_TOO_LARGE };
    // Meanwhile another call can open its card.
    first.run.holding = true;
    const opens = await this.beforeCard(first.run);
    first.run.holding = false;
    if (!opens) return { held: false, reason: ALLOWED_CALL_RUNS };
    const holds = this.mayHold(token);
    if (typeof holds === 'string') return { held: false, reason: holds };
    const { run, chatId } = holds;
    if (this.store.planMode(chatId)) return { held: false, reason: PLAN_MODE_REFUSAL };
    const card = this.addCard(run, chatId, {
      toolName: call.toolName.slice(0, 200),
      input: call.input,
      callKey: callKey(call.toolName, call.input),
      message: call.message.slice(0, 500),
    });
    // As madison-agentd opens a permission request: the card's id is its request id (and stands for the tool call's).
    this.emit(chatId, 'request.opened', {
      requestId: card.id,
      kind: 'permission',
      toolUseId: card.id,
      toolName: card.toolName,
      input: card.input,
      message: card.message,
      // As `runAction` has it after the Allow, so that the card names the person whose the change will be.
      actsFor: this.store.personOfTurn(chatId) || null,
    });
    await this.stopForCard(run);
    return { held: true };
  }

  /**
   * Before a card that parks `run`. The words that the CLI wrote before it come on its output: they are stored first. Then the checks of
   * Allows end. False when one of them let its call through: a card now would stop the CLI before the answer of that call.
   */
  private async beforeCard(run: Run): Promise<boolean> {
    const before = run.letThrough;
    await this.textFirst();
    while (run.allowChecks.size > 0 && run.letThrough === before) await Promise.allSettled(run.allowChecks);
    return run.letThrough === before;
  }

  private textFirst(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.deps.textFirstMs ?? TEXT_FIRST_MS));
  }

  /** A new card of `run`, which it parks. */
  private addCard(run: Run, chatId: string, call: Pick<Card, 'toolName' | 'input' | 'callKey' | 'message'>) {
    const at = this.now();
    const card = { id: this.randomUUID(), chatId, runId: run.id, ...call, createdAt: at, expiresAt: at + CARD_MS };
    this.store.addCard(card);
    this.store.settleCarry(chatId);
    // The words before the card, which Gemini writes in pieces: after it nothing more of this run is shown.
    this.showText(run, chatId);
    run.parkedBy = card.id;
    return card;
  }

  /** The run stops its CLI; execute() then saves HOME and stops the sandbox. */
  private async stopForCard(run: Run): Promise<void> {
    await this.scheduleAlarm();
    run.process?.kill(SIGTERM);
    run.stopLater?.();
  }

  // ---- Web access: Madison's tools host and the web search budget ----

  /** A chat's sandbox reaches Madison's tools host (web-mcp.ts); a job's does not, so its requests there are refused. */
  private async interceptTools({ lane, scope }: Run): Promise<void> {
    if (scope.kind !== 'chat') return;
    await lane.container.interceptOutboundHttp(TOOLS_HOST, lane.hook({ workspaceId: this.workspaceId, route: 'tools' }));
  }

  /** The chat run that holds `token` now, or null. */
  private chatRun(token: string): Run | null {
    const run = this.runOf(token);
    return run && !run.parkedBy && !run.cliDone && run.scope.kind === 'chat' ? run : null;
  }

  /** One web_fetch of the chat run of `token`, checked and counted against the workspace's day (the limiter, fail closed). */
  async webFetch(token: string): Promise<WebVerdict> {
    if (!this.chatRun(token)) return { ok: false, message: 'Only a chat that runs now reads web pages.' };
    const check = this.deps.limiter.webFetch;
    if (!check) return { ok: false, message: 'web_fetch is not set up here.', unchecked: true };
    return check.call(this.deps.limiter, this.workspaceId);
  }

  /** Why the chat run of `token` does not open pages of the first of `hosts` that it may not; null when it may open all. The chat of a scheduled run says what was left out. `from`: after a redirect, the host that was asked for. */
  async siteRefusal(token: string, hosts: string | readonly string[], from?: string): Promise<string | null> {
    const run = this.chatRun(token);
    if (run?.scope.kind !== 'chat') return 'Only a chat that runs now reads web pages.';
    const { chatId } = run.scope;
    const sites = sitesOfRun(this.store.lastMessage(chatId)?.text ?? UNATTENDED_MARK);
    const host = (typeof hosts === 'string' ? [hosts] : hosts).find((one) => siteRefusal(sites, one) !== null);
    if (host === undefined) return null;
    const said = sites && siteLeftOut(sites, host, from);
    if (said && run.leftOut.size < MAX_LEFT_OUT && !run.leftOut.has(said)) {
      run.leftOut.add(said);
      this.notice(chatId, said);
    }
    return siteRefusal(sites, host, from);
  }

  /**
   * A chart or a card of Madison's own tools, checked by the tools host (web-mcp.ts): stored in the chat of the run that holds
   * `token`, as madison-agentd stores a tool call and its result, so the thread draws the same card for every CLI. The chat
   * is the run's own: nothing in the call names one.
   */
  async showTool(token: string, call: ShownCall): Promise<ShownVerdict> {
    const card = await this.cardOf(token);
    if (!card.ok) return card;
    this.emitTool(card.chatId, call);
    return { ok: true };
  }

  /**
   * ask_question of the chat run of `token`: the question card, as madison-agentd opens it for AskUserQuestion, and the run is
   * parked until the person answers (answerQuestion), as for an Allow / Deny card.
   */
  async askPerson(token: string, questions: Question[]): Promise<ShownVerdict> {
    const taken = await this.cardOf(token, true);
    if (!taken.ok) return taken;
    const { chatId } = taken;
    const run = this.chatRun(token);
    if (!run) return { ok: false, message: 'This turn has ended: nobody can answer now.' };
    if (this.store.lastMessage(chatId)?.text.includes(UNATTENDED_MARK))
      return { ok: false, message: 'Nobody is watching this scheduled run. Decide yourself, and say in the summary what you assumed.' };
    if (this.store.waitingCards(chatId).length >= MAX_OPEN_CARDS)
      return { ok: false, message: 'Other cards of this chat already wait for the person.' };
    const input = { questions };
    const card = this.addCard(run, chatId, { toolName: STANDS_FOR.ask_question, input, callKey: '', message: '' });
    this.emit(chatId, 'assistant.message', {
      messageId: this.randomUUID(),
      content: [{ type: 'tool_use', id: card.id, name: card.toolName, input }],
    });
    this.emit(chatId, 'request.opened', { requestId: card.id, kind: 'question', toolUseId: card.id, questions });
    await this.stopForCard(run);
    return { ok: true };
  }

  /** propose_plan of the chat run of `token`: the plan card, as madison-agentd opens it for ExitPlanMode; the run is parked as for a question. */
  async proposePlan(token: string, plan: string): Promise<ShownVerdict> {
    const taken = await this.cardOf(token, true);
    if (!taken.ok) return taken;
    const { chatId } = taken;
    const run = this.chatRun(token);
    if (!run) return { ok: false, message: 'This turn has ended: nobody can answer now.' };
    if (!this.store.planMode(chatId))
      return {
        ok: false,
        message: 'This chat is not in plan mode, so there is nothing to approve. Do the task, or write the plan as text.',
      };
    if (this.store.lastMessage(chatId)?.text.includes(UNATTENDED_MARK))
      return {
        ok: false,
        message: 'Nobody is watching this scheduled run. Write the plan in the summary; staff can approve it in the chat.',
      };
    if (this.store.waitingCards(chatId).length >= MAX_OPEN_CARDS)
      return { ok: false, message: 'Other cards of this chat already wait for the person.' };
    const input = { plan };
    const card = this.addCard(run, chatId, { toolName: STANDS_FOR.propose_plan, input, callKey: '', message: '' });
    this.emit(chatId, 'assistant.message', {
      messageId: this.randomUUID(),
      content: [{ type: 'tool_use', id: card.id, name: card.toolName, input }],
    });
    this.emit(chatId, 'request.opened', { requestId: card.id, kind: 'plan', toolUseId: card.id, plan });
    await this.stopForCard(run);
    return { ok: true };
  }

  /**
   * publish_report of the chat run of `token`: the report's row first (its page and its link read it), then the chat's events, as
   * madison-agentd's. A run that ends while the row is written still shows the report: it is published.
   */
  async publishReport(token: string, report: Report): Promise<ReportVerdict> {
    const save = this.deps.saveReport;
    if (!save) return { ok: false, message: 'Reports are not set up here.' };
    const card = await this.cardOf(token);
    if (!card.ok) return card;
    let saved: { reportId: string; revision: number } | null;
    try {
      saved = await withDeadline(this.deps.saveReportMs ?? SAVE_REPORT_MS, 'saving the report', () =>
        save(this.workspaceId, card.chatId, report),
      );
    } catch (error) {
      const { text } = reportError({
        where: `workspace ${this.workspaceId}: chat ${card.chatId}: publish_report`,
        error,
        text: 'Madison could not save the report. Try once more; if it fails again, give the report as text.',
        log: this.log,
      });
      return { ok: false, message: text };
    }
    if (!saved) return report.reportId ? { ok: false, unknown: true } : { ok: false, message: 'This chat was deleted.' };
    const { title, summary, blocks } = report;
    const head = { title, ...(summary === undefined ? {} : { summary }) };
    this.emitTool(
      card.chatId,
      // The blocks are in the session.report event: once is enough for up to 250 KB.
      {
        name: 'publish_report',
        input: { ...(report.reportId ? { reportId: report.reportId } : {}), ...head },
        answer: publishedText(saved),
      },
      () => this.emit(card.chatId, REPORT_EVENT, { ...saved, ...head, blocks }),
    );
    return { ok: true, ...saved };
  }

  /** One more chart or card of the run of `token`, counted, once the words that the CLI wrote before it are stored. `parks`: the run waits on it. */
  private async cardOf(token: string, parks = false): Promise<{ ok: true; chatId: string } | { ok: false; message: string }> {
    const ended = { ok: false as const, message: 'This turn has ended, so the chat shows nothing more of it.' };
    const run = this.chatRun(token);
    if (!run || run.scope.kind !== 'chat' || run.stoppedFor) return ended;
    if (run.shown >= MAX_SHOWN)
      return { ok: false, message: `This turn already shows ${MAX_SHOWN} charts and cards, which is the most. Go on in text.` };
    if (this.dayIsFull()) return { ok: false, message: pausedText(dayEnd(this.now())) };
    run.shown += 1;
    let opens = true;
    if (parks) opens = await this.beforeCard(run);
    else await this.textFirst();
    // Stopped, or parked on another call's card, meanwhile.
    if (this.chatRun(token) !== run || run.stoppedFor) return ended;
    if (!opens) return { ok: false, message: ALLOWED_CALL_RUNS };
    return { ok: true, chatId: run.scope.chatId };
  }

  /**
   * A routine, alert or chat tool of the chat run of `token`. It acts for the person whose words the turn follows (`personOfTurn`), never
   * for one that the call names. A change needs the Allow of this exact call on its card, as for a write in Zernio, and acts for the person
   * that the card names, whoever wrote since. None runs in a scheduled run: nobody is there to allow it.
   */
  async runAction(token: string, { name, input }: ActionCall): Promise<ActionVerdict> {
    const run = this.chatRun(token);
    const act = this.deps.runAction;
    if (!run || run.scope.kind !== 'chat' || run.stoppedFor) return { ok: false, text: 'This turn has ended.' };
    if (!act) return { ok: false, text: `${name} is not set up here.` };
    if (run.acting >= MAX_ACTING)
      return { ok: false, text: 'Too many of these calls at the same time. Call again when the others have answered.' };
    if (run.actions >= MAX_ACTIONS)
      return {
        ok: false,
        text: `This turn made ${MAX_ACTIONS} of these calls, which is the most. Say what is left; staff can ask for it in a new message.`,
      };
    run.actions += 1;
    const { chatId } = run.scope;
    const asked = this.store.lastMessage(chatId);
    let staffEmail = this.store.personOfTurn(chatId);
    if (!asked) return { ok: false, text: NOBODY_ASKED };
    const write = (AGENT_WRITE_TOOL_NAMES as readonly string[]).includes(name);
    let approvedBy: string | null = null;
    if (write) {
      if (this.store.planMode(chatId)) return { ok: false, text: PLAN_MODE_REFUSAL };
      if (asked.text.includes(UNATTENDED_MARK))
        return {
          ok: false,
          text: `${name} is not available in a scheduled routine run: nobody is watching to confirm it. Say in the summary what you would change, and staff can ask for it in a chat.`,
        };
      const toolName = `mcp__madison__${name}`;
      const card = this.store.allowed(chatId, callKey(toolName, input));
      const used = await this.useApproval(token, toolName, input);
      if (used === null) return { ok: false, text: ALLOW_NOT_CHECKED };
      if (used) {
        approvedBy = card.by;
        staffEmail = card.actsFor ?? staffEmail;
      } else {
        if (!staffEmail) return { ok: false, text: NOBODY_ASKED };
        const held = await this.hold(token, {
          toolName,
          input,
          message: `Madison wants to ${name.replace('_', ' ')}: staff approve each change Madison makes to routines, alerts and chats.`,
        });
        return held.held
          ? { ok: true, text: 'This call waits for staff on its Allow / Deny card. Stop here: the chat goes on after their answer.' }
          : { ok: false, text: held.reason ?? 'A staff member must allow this call on its card in the chat first.' };
      }
    }
    if (!staffEmail) return { ok: false, text: NOBODY_ASKED };
    const action = { chatId, staffEmail, approvedBy, tool: name, input };
    run.acting += 1;
    try {
      const done = await withDeadline(this.deps.actionMs ?? (name === 'launch_chat' ? LAUNCH_ACTION_MS : ACTION_MS), name, () =>
        act(this.workspaceId, action),
      );
      if (!done.ok) return { ok: false, text: `Madison's app refused ${name}: ${done.message}` };
      const text = actionAnswer(name, done.result);
      if (write) this.emitTool(chatId, { name, input, answer: text });
      return { ok: true, text };
    } catch (error) {
      return {
        ok: false,
        text: reportError({
          where: `workspace ${this.workspaceId}: chat ${chatId}: ${name}`,
          error,
          text: write
            ? `Madison does not know whether the change was made: ${checkHint(name)} before you try again.`
            : 'Madison could not read this. Try once more.',
          log: this.log,
        }).text,
      };
    } finally {
      run.acting -= 1;
    }
  }

  /** A tool call and its result, as madison-agentd stores them; `between` stores what the call itself made. */
  private emitTool(
    chatId: string,
    call: { name: ChatToolName; input: Record<string, unknown>; answer: string },
    between?: () => void,
  ): void {
    const id = this.randomUUID();
    this.emit(chatId, 'assistant.message', {
      messageId: this.randomUUID(),
      content: [{ type: 'tool_use', id, name: `mcp__madison__${call.name}`, input: call.input }],
    });
    between?.();
    this.emit(chatId, 'tool.result', { toolUseId: id, content: call.answer, isError: false });
  }

  /** Holds up to `asked` web searches of the run's budget; how many it got. The cap is read once per run; a failed read: none. */
  async holdSearches(token: string, asked: number): Promise<number> {
    const run = this.chatRun(token);
    if (!run || !(asked > 0)) return 0;
    if (run.searchesLeft === null) {
      const cap = this.deps.limiter.webSearchCap;
      const read = cap ? await cap.call(this.deps.limiter, this.workspaceId).catch(() => 0) : 0;
      // Another request of the run may have read it meanwhile.
      run.searchesLeft ??= Number.isSafeInteger(read) && read > 0 ? read : 0;
    }
    // A few per request, so that parallel requests of one turn (Claude Code sends each WebSearch on its own) share the budget.
    const got = Math.min(asked, run.searchesLeft, SEARCHES_PER_REQUEST);
    run.searchesLeft -= got;
    return got;
  }

  /** Gives back what a request held and did not use, when its run still runs. Unknown use gives back nothing. */
  async releaseSearches(token: string, held: number, used: number | null): Promise<void> {
    const run = this.runOf(token);
    if (!run || run.searchesLeft === null || used === null) return;
    const back = Math.max(0, Math.min(held, held - used));
    if (Number.isSafeInteger(back)) run.searchesLeft += back;
  }

  // ---- The agent's folder: Madison's instructions and skills with the workspace's brain; a chat's edits are staged ----

  /**
   * Before each run: the agent's folder, as self-hosted gives it (brain-copy.ts). A chat gets a fresh writable copy of the brain, with the
   * brain's versions at that moment as its base, and this chat's own staged files on top, so that its run goes on from them and never sees
   * another chat's. Then Madison's defaults go under it, and each file's SHA-256 is taken, to tell what the run changes. When the
   * brain cannot be copied in time, the chat gets its texts only, with the assets read-only: nothing of the run is staged, and the chat and
   * its agent are told. A folder with no instructions ends the run: it never goes on as a plain agent program. Gives whether edits are kept.
   */
  private async buildFolder(run: Run): Promise<boolean> {
    const { container } = run.lane;
    const ms = this.deps.brainCopyMs ?? BRAIN_COPY_MS;
    const { scope } = run;
    const lay = {
      tools: scope.kind === 'chat' ? CHAT_TOOLS : [],
      instructions: INSTRUCTIONS[run.provider],
      // The chat goes on from its history, in a new session.
      homeEmptied: () => {
        this.log(`workspace ${this.workspaceId}: the HOME of run ${run.id} could not be cleaned, so it was emptied`);
        if (scope.kind === 'chat') this.store.retireHome(scope.chatId);
      },
    };
    const edits = this.deps.brainEdits;
    if (scope.kind === 'chat' && edits && run.plan) {
      // Plan mode keeps no edit, but the plan is made on the brain as this chat sees it: with what it staged before.
      try {
        const laid = await withDeadline(ms, 'brain read', async (signal) => {
          const staged = await edits.staged(this.workspaceId, scope.chatId);
          signal.throwIfAborted();
          if (!staged) return false;
          await this.copyBrain(run);
          await overlayStaged(container, staged, signal);
          signal.throwIfAborted();
          await layDefaults(container, { ...lay, kind: 'chat-plan' });
          return true;
        });
        if (laid) return false;
      } catch (err) {
        this.log(`workspace ${this.workspaceId}: the staged brain files are not in the folder of a plan (${(err as Error).message})`);
        this.notice(scope.chatId, "Madison cannot see this chat's unpublished brain edits in this turn.");
      }
    } else if (scope.kind === 'chat' && edits) {
      try {
        run.brainCopied = await withDeadline(ms, 'brain copy', async (signal) => {
          const base = await edits.base(this.workspaceId);
          // Past the deadline the folder is built again below, and the CLI starts in it: nothing of this may still change it, or HOME.
          signal.throwIfAborted();
          await this.copyBrain(run);
          const staged = await edits.staged(this.workspaceId, scope.chatId);
          if (staged) await overlayStaged(container, staged, signal);
          signal.throwIfAborted();
          await layDefaults(container, { ...lay, kind: 'chat' });
          return { base, before: await copyHashes(container), overlaid: new Set(staged?.files.keys() ?? []) };
        });
        // Into plan mode while the folder was made: nothing of this turn is staged.
        if (this.store.planMode(scope.chatId)) run.brainCopied = null;
        return true;
      } catch (err) {
        this.log(
          `workspace ${this.workspaceId}: no writable brain copy (${(err as Error).message}); the chat's edits of this turn are not kept`,
        );
      }
    }
    await withDeadline(ms, 'brain read', async () => {
      await this.copyBrain(run, 'link');
      await layDefaults(container, { ...lay, kind: scope.kind !== 'chat' ? 'job' : run.plan ? 'chat-plan' : 'chat-reads-only' });
    });
    if (scope.kind === 'chat' && edits && !run.plan)
      this.notice(scope.chatId, `${READS_ONLY} If this comes back, the files of the brain are too big to open for changes.`);
    return false;
  }

  /**
   * After a chat's run (done, failed, stopped or parked on a card), while its sandbox still runs: what the run changed in its
   * copy is staged, and the chat's card shows it (`session.staged`, as madison-agentd's). A failure is the chat's notice,
   * never the run's: the edits of this run are then lost, and the ones staged before stay.
   */
  private async stageBrain(run: Run, chatId: string): Promise<void> {
    const edits = this.deps.brainEdits;
    const copied = run.brainCopied;
    run.brainCopied = null;
    const { container } = run.lane;
    if (!edits || !copied || !container.running) return;
    run.stagingNow++;
    try {
      const result = await withDeadline(this.deps.brainCopyMs ?? BRAIN_COPY_MS, 'brain staging', (signal) =>
        this.writes(
          copyHashes(container).then((copy) =>
            edits.stage(this.workspaceId, chatId, { ...copied, copy, read: (path) => readCopyFile(container, path), signal }),
          ),
        ),
      );
      if (result.skipped.length > 0)
        this.log(`workspace ${this.workspaceId}: chat ${chatId}: ${result.skipped.length} changed brain file(s) not staged`);
      if (result.lost) this.notice(chatId, `${BRAIN_NOT_KEPT}${result.files.length > 0 ? ' The card shows what was kept.' : ''}`);
      if (result.notText?.length) this.notice(chatId, notTextLine(result.notText));
      if (result.masterKept) this.notice(chatId, MASTER_KEPT);
      if (result.changed) this.emit(chatId, 'session.staged', { files: cardFiles(result.files), version: result.version ?? null });
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: chat ${chatId}: brain edits not staged (${(err as Error).message})`);
      // It can stop after the set was written and before its card was made. So the card shows what is staged now.
      const card = await this.showStaged(chatId, { changedOnly: true });
      this.notice(
        chatId,
        card
          ? "Madison could not check this turn's brain edits. The card shows what was kept."
          : "Madison could not keep this turn's brain edits. Ask again to make them.",
      );
    } finally {
      run.stagingNow--;
    }
  }

  private dropStagedBrain(chatId: string): void {
    const edits = this.deps.brainEdits;
    if (!edits) return;
    this.deps.waitUntil(
      edits
        .drop(this.workspaceId, chatId)
        .catch((err) => this.log(`workspace ${this.workspaceId}: chat ${chatId}: staged brain files not removed (${(err as Error).name})`)),
    );
  }

  /**
   * The turns of a chat and its last words and steps, oldest first. Of a message only its start: it says whether the turn built the brain.
   * Of a step only its name. The last turn that built is always in it, also with many questions after it.
   */
  private lastOfBuild(chatId: string): ChatLastEvents {
    const turns = this.store.turnsFrom(chatId, '/company-brain');
    const built = turns.find(({ type }) => type === 'turn.completed');
    const ofBuild = built ? this.store.lastEvents(chatId, ['error', 'assistant.message'], 8, built.seq) : [];
    // Apart: a long answer to a later question leaves the error of the build in.
    const errors = this.store.lastEvents(chatId, ['error'], 8);
    // Each step of a turn is one, and each thought too: the one that wrote a file can be far before the end.
    const words = this.store.lastEvents(chatId, ['assistant.message'], 200);
    return [...new Map([...turns, ...ofBuild, ...errors, ...words].map((event) => [event.seq, event])).values()]
      .sort((a, b) => a.seq - b.seq)
      .map(({ type, payload }) => ({
        type,
        payload:
          type === 'user.message'
            ? { text: String(payload.text ?? '') }
            : type === 'assistant.message' && Array.isArray(payload.content)
              ? {
                  content: payload.content.map((block: { type?: unknown; name?: unknown }) =>
                    block?.type === 'tool_use' ? { type: block.type, name: block.name } : block,
                  ),
                }
              : payload,
      }));
  }

  /** The files of the chat's card with their diffs, when the card is of the staged set of `version`; null: it is of another one, or gone. */
  private shownFiles(chatId: string, version: string): StagedBrainFile[] | null {
    const [last] = this.store.lastEvents(chatId, CARD_EVENTS, 1);
    if (last?.type !== 'session.staged' || last.payload.version !== version || !Array.isArray(last.payload.files)) return null;
    return last.payload.files as StagedBrainFile[];
  }

  /**
   * A chat's state for the set-up's Brain step: whether its turn runs or waits on a card, and the files it staged. Once it is idle they
   * are the files of the chat's card (`diffs`), so a person reads here what they publish. Else, and when the card cannot be read, only the paths.
   */
  async brainRun(chatId: string): Promise<
    ChatAnswer<{
      status: 'queued' | 'running' | 'waiting' | 'idle';
      staged: StagedBrainFile[];
      version: string | null;
      diffs: boolean;
      last: ChatLastEvents;
    }>
  > {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    const known = this.store.chat(chatId);
    // A message in the line is a turn that comes; `queued` is a chat with no message yet.
    // So is one whose card is answered, which waits for a place.
    const goesOn = this.hasTurn(chatId) || this.store.unresumed().some((card) => card.chatId === chatId);
    const waits = this.store.waitingCards(chatId).length > 0;
    const status = waits && !this.hasTurn(chatId) ? 'waiting' : goesOn ? 'running' : known ? 'idle' : 'queued';
    const edits = this.deps.brainEdits;
    // No bytes are read here: the stored card has the diffs.
    const { files, version } = edits && known ? await edits.paths(this.workspaceId, chatId) : { files: [], version: null };
    let shown: StagedBrainFile[] | null = null;
    if (status === 'idle' && version !== null && files.length > 0) {
      shown = this.shownFiles(chatId, version);
      if (!shown) {
        // The card was not made, or went with an edited message. It is made now, and stored for the next look.
        await withDeadline(STEP_CARD_MS, 'staged card', () => this.showStaged(chatId, { changedOnly: true })).catch(() => false);
        shown = this.shownFiles(chatId, version);
      }
    }
    // What it said last, and how its turn ended: the app reads there why a build that is over has no file (chat/run-end.ts).
    const last = known && status === 'idle' ? this.lastOfBuild(chatId) : [];
    const staged = shown ?? files.map((file) => ({ ...file, additions: 0, deletions: 0, diff: '' }));
    return { ok: true, status, staged, version, diffs: shown !== null, last };
  }

  /** The chat's card gets what is staged now. `changedOnly`: not when the card has that set already. Whether it was sent. */
  private async showStaged(chatId: string, { changedOnly = false } = {}): Promise<boolean> {
    const edits = this.deps.brainEdits;
    if (!edits) return false;
    try {
      const { files, version } = await withDeadline(this.deps.brainCopyMs ?? BRAIN_COPY_MS, 'staged card', () =>
        edits.card(this.workspaceId, chatId),
      );
      const [last] = changedOnly ? this.store.lastEvents(chatId, CARD_EVENTS, 1) : [];
      const shown = last?.type === 'session.staged' ? (last.payload.version ?? null) : null;
      if (this.closed || (changedOnly && shown === version)) return false;
      this.emit(chatId, 'session.staged', { files: cardFiles(files), version });
      return true;
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: chat ${chatId}: the staged card was not read (${(err as Error).message})`);
      return false;
    }
  }

  /**
   * What a chat staged, for the app's publish (it holds the brain store, with the workspace's storage caps), with the version
   * of the set. Refused while the chat's turn runs, as madison-agentd refuses it: a half-written edit is never published.
   * `shown`: the version that the person decides on. When the set has another one now, the card gets the set as it is.
   */
  async stagedBrain(
    chatId: string,
    shown?: string | null,
  ): Promise<
    ChatAnswer<{
      entries: Array<{ path: string; status: 'added' | 'modified' | 'deleted'; base: string | null }>;
      files: Array<[string, Uint8Array]>;
      version: string | null;
      missing: string[];
    }>
  > {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    if (this.runsIn(chatId)) return refused(409, 'Madison is still working in this chat. Decide once it has answered.');
    const edits = this.deps.brainEdits;
    const staged = edits ? await edits.staged(this.workspaceId, chatId) : null;
    const missing = staged?.missing ?? [];
    if (!staged || (staged.entries.length === 0 && missing.length === 0)) {
      // Decided in another tab: this one's card is empty now too.
      if (shown !== undefined) this.emit(chatId, 'session.staged', { files: [], version: null });
      return refused(404, 'This chat has no staged brain files.');
    }
    const version = staged.version ?? null;
    if (shown !== undefined && shown !== version) await this.showStaged(chatId);
    return { ok: true, entries: staged.entries, files: [...staged.files], version, missing };
  }

  /**
   * The person's decision, after the app published (approve) or not (reject): the staged set that the person saw goes, and
   * the chat says so (`session.committed` or `session.discarded`, as madison-agentd's). A set that a turn staged again
   * meanwhile stays, less what the brain now has as staged (published).
   * While a turn of the chat runs (it started after the app read the set), nothing is changed in R2 here: the turn's own
   * staging leaves out what the brain now has, so an Approve only tells the chat; a Reject is refused until the turn ends.
   */
  async stagedBrainDecided(
    chatId: string,
    decision: { decision: 'approve' | 'reject'; userEmail: string; id?: string | null; version?: string | null; files: string[] },
  ): Promise<ChatAnswer> {
    if (!PLAIN_ID.test(chatId)) return refused(400, 'Not a chat id.');
    const running = this.runsIn(chatId);
    if (running && decision.decision === 'reject')
      return refused(409, 'Madison is still working in this chat. Decide once it has answered.');
    const edits = this.deps.brainEdits;
    // The turn's staging may not run (no copy, a stopped sandbox) or may read the brain before the publish: once it ends,
    // what the brain now has leaves the set.
    if (running && decision.decision === 'approve') this.publishedInTurn.add(chatId);
    let stays = false;
    if (edits && !running) {
      const dropped = await edits.drop(this.workspaceId, chatId, decision.version ?? undefined);
      stays = !dropped && decision.decision === 'approve';
      if (stays) await edits.prune(this.workspaceId, chatId);
    }
    const files = decision.files.slice(0, 1000).map((path) => String(path));
    // The cloud's publish is a version of the workspace's brain, not a git commit: no sha (the card says "to the brain").
    if (decision.decision === 'approve')
      this.emit(chatId, 'session.committed', {
        sha: null,
        version: decision.id ?? null,
        files,
        pushed: true,
        approvedBy: decision.userEmail,
      });
    else this.emit(chatId, 'session.discarded', { files, discardedBy: decision.userEmail });
    // The event of the decision empties the card. Not waited for: the decision is done, and the read of a big set takes long.
    if (stays) this.deps.waitUntil(this.showStaged(chatId));
    return { ok: true };
  }

  private async pruneAfterTurn(chatId: string): Promise<void> {
    const edits = this.deps.brainEdits;
    if (!edits) return;
    // Again while an Approve came in during the prune's own reads (its publish may have landed after them); a few times at
    // most, each within the staging's deadline: the chat counts as running until this ends. A flag still set after them
    // waits for the chat's next turn to end.
    let pruned = false;
    for (let round = 0; round < 3 && this.publishedInTurn.delete(chatId); round++) {
      pruned = true;
      try {
        await withDeadline(this.deps.brainCopyMs ?? BRAIN_COPY_MS, 'brain prune', async (signal) =>
          edits.prune(this.workspaceId, chatId, signal),
        );
      } catch (err) {
        this.log(`workspace ${this.workspaceId}: chat ${chatId}: published brain files not pruned (${(err as Error).message})`);
        break;
      }
    }
    if (pruned) await this.showStaged(chatId);
  }

  // ---- Staged ad changes: the ones a chat staged, listed and decided with the workspace's Zernio key ----

  /**
   * From the outbound hook: Zernio's answer to a staging write of the run that holds `token` named this change. `source`: the login or
   * key of that write. Kept for that run's chat only (a job stages nothing). The run may have just ended its CLI: the answer was read as it ended.
   */
  async noteStagedChange(token: string, changeId: string, source: ZernioSource | null = null): Promise<boolean> {
    const run = this.runOf(token);
    if (!run || run.scope.kind !== 'chat' || !STAGED_CHANGE_ID.test(changeId)) return false;
    this.store.addAdChange(run.scope.chatId, changeId, this.now(), source);
    return true;
  }

  /**
   * The staged changes of a chat that nobody decided yet, with their before and after: Zernio's answer as it came. `alsoIn`: by change, the
   * other chats that staged an open one for the same campaign.
   */
  async adChanges(chatId: string): Promise<ZernioReply> {
    if (!PLAIN_ID.test(chatId)) return zernioRefusal(400, 'Not a chat id.');
    const ids = this.store.adChangeIds(chatId);
    if (ids.length === 0) return { status: 200, body: { changes: [] } };
    const client = await this.zernio();
    if ('status' in client) return client;
    try {
      const { open = [], ...reply } = await client.listStaged(ids);
      const changes = (reply.body as { changes?: unknown } | null)?.changes;
      if (reply.status !== 200 || !Array.isArray(changes) || changes.length === 0) return reply;
      return { status: 200, body: { changes, alsoIn: await this.chatsOnSameCampaign(chatId, ids, changes, new Set(open), client) } };
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the staged ad changes were not read (${(err as Error).name})`);
      return zernioRefusal(502, 'Zernio did not answer. Try again.');
    }
  }

  /**
   * By change, the other chats that staged an open one for its campaign, as far as it is read: the campaigns of a staged change never change,
   * so each one is read once, a few at a time. A list waits a moment for that at most. The read goes on, and the next list has it.
   */
  private async chatsOnSameCampaign(
    chatId: string,
    own: readonly string[],
    changes: unknown[],
    open: ReadonlySet<string>,
    client: AdChangesClient,
  ): Promise<Record<string, string[]>> {
    const others = this.store
      .adChangesOfOthers(chatId, this.now() - OTHERS_MS)
      .filter(({ changeId }) => open.has(changeId) && !own.includes(changeId));
    const missing = new Set(others.map(({ changeId }) => changeId).filter((id) => !this.campaignsOf.has(id)));
    for (const id of this.campaignsFailed) if (!missing.has(id)) this.campaignsFailed.delete(id);
    const unread = [...[...missing].filter((id) => !this.campaignsFailed.has(id)), ...this.campaignsFailed];
    if (unread.length > 0 && !this.readingCampaigns && this.now() >= this.campaignsAgainAt)
      this.readingCampaigns = this.readCampaigns(unread.slice(0, OTHERS_AT_ONCE), client).finally(() => (this.readingCampaigns = null));
    if (unread.length > 0 && this.readingCampaigns)
      await withDeadline(this.deps.othersWaitMs ?? OTHERS_WAIT_MS, 'the ad changes of other chats', () => this.readingCampaigns!).catch(
        () => {},
      );
    const alsoIn: Record<string, string[]> = {};
    for (const change of changes as ({ id?: unknown; campaignIds?: unknown } | null)[]) {
      const campaigns = Array.isArray(change?.campaignIds) ? change.campaignIds : [];
      const chats = others.filter((other) => this.campaignsOf.get(other.changeId)?.some((id) => campaigns.includes(id)));
      if (chats.length > 0) alsoIn[String(change!.id)] = [...new Set(chats.map((other) => other.chatId))];
    }
    return alsoIn;
  }

  /** One change after the other, so that a small Zernio plan keeps its requests for the chats. Never throws. */
  private async readCampaigns(ids: string[], client: AdChangesClient): Promise<void> {
    const failed: string[] = [];
    try {
      for (const id of ids) {
        // It counts as failed until it is there, also when the read throws. A new entry goes to the end.
        this.campaignsFailed.delete(id);
        this.campaignsFailed.add(id);
        const campaigns = await client.campaignsOf(id);
        if (!campaigns) {
          failed.push(id);
          continue;
        }
        this.campaignsFailed.delete(id);
        if (this.campaignsOf.size >= MAX_CAMPAIGNS_KEPT) this.campaignsOf.clear();
        this.campaignsOf.set(id, campaigns);
      }
      if (failed.length > 0) throw new Error(`Zernio did not give ${failed.join(', ')}`);
    } catch (err) {
      this.campaignsAgainAt = this.now() + OTHERS_RETRY_MS;
      this.log(`workspace ${this.workspaceId}: the campaigns of other staged ad changes were not read (${(err as Error).message})`);
    }
  }

  /**
   * Staff's decision on a change of this chat: approve writes it to the ad network, reject discards it. Only a person who may approve
   * (the app checked it and says so with `owner`; it is checked again here for `userId`), and only a change this chat staged.
   */
  async decideAdChange(input: {
    chatId: string;
    changeId: string;
    decision: 'approve' | 'reject';
    owner: boolean;
    /** Not from an app of before the access levels, which let only an owner decide. */
    userId?: string;
    /** The `version` of the change that the person saw: an approve is refused when it has another one now. */
    seen?: string | null;
  }): Promise<ZernioReply & { asked: boolean; change?: unknown; changeStatus?: string }> {
    const { chatId, changeId, decision, owner, userId, seen } = input;
    const notAsked = (reply: ZernioReply) => ({ ...reply, asked: false });
    if (owner !== true) return notAsked(zernioRefusal(403, NO_APPROVAL));
    if (!PLAIN_ID.test(chatId) || !STAGED_CHANGE_ID.test(changeId) || (decision !== 'approve' && decision !== 'reject'))
      return notAsked(zernioRefusal(400, 'Not a chat, a change or a decision.'));
    const staged = this.store.adChange(chatId, changeId);
    if (!staged) return notAsked(zernioRefusal(404, 'This chat staged no such ad change.'));
    if (this.adBatches.isOnItsWay(changeId)) return notAsked(ON_ITS_WAY);
    const stopped = (userId === undefined ? null : await this.notAnApprover(userId)) ?? (await this.notActive());
    if (stopped) return notAsked(stopped);
    const access = await this.zernioAccess();
    if ('status' in access) return notAsked(access);
    // A discard writes nothing to an ad network, so it is the way to clear such a change.
    if (decision === 'approve' && !stagedWith(staged, access.source, this.deps.sameZernio))
      return notAsked(zernioRefusal(409, `Not confirmed. ${CONNECTED_AGAIN}`));
    const client = this.zernioClient(access.secret);
    this.readWaits();
    let reply: ZernioReply;
    let isOut = false;
    let refusal: ZernioReply | null = null;
    try {
      // Again right before the confirm goes out: it can wait for another one, and the level, the workspace or the change can be another one by then.
      reply = await client.decide(changeId, decision, typeof seen === 'string' ? seen : null, async () => {
        refusal = (userId === undefined ? null : await this.notAnApprover(userId)) ?? (await this.notActive());
        if (!refusal && this.adBatches.isOnItsWay(changeId)) refusal = ON_ITS_WAY;
        if (refusal) return refusal;
        this.confirming.add(changeId);
        isOut = true;
        return null;
      });
    } catch (err) {
      // Asked all the same: an approve that timed out may have reached the ad network.
      this.log(`workspace ${this.workspaceId}: ad change ${changeId} of chat ${chatId}: ${decision} failed (${(err as Error).name})`);
      return { ...zernioRefusal(502, 'Zernio did not answer. Read the change again before you decide it again.'), asked: true };
    } finally {
      // Only the call that went out: a second one can give up while the first is still on its way.
      if (isOut) this.confirming.delete(changeId);
      // A change that was confirmed again has no wait of before.
      this.keepWaits();
    }
    this.log(`workspace ${this.workspaceId}: ad change ${changeId} of chat ${chatId}: ${decision} -> ${reply.status}`);
    if (reply.status >= 200 && reply.status < 300) this.store.adChangeDecided(changeId);
    // Refused right before it went out: Zernio got nothing.
    return { ...reply, asked: refusal === null };
  }

  /**
   * How confirms stand that had not ended when the app last asked. Reads only, also in a workspace that staff suspended. A change of another
   * Zernio workspace than the one of now is not asked for: that one does not know it.
   */
  async adChangeResults(
    confirms: { chatId: string; changeId: string; jobId?: string | null; batchId?: string | null }[],
  ): Promise<{ results: unknown[] }> {
    const asked = confirms.slice(0, MAX_CONFIRMS);
    this.readWaits();
    // What Madison still holds, or read before, she knows also with no Zernio to ask.
    const results = await this.adBatches.results(this.ownConfirms(asked));
    const known = new Set(results.map(({ changeId }) => changeId));
    const left = asked.filter(({ changeId }) => !known.has(changeId));
    const access = left.length > 0 ? await this.zernioAccess() : null;
    if (access && !('status' in access)) {
      const own = left.filter(({ chatId, changeId }) => this.isStagedWith(access.source, chatId, changeId));
      if (own.length > 0)
        results.push(...(await this.zernioClient(access.secret).results(own.map(({ changeId, jobId }) => ({ changeId, jobId })))));
    }
    this.keepWaits();
    return { results };
  }

  private ownConfirms<T extends { chatId: string; changeId: string }>(confirms: T[]): T[] {
    return confirms.filter(
      ({ chatId, changeId }) => PLAIN_ID.test(chatId) && STAGED_CHANGE_ID.test(changeId) && this.store.adChange(chatId, changeId) !== null,
    );
  }

  /** Whether this chat staged the change in the Zernio workspace of `source`. */
  private isStagedWith(source: ZernioSource | null, chatId: string, changeId: string): boolean {
    const staged = PLAIN_ID.test(chatId) && STAGED_CHANGE_ID.test(changeId) ? this.store.adChange(chatId, changeId) : null;
    return staged !== null && stagedWith(staged, source, this.deps.sameZernio);
  }

  /** A refusal when this person may not approve ad changes now. */
  private async notAnApprover(userId: string): Promise<ZernioReply | null> {
    try {
      return (await this.mayApprove(userId)) ? null : zernioRefusal(403, NO_APPROVAL);
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: not read whether a person may approve (${(err as Error).name})`);
      return zernioRefusal(503, 'Madison could not check your access. Try again in a minute.');
    }
  }

  private async mayApprove(userId: string): Promise<boolean> {
    const { rightsOf } = this.deps;
    if (!rightsOf) return true;
    return withDeadline(
      this.deps.checkMs ?? ROLE_MS,
      'the check of who approves',
      async () => (await rightsOf(this.workspaceId, { userId }))?.approve ?? false,
    );
  }

  /** A refusal in a workspace that staff suspended. The list of the changes stays open, as the rest of its data. */
  private async notActive(): Promise<ZernioReply | null> {
    try {
      const verdict = await this.mayGoOn();
      return verdict.ok ? null : zernioRefusal(403, verdict.message);
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: not read whether it is active (${(err as Error).name})`);
      return zernioRefusal(503, 'Madison could not check this workspace. Try again in a minute.');
    }
  }

  // ---- Several ad changes that a person confirmed with one click (ad-change-batches.ts of the agent service) ----

  /**
   * Compares them with what the person saw, and keeps them. It sends nothing: the app writes down who confirmed what, and then calls `startAdChanges`.
   * The same rules as for one (`decideAdChange`).
   */
  async prepareAdChanges(click: {
    chatId: string;
    userId: string;
    owner: boolean;
    changes: { changeId: string; seen: string }[];
  }): Promise<{ refusal: ZernioReply } | { prepared: unknown }> {
    const { chatId, userId, owner, changes } = click;
    if (owner !== true || typeof userId !== 'string' || !userId) return { refusal: zernioRefusal(403, NO_APPROVAL) };
    const isOne = ({ changeId, seen }: { changeId: string; seen: string }) => STAGED_CHANGE_ID.test(changeId) && typeof seen === 'string';
    if (!PLAIN_ID.test(chatId) || !Array.isArray(changes) || changes.length > MAX_CONFIRMS || !changes.every(isOne))
      return { refusal: zernioRefusal(400, 'Not a chat, a change or a decision.') };
    const stopped = (await this.notAnApprover(userId)) ?? (await this.notActive());
    if (stopped) return { refusal: stopped };
    const access = await this.zernioAccess();
    if ('status' in access) return { refusal: access };
    const refused: { changeId: string; status: number; body: unknown }[] = [];
    const own = changes.filter(({ changeId }) => {
      const reply = !this.store.adChange(chatId, changeId)
        ? zernioRefusal(404, 'This chat staged no such ad change.')
        : this.isStagedWith(access.source, chatId, changeId)
          ? null
          : zernioRefusal(409, `Not confirmed. ${CONNECTED_AGAIN}`);
      if (reply) refused.push({ changeId, ...reply });
      return !reply;
    });
    // All of `own` are of this source.
    const prepared = await this.adBatches.prepare({ changes: own, chatId, by: userId, zernio: JSON.stringify(access.source) });
    return { prepared: prepared.oneByOne ? prepared : { ...prepared, refused: [...refused, ...prepared.refused] } };
  }

  async startAdChanges(batchId: string): Promise<boolean> {
    if (!this.adBatches.start(String(batchId))) return false;
    // The alarm goes on with them if this object stops now.
    await this.scheduleAlarm();
    this.sendAdChanges();
    return true;
  }

  stopAdChanges(confirms: { chatId: string; changeId: string; batchId: string }[]): string[] {
    return this.adBatches.stop(this.ownConfirms(confirms.slice(0, MAX_CONFIRMS)));
  }

  /** Looks at all that is due, one look at a time. Nobody waits for it. */
  private sendAdChanges(): void {
    const at = this.adBatches.nextAt();
    if (this.closed || this.sending || at === null || at > this.now()) return;
    this.readWaits();
    this.sending = this.adBatches.run().finally(() => {
      this.sending = null;
      if (this.closed) return;
      this.keepWaits();
      void this.keepWatch();
    });
    this.deps.waitUntil(this.writes(this.sending));
  }

  /**
   * The client of now for the changes of one click; null when Zernio is not connected, or is another workspace than theirs. It goes by the source
   * that is kept with the click: the chat can be deleted for good while Zernio still makes its ads, and the next ads of their ad account wait for
   * the end of those. Such a chat only reads: `mayConfirm` asks for its record.
   */
  private async clientFor({ zernio }: { zernio: string | null }): Promise<AdChangesClient | null> {
    if (this.closed || !zernio) return null;
    const access = await this.zernioAccess();
    if ('status' in access || !access.source) return null;
    const theirs = JSON.parse(zernio) as ZernioSource | null;
    return theirs && this.deps.sameZernio?.(theirs, access.source) ? this.zernioClient(access.secret) : null;
  }

  /** Asked before each call to Zernio: the person can have left or have another level, and Zernio can be connected again, since the click. */
  private async mayConfirm({ chatId, by, ids }: Parameters<MayGo>[0]): ReturnType<MayGo> {
    if (this.closed) return 'later';
    const stopped = await this.notActive();
    if (stopped) return stopped.status === 503 ? 'later' : { why: (stopped.body as { error: string }).error };
    try {
      if (!by || !this.deps.rightsOf || !(await this.mayApprove(by)))
        return { why: 'The person who confirmed it may not approve ad changes any more, so it was not sent.' };
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: who confirmed ad changes was not read (${(err as Error).name})`);
      return 'later';
    }
    const access = await this.zernioAccess();
    if ('status' in access) return 'later';
    return (chatId !== null && ids.every((id) => this.isStagedWith(access.source, chatId, id))) || { why: CONNECTED_AGAIN };
  }

  /** The object sleeps between two looks of a person: a Zernio that gives no answer is not asked more often for that. */
  private readWaits(): void {
    if (this.areWaitsRead) return;
    this.areWaitsRead = true;
    try {
      restoreWaits(this.confirmResults, this.store.meta(RESULT_WAITS));
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the waits for the results of ad changes were not read (${(err as Error).name})`);
    }
  }

  /** Never throws: the answer of a confirm that was sent counts more than a wait. */
  private keepWaits(): void {
    try {
      const waits = savedWaits(this.confirmResults);
      if (waits !== this.store.meta(RESULT_WAITS)) this.store.setMeta(RESULT_WAITS, waits);
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the waits for the results of ad changes were not kept (${(err as Error).name})`);
    }
  }

  /** Zernio's ad changes API with the workspace's own key, or why not. */
  private async zernio(): Promise<AdChangesClient | ZernioReply> {
    const access = await this.zernioAccess();
    return 'status' in access ? access : this.zernioClient(access.secret);
  }

  /** The workspace's own key or token, with what it came from, or why there is none. */
  private async zernioAccess(): Promise<{ secret: string; source: ZernioSource | null } | ZernioReply> {
    let access: ZernioAccess | null = null;
    try {
      access = (await this.deps.zernioAccess?.(this.workspaceId)) ?? null;
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the Zernio key was not read (${(err as Error).name})`);
      return zernioRefusal(503, "Madison could not read this workspace's Zernio connection. Try again.");
    }
    if (!access?.secret) return zernioRefusal(503, 'Zernio is not connected for this workspace. Connect it in Settings.');
    return { secret: access.secret, source: access.source };
  }

  private zernioClient(secret: string): AdChangesClient {
    return (
      this.deps.adChanges ??
      ((apiKey: string) =>
        adChangesClient({
          apiKey,
          api: this.deps.zernioApi ?? 'v2',
          known: this.knownIds,
          turn: this.confirmTurn,
          memory: this.confirmResults,
        }))
    )(secret);
  }

  // ---- Cards ----

  /** The chats whose cards are all answered go on, the oldest first, while there is a sandbox and a place for them. */
  private resumeNext(): void {
    while (!this.closed && this.chatLanes.some((lane) => !lane.run && !lane.stuck)) {
      const chatId = this.nextToResume();
      // The caps had no room beside the runs that go: the end of one of them asks again.
      if (!chatId || (this.lanes.some((lane) => lane.run) && (this.full || this.noPlace()))) return;
      this.startChatRun(chatId, null, [], this.takeAnswers(chatId));
    }
  }

  /** A card of this chat was answered. With its last one the chat goes on, or it waits for a place: then it does not wait for a person any more. */
  private goOnFrom(chatId: string): void {
    this.resumeNext();
    if (!this.hasTurn(chatId) && this.store.waitingCards(chatId).length === 0) this.emit(chatId, 'session.status', { status: 'queued' });
  }

  /** The answers of this chat that no run had yet, for its next run (`carry`); the ids of their cards. */
  private takeAnswers(chatId: string): string[] {
    const answered = this.store.unresumed().filter((card) => card.chatId === chatId);
    if (answered.length === 0) return [];
    const plan = this.store.planMode(chatId);
    this.store.setCarry(chatId, answered.map((card) => resumePrompt(card, plan)).join('\n'), answered.map(answerOf).join('\n'));
    this.store.renewApprovals(chatId, this.now());
    this.store.markResumed(chatId);
    return answered.map((card) => card.id);
  }

  /** The oldest chat whose cards are all answered, and which did not go on from them yet. Not one in the line: its message takes them. */
  private nextToResume(): string | null {
    return (
      this.store.unresumed().find(({ chatId }) => this.store.waitingCards(chatId).length === 0 && !this.hasTurn(chatId))?.chatId ?? null
    );
  }

  /** The alarm: cards past their time close, and old Allows are dropped. While a run goes it also comes to keep watch. */
  async alarm(): Promise<void> {
    if (this.closed) return;
    // What hangs is never let go by itself, and an open page keeps the object from being put away. It starts afresh: the
    // constructor then tells the chat, and stops the sandbox.
    const hung = this.lanes.find((lane) => lane.run && this.hangs(lane.run))?.run;
    if (hung) {
      this.log(`workspace ${this.workspaceId}: run ${hung.id} hangs; the object starts afresh`);
      await this.restart('a run hangs');
      return;
    }
    if (this.lanes.some((lane) => lane.run)) this.noteMark(WATCHED_AT, String(this.now()));
    let failed = true;
    try {
      for (const lane of this.lanes) lane.retry();
      this.expireCards();
      this.store.pruneApprovals(this.now() - APPROVAL_MS);
      // Room can come back without the end of a run (a new day, a cap that staff raised): the limiter is asked again now and then.
      if (this.now() - this.lookedAt >= LOOK_AGAIN_MS) {
        this.lookedAt = this.now();
        this.full = false;
        this.places = null;
      }
      // What waited before a restart goes on here (the constructor sets the alarm for it).
      this.goOn();
      // Not waited for: a storage that does not answer must hold neither the alarm nor a chat.
      this.deps.waitUntil(this.writes(this.deleteHomes()));
      this.sendAdChanges();
      failed = false;
    } finally {
      // After an error a card can still be past its end: not again at once, and again.
      await this.scheduleAlarm(failed ? WATCH_MS : 0);
    }
  }

  private expireCards(): void {
    const chats = new Set<string>();
    for (const card of this.store.waitingCards()) {
      if (card.expiresAt > this.now()) continue;
      if (!this.store.closeCard(card.id, 'expired', null, null)) continue;
      chats.add(card.chatId);
      this.store.setCarry(card.chatId, NOT_ANSWERED);
      if (isQuestion(card) || isPlan(card)) {
        this.closeAsked(card, { cancelled: true, reason: 'expired' }, null, null);
        const what = isPlan(card) ? 'plan' : 'question';
        this.notice(card.chatId, `Nobody answered Madison's ${what} in time, so the turn stopped. Write in the chat to go on.`);
        continue;
      }
      this.emit(card.chatId, 'request.resolved', {
        requestId: card.id,
        resolution: { kind: 'permission', decision: 'deny', message: 'Nobody answered in time.' },
        resolvedBy: null,
      });
      this.notice(
        card.chatId,
        `Nobody answered the card for ${shortTool(card.toolName)} in time, so it did not run. Ask again in the chat.`,
      );
    }
    // A chat whose cards all expired has no turn that will go on: it is idle again. One with an answered card goes on.
    const answered = new Set(this.store.unresumed().map((card) => card.chatId));
    for (const chatId of chats)
      if (this.store.waitingCards(chatId).length === 0 && !answered.has(chatId) && !this.runsIn(chatId)) this.closeTurn(chatId, 'error');
  }

  /** True for a run that goes on from a card, while the chat still carries the answers. */
  private keepsAnswer(run: Run): boolean {
    return run.resumed && run.scope.kind === 'chat' && this.store.carry(run.scope.chatId)?.answered === true;
  }

  /** True while the chat's saved session does not know of an allowed call that was let through. */
  private callSent(run: Run): boolean {
    return run.scope.kind === 'chat' && this.store.carry(run.scope.chatId)?.sent === true;
  }

  /** True while a run of this chat is going. */
  private runsIn(chatId: string): boolean {
    return this.runInChat(chatId) !== null;
  }

  /**
   * The object has one alarm: it is set for the earliest of what it is for.
   * - A card that waits: its end.
   * - A run that goes: soon, again and again. Nobody may be there: the person closed the tab, and the agent works on something
   *   quiet, so no request comes in. An alarm is one, so the object is not put away. (Cloudflare says that open work holds it too,
   *   each piece for 15 minutes at most; the local runtime puts it away after two.) If the object is lost all the same (a restart
   *   of the platform, a deploy), its next alarm starts it again, and the constructor tells the chat that its turn stopped;
   *   without it nobody would hear that until somebody opens the chat.
   * - A sandbox that a restart or a failed stop left: every WATCH_MS too, so that it is stopped in the end.
   * - A chat whose cards are answered, and which could not go on yet: at once.
   * - A message that waits in the line, with no run whose end moves it.
   * - A chat's old saved copy that must be removed from the storage.
   * - Ad changes that an owner confirmed together, while Madison sends them.
   * With none of them, none is set: an idle object sleeps, and costs nothing.
   */
  private keepWatch(): Promise<void> {
    return this.scheduleAlarm().catch((err) => this.log(`workspace: alarm not set: ${(err as Error).message}`));
  }

  private async scheduleAlarm(earliest = 0): Promise<void> {
    // Its storage goes, and an alarm with it.
    if (this.closed) return;
    const now = this.now();
    const times = this.store.waitingCards().map((card) => card.expiresAt);
    if (this.lanes.some((lane) => lane.run || lane.restarting)) times.push(now + WATCH_MS);
    else if (this.nextToResume()) times.push(now);
    // It goes on by itself; if that failed, again a little later.
    else if (this.store.line().length > 0) times.push(now + WATCH_MS);
    const homeDelete = this.store.nextHomeDelete();
    if (homeDelete !== null) times.push(homeDelete);
    // While they are sent, the end of that sets the time.
    const sendAt = this.sending ? now + WATCH_MS : this.adBatches.nextAt();
    if (sendAt !== null) times.push(sendAt);
    if (times.length > 0) await this.deps.setAlarm(Math.max(Math.min(...times), now + earliest));
  }

  /**
   * True for a run that goes on after any run has ended: its time cap, with all that goes around it (the check of the limits, the
   * stops, the set-up, the copies, a second read of the brain, and the prunes after it). Something in it hangs.
   */
  private hangs(run: Run): boolean {
    const own = run.scope.kind === 'job' ? (this.deps.jobMaxMs ?? JOB_MAX_MS) : (this.deps.turnMaxMs ?? TURN_MAX_MS);
    return this.now() > run.startedAt + (run.deadline?.ms ?? own) + HANG_SLACK_MS;
  }

  // ---- Helpers ----

  /** The provider of new chats and of jobs, as last read (configure, or the model choice). */
  private provider(): Provider {
    const p = this.store.meta('provider');
    return PROVIDERS.includes(p as Provider) ? (p as Provider) : 'claude';
  }

  /**
   * The workspace's model choice, read now (deps.modelChoice) and kept as the provider and model of the runs that start
   * from here. A choice that cannot be read leaves the last one read: a run never waits on it.
   */
  private async choice(): Promise<Provider> {
    if (this.deps.modelChoice) {
      try {
        const choice = await this.deps.modelChoice(this.workspaceId);
        this.configure({ provider: choice?.provider ?? 'claude', model: choice?.model ?? null });
      } catch (err) {
        if (this.closed) throw new Error(DELETED);
        this.log(`workspace ${this.workspaceId}: the model choice was not read (${(err as Error).name}); the last one stays`);
      }
    }
    return this.provider();
  }

  /** Whether the workspace has a key for `provider` (deps.hasModelKey). Unknown (no reader, a failed read): yes. */
  private async hasKey(provider: Provider): Promise<boolean> {
    if (!this.deps.hasModelKey) return true;
    try {
      return await this.deps.hasModelKey(this.workspaceId, provider);
    } catch (err) {
      this.log(`workspace ${this.workspaceId}: the model key was not read (${(err as Error).name}); the run goes on`);
      return true;
    }
  }

  /** Whether the CLI session of this run holds images that no model has answered on: its own, or those of a turn before (a Stop, a busy model). */
  private imagesUnproven(run: Run, chatId: string): boolean {
    return !run.accepted && (run.imageBytes > 0 || (run.resumes !== null && this.store.imagesUnproven(chatId)));
  }

  /**
   * Whether the model may have refused an image: an error with no answer before it, and not about the key, the account, the model or the
   * provider's state. Its CLI session has the image and would be refused on each later turn, so the chat goes on without both.
   */
  private mayRefuseImages(run: Run, chatId: string, exit: number | null): boolean {
    if (run.refusal || !this.imagesUnproven(run, chatId)) return false;
    return ['other', 'too-long'].includes(modelErrorKind(run.modelError ?? { text: `the CLI ended with ${exit ?? 'no exit code'}` }));
  }

  /** The person's text for a run whose CLI ended with an error: Madison's own refusal, or the kind of the provider's error. */
  private modelFailure(run: Run, exit: number | null): string {
    const signal = run.modelError ?? { text: `the CLI ended with ${exit ?? 'no exit code'}` };
    const kind = run.refusal ? 'other' : modelErrorKind(signal);
    const noKey = run.refusal?.message === noKeyText(run.provider);
    run.failureKind = noKey ? 'no-key' : run.refusal || run.imagesRefused || kind === 'other' ? null : kind;
    if (run.failureKind === 'day') this.noteUsedUp(run, true);
    // No "send it again" as the whole advice when an allowed call was let through: endTurn says to check it first.
    const text =
      run.refusal?.message ??
      (run.imagesRefused
        ? `${IMAGE_REFUSED}${this.callSent(run) ? '' : ' Send your message again, with each image that she still needs.'}`
        : (kind === 'other' || kind === 'request') && this.callSent(run)
          ? NOT_FINISHED
          : modelErrorText({ provider: run.provider, kind, run: run.scope.kind }));
    const aboutKey = run.refusal ? null : keyErrorForLog(run.provider, signal);
    return reportError({
      where: `workspace ${this.workspaceId}: run ${run.id} (${run.provider}${run.refusal ? ', refused by Madison' : ''})`,
      // A provider can repeat a part of the prompt after its reason: the log gets the start only, masked before the cut.
      error: aboutKey ?? { ...signal, text: signal.text && errorForLog(signal.text, MODEL_ERROR_LOG_CHARS) },
      text,
      log: this.log,
    }).text;
  }

  /** Whether the key has used up the Gemini model of this run for today: each chat of the workspace then knows it. */
  private noteUsedUp(run: Run, usedUp: boolean): void {
    const model = run.secondModel ?? run.geminiModel;
    if (model && model in GEMINI_MODEL_NAMES) this.store.setMeta(usedUpKey(model), usedUp ? GOOGLE_DAY.format(this.now()) : null);
  }

  /**
   * The model that an owner can change to when the one of this run is used up for today; null when there is none, also when the other one is
   * used up too. Not after a run that Madison herself took to the second model: the workspace still has the first one.
   */
  private otherModel(run: Run): OtherModel | null {
    if (run.failureKind !== 'day' || run.secondModel || !run.geminiModel || !(run.geminiModel in GEMINI_MODEL_NAMES)) return null;
    const other = Object.entries(GEMINI_MODEL_NAMES).find(([model]) => model !== run.geminiModel);
    if (!other || this.store.meta(usedUpKey(other[0])) === GOOGLE_DAY.format(this.now())) return null;
    const [model, name] = other;
    return { model, name, ...(model === GEMINI_DEFAULT_MODEL ? { isDefault: true } : {}) };
  }

  /** The end of a chat's run, in events: a parked run waits on its card; any other ends its turn. */
  private endTurn(chatId: string, run: Run, status: RunStatus): void {
    if (status === 'parked') {
      // Its card was closed meanwhile (the chat was deleted), with nothing to go on from: the turn is over.
      const card = run.parkedBy ? this.store.card(run.parkedBy) : null;
      const goesOn = card?.status === 'waiting' || this.store.unresumed().some((c) => c.chatId === chatId);
      // Answered meanwhile: it waits for a place, not for a person.
      if (goesOn) this.emit(chatId, 'session.status', { status: this.store.waitingCards(chatId).length > 0 ? 'waiting' : 'queued' });
      else this.closeTurn(chatId, 'interrupted');
      return;
    }
    // Only other runs were in the way: the chat waits for them, and goes on by itself. When they are over already, the next alarm goes on.
    if (run.busy && !run.interrupted) {
      this.store.markAnswered(run.answered);
      if (!run.unchecked) this.full = true;
      if (run.messageSeq === null) this.emit(chatId, 'session.status', { status: 'queued' });
      else {
        // The same for a message: first in the line again, and not counted twice.
        this.store.joinLine(chatId, { seq: run.messageSeq, counted: true, first: true });
        this.showPlaces();
      }
      return;
    }
    // A cap refused the run that goes on from a card, before it started: the answer is not lost.
    const kept = status === 'stopped' && this.keepsAnswer(run) ? ` ${ANSWER_KEPT}` : '';
    if (!run.interrupted && (status === 'failed' || status === 'stopped'))
      this.notice(
        chatId,
        ((status === 'stopped' ? run.stoppedFor && `${run.stoppedFor}${kept}` : run.failure) ??
          (this.callSent(run) ? 'The turn was stopped.' : 'The turn was stopped. Send your message again.')) +
          (this.callSent(run) ? ` ${CALL_SENT}` : ''),
        status === 'failed' ? run.failureKind : null,
        status === 'failed' ? this.otherModel(run) : null,
      );
    const outcome = status === 'done' ? 'success' : run.interrupted ? 'interrupted' : 'error';
    this.closeTurn(chatId, outcome, { didNothing: outcome === 'error' && !run.called && !this.carries(chatId) });
  }

  /** The chat holds something of an earlier turn that a new session would lose: an answer on a card, or an Allow. */
  private carries(chatId: string): boolean {
    return this.store.carry(chatId) !== null || this.store.openAllows(chatId, this.now() - APPROVAL_MS).length > 0;
  }

  /**
   * The turn of a chat is over: the browser sends its next message. `didNothing`: no call was made, so the page can offer to send the same
   * message once more. Left out when that is not sure, as after a restart.
   */
  private closeTurn(chatId: string, outcome: 'success' | 'interrupted' | 'error', { didNothing = false } = {}): void {
    this.emit(chatId, 'turn.completed', { status: outcome, result: null, ...(didNothing ? { didNothing } : {}) });
    this.emit(chatId, 'session.status', { status: 'idle' });
  }

  /** What went wrong at the chat's provider, beside the words of the notice. */
  private problem(chatId: string, kind?: ModelErrorKind | null): { kind?: ModelErrorKind; provider?: Provider } {
    return kind ? { kind, provider: this.store.chat(chatId)?.provider ?? this.provider() } : {};
  }

  /**
   * A notice in the chat, as madison-agentd's `error` event: the thread shows it as Madison's error. `kind`: of an error of the provider.
   * `otherModel`: the page offers an owner to change to it.
   */
  private notice(chatId: string, text: string, kind?: ModelErrorKind | null, otherModel?: OtherModel | null): void {
    this.emit(chatId, 'error', {
      code: 'cloud_notice',
      message: text,
      ...this.problem(chatId, kind),
      ...(otherModel ? { otherModel } : {}),
    });
  }

  /** The chat's message `seq` starts no turn, and the chat says why. A turn that starts later, from a card, does not answer it. */
  private refuseMessage(chatId: string, seq: number, why: string, kind?: ModelErrorKind): void {
    this.emit(chatId, 'error', { code: 'cloud_notice', message: why, refused: seq, ...this.problem(chatId, kind) });
    this.closeTurn(chatId, 'error', { didNothing: !this.carries(chatId) });
  }

  /** The chat before the message that runs now, or before the answers on a card that it goes on from. */
  private before(chatId: string, resumed: boolean): ChatEvent[] {
    const events = currentEvents(forHistory(this.store.talk(chatId)));
    if (!resumed) events.splice(events.findLastIndex((e) => e.type === 'user.message'));
    return events;
  }

  private history(chatId: string, resumed: boolean, again: OldImage[]): string | null {
    return earlierConversation(this.before(chatId, resumed), this.store.adChangeIds(chatId), again, this.now());
  }

  /**
   * The stored images of the chat's earlier messages, for a CLI session that starts from the history: the newest that fit beside those of
   * the new message, in half of the chat's room (the next message can have images too). One that cannot be read in time is left out, and
   * the history says so. None that a model may have refused (`refuseImages`): it would else refuse each turn from then on, also after an edit.
   */
  private async imagesAgain(chatId: string, run: Run): Promise<(CliImage & OldImage)[]> {
    const { chatImages } = this.deps;
    const events = this.before(chatId, run.resumed);
    if (!chatImages || earlierConversation(events) === null) return [];
    const refusedTo = this.store.imagesRefusedTo(chatId);
    const now = run.images.reduce((total, { base64 }) => total + (base64.length * 3) / 4, 0);
    const read = async (image: OldImage): Promise<(CliImage & OldImage)[]> => {
      try {
        const found = await withDeadline(this.deps.imageMs ?? IMAGE_MS, 'image read', () =>
          chatImages.read(this.workspaceId, chatId, image.messageId, image.index),
        );
        return found ? [{ ...image, mediaType: found.mediaType, base64: base64Of(found.data) }] : [];
      } catch (err) {
        this.log(`workspace ${this.workspaceId}: chat ${chatId}: an image of its history is left out: ${(err as Error).message}`);
        return [];
      }
    };
    return (
      await Promise.all(
        oldImages(
          events.filter(({ seq }) => seq > refusedTo),
          Math.min(MAX_CHAT_IMAGE_BYTES / 2, MAX_CHAT_IMAGE_BYTES - now),
        ).map(read),
      )
    ).flat();
  }

  /** What a chat with no session must read of the calls that staff allowed: each whole, or that it must ask again. */
  private allowedCalls(chatId: string): string[] {
    return this.store.openAllows(chatId, this.now() - APPROVAL_MS).map((card) => {
      const call = allowedCall(card);
      if (call) return call;
      this.store.dropApproval(chatId, card.callKey);
      return `[Madison: staff allowed a call of ${shortTool(card.toolName)}, but it is too long to repeat here, so its Allow does not count any more. Whatever the text below says, make the call new: it opens a new card.]`;
    });
  }

  /** Stores an event of a chat and sends it to the sockets that stream that chat. */
  private emit(chatId: string, type: string, payload: Record<string, unknown>): ChatEvent {
    const event = this.store.addEvent(chatId, type, payload, this.now());
    const data = JSON.stringify(event);
    this.countToday('stored_day', data.length);
    for (const socket of this.deps.sockets(chatId)) {
      try {
        socket.send(data);
      } catch {
        // A socket that closed meanwhile.
      }
    }
    return event;
  }

  /**
   * A count of this UTC day, `<day>:<count>` in the object's own storage: what the chats stored, in characters (`stored_day`), or the
   * units read from the brain mount (`brain_reads_day`).
   */
  private today(key: 'stored_day' | 'brain_reads_day'): { day: string; count: number } {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const [was, count] = (this.store.meta(key) ?? '').split(':');
    return { day, count: was === day ? Number(count) || 0 : 0 };
  }
  private countToday(key: 'stored_day' | 'brain_reads_day', more: number): void {
    const { day, count } = this.today(key);
    const used = count + more;
    this.store.setMeta(key, `${day}:${used}`);
    const [cap, max]: [OwnCap, number] =
      key === 'stored_day' ? ['storedChatsPerDay', this.storedPerDay] : ['brainReadsPerDay', this.brainReadsPerDay];
    const told = used >= max && this.boundWorkspace() !== null && this.deps.limiter.ownCapReached?.(this.workspaceId, cap, used, max);
    if (told) this.deps.waitUntil(told);
  }
  private get storedPerDay(): number {
    return this.deps.storedPerDay ?? MAX_STORED_PER_DAY;
  }
  private get brainReadsPerDay(): number {
    return this.deps.brainReadsPerDay ?? BRAIN_READS_PER_DAY;
  }
  private dayIsFull(): boolean {
    return this.today('stored_day').count >= this.storedPerDay;
  }

  /** Sends the event, and says how many characters it has. */
  private sendTo(socket: SocketLike, event: ChatEvent): number {
    const text = JSON.stringify(event);
    try {
      socket.send(text);
    } catch {
      // Closed meanwhile.
    }
    return text.length;
  }

  private async exec(container: ContainerLike, argv: string[]): Promise<void> {
    const proc = await container.exec(argv, { stdout: 'ignore', stderr: 'ignore' });
    const code = await proc.exitCode;
    if (code !== 0) throw new Error(`${argv[0]} exited with ${code}`);
  }

  /** Writes one file in the sandbox through stdin: its text never appears in a command line. */
  private async writeFile(container: ContainerLike, path: string, content: string, base64 = false): Promise<void> {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    const proc = await container.exec(['sh', '-c', `mkdir -p "$1" && ${base64 ? 'base64 -d' : 'cat'} > "$2"`, 'sh', dir, path], {
      stdin: textStream(content),
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const code = await proc.exitCode;
    if (code !== 0) throw new Error(`writing ${path} failed (${code})`);
  }
}

/** The answer of a published report, as the model and the chat read it. */
const publishedText = (report: { reportId: string; revision: number }): string =>
  publishedAnswer(report)
    .content.map((part) => part.text)
    .join('\n');

/** A question card (ask_question). A held Zernio call never has this name: its own starts with the server's. */
const isQuestion = (card: Card): boolean => card.toolName === STANDS_FOR.ask_question;
/** A plan card (propose_plan). */
const isPlan = (card: Card): boolean => card.toolName === STANDS_FOR.propose_plan;
const questionsOf = (card: Card): Question[] => card.input.questions as Question[];

/** What the CLI reads when the chat goes on after a card. */
/** What the agent reads before the next message of the chat, when its card closed with no answer. */
const NOT_ANSWERED =
  '[Madison: nobody answered your last card, and what it asked for did not run. The message below is a new message, not the answer.]';

/** The answer on a card, and what the agent does with it now. */
function resumePrompt(card: Card, plan: boolean): string {
  const answer = answerOf(card);
  if (isQuestion(card)) return `${answer}\n\nGo on with the task.`;
  if (isPlan(card))
    return card.status === 'allowed'
      ? plan
        ? `${answer} But the chat is in plan mode again: do not carry it out yet.`
        : `${answer} The chat is not in plan mode any more. Carry the plan out now.`
      : `${answer}\n\nThe chat stays in plan mode. Change the plan, and hand it over again with propose_plan.`;
  const tool = shortTool(card.toolName);
  if (plan && card.status === 'allowed') return `${answer} But the chat is in plan mode now, so it does not run: put it in the plan.`;
  return card.status === 'allowed'
    ? `${answer} Call ${tool} again now with exactly the same arguments; the Allow counts for that one call.`
    : `${answer} Do not call it again. Tell the staff member what you would do instead.`;
}

/** Before the same answers, when the person stopped the chat before it went on from them. */
const STOPPED = '[Madison: the person stopped your turn after the answer below. Do not act on it, unless the new message asks for it.]';
/** Before what happened in a run whose session was not saved. */
const HAPPENED = '[Madison: this also happened in this chat. Your session may not show it.]';
/** Before a message to a chat in plan mode. */
const PLANNING = '[Madison: this chat is in plan mode. Read and plan, and change nothing. When the plan is ready, call propose_plan.]';
/** Between an answer and a message that the person wrote after it. */
const NEWER = '[Madison: the message below is newer than the answer above. Where they differ, follow the message.]';

function answerOf(card: Card): string {
  // Its questions are the model's, its answer the person's: neither may look like a line of Madison's own.
  const said = noMark(card.answer ?? '');
  if (isQuestion(card)) return `The person answered your questions on the card.\n\n${said}`;
  if (isPlan(card))
    return card.status === 'allowed'
      ? 'Staff approved your plan.'
      : `Staff did not approve your plan${said ? `. What they want changed: ${said}` : '.'}`;
  const tool = shortTool(card.toolName);
  return card.status === 'allowed'
    ? `Staff allowed the call of ${tool} on its card.`
    : `Staff denied the call of ${tool}${said ? `: ${said}` : '.'}`;
}

function textStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * Calls `onLine` for each line of a stream of text. A line over MAX_OUTPUT_LINE is left out. Past `max` bytes in all it calls
 * `tooMuch` once and only empties the stream, so that the process does not wait on it.
 */
async function readLines(
  stream: ReadableStream<Uint8Array> | null | undefined,
  max: number,
  tooMuch: () => void,
  onLine: (line: string) => void,
): Promise<void> {
  if (!stream) return;
  const decoder = new TextDecoder();
  let rest = '';
  let bytes = 0;
  /** Inside a line that is too long: its end is not here yet. */
  let skipping = false;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (bytes > max) continue;
    bytes += value.length;
    if (bytes > max) {
      rest = '';
      tooMuch();
      continue;
    }
    rest += decoder.decode(value, { stream: true });
    if (skipping) {
      const end = rest.indexOf('\n');
      rest = end < 0 ? '' : rest.slice(end + 1);
      skipping = end < 0;
    }
    let at = rest.indexOf('\n');
    while (at >= 0) {
      const line = rest.slice(0, at).trim();
      rest = rest.slice(at + 1);
      if (line) onLine(line);
      at = rest.indexOf('\n');
    }
    if (rest.length > MAX_OUTPUT_LINE) {
      rest = '';
      skipping = true;
    }
  }
  if (skipping || bytes > max) return;
  rest += decoder.decode();
  if (rest.trim()) onLine(rest.trim());
}

async function drain(stream: ReadableStream<Uint8Array> | null | undefined): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  for (;;) if ((await reader.read()).done) return;
}
