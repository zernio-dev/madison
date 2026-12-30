import { rotateSse } from './rotate';
import { END_EVENTS, type RunEnd, runEndOf } from './run-end';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { currentWorkspaceId } from '@madison/core/db/client';
import { logger } from '@madison/core/logger';
import { reportError } from '@madison/errors';
import { cloudMode } from '../install-mode';
import type { ChatModelChoice } from '../providers/chat-models';
import type { ModelProvider } from '../providers/providers';
import {
  closeAgentSession,
  type AdChangeDecision,
  type AdChangeResult,
  createAgentSession,
  decideAgentAdChange,
  decideAgentStaged,
  adChangesNotRead,
  listAgentAdChanges,
  openAgentChatImage,
  type MadisonStagedAdChange,
  type PreparedAdChanges,
  prepareAgentAdChanges,
  startAgentAdChanges,
  stopAgentAdChanges,
  parseAdChangeResults,
  parseAlsoIn,
  parseConfirmedAdChange,
  parsePreparedAdChanges,
  parseStagedAdChanges,
  interruptAgentSession,
  openAgentEventStream,
  purgeAgentSession,
  readAgentAdChangeResults,
  readAgentProvider,
  readAgentSessionRuntime,
  reopenAgentSession,
  resolveAgentRequest,
  rewindAgentSession,
  sendAgentMessage,
  setAgentMode,
  setAgentModel,
  writeAgentRuleDraft,
  writeAgentTitle,
} from '../services/agent-client';
import { chatStagedChange, compareStaged, MASTER_FILE, type SeenConflict, type StagedConflict } from '../brain/store/chat-staged';
import { brainStore } from '../brain/store';
import { CLOUD_PROVIDERS } from '../setup/cloud-keys-contract';
import type {
  ChatAnswer,
  RefusedCalls,
  StagedBrainFile,
  WorkspaceChatHeaders,
  WorkspaceChatMore,
  WorkspaceChatRpc,
} from '../workspace-chat-rpc';
import type { AskedConfirm } from './ad-change-ends';
import { readChatSession } from './list-sessions';
import { type ChatFile, describeChatFiles } from '@madison/chat-tools';
import { agentEventSchema, type AgentSession, type ChatImageType, type ChatResolution } from './contract';

/**
 * Where a chat runs: one seam, two backends. Self-hosted: madison-agentd (services/agent-client.ts), as before. In the
 * cloud (MADISON_MODE=cloud): the Workspace Durable Object of the request's workspace (infra/worker), which runs each turn
 * in the workspace's sandbox and keeps the chat's events in madison-agentd's event format. The browser sees the same API
 * and the same event stream from both.
 */
export interface AgentBackend {
  readonly kind: 'self-hosted' | 'cloud';
  /** Tells the backend of a new chat, whose row exists. The cloud object learns a chat at its first message. */
  createSession(session: {
    id: string;
    userEmail: string;
    permissionMode: AgentSession['permissionMode'];
    choice?: ChatModelChoice;
  }): Promise<void>;
  /** Starts a turn; the seq of the stored message. A 409 while the chat's (or, in the cloud, the workspace's) turn runs. */
  sendMessage(message: {
    sessionId: string;
    messageId: string;
    text: string;
    images: Array<{ data: string; mediaType: ChatImageType }>;
    /** The files that the person added. `stills`: a picture of each video that has one, kept after the images; the model does not get them. */
    files?: ChatFile[];
    stills?: Array<{ data: string; mediaType: ChatImageType }>;
    /** What the app tells the agent with this message; the chat does not show it. */
    note?: string;
    /** The app that sent it through the MCP address (self-hosted only). */
    fromApp?: string;
    /** The person is held to the workspace's model: the chat drops a model of its own with this message. Only the cloud has it. */
    onWorkspaceModel?: boolean;
    userEmail: string;
  }): Promise<{ seq: number }>;
  /** The chat's events after `after` and then the live ones, as madison-agentd's SSE (`text/event-stream`). */
  openEventStream(input: { sessionId: string; after: number; signal: AbortSignal; userId: string }): Promise<Response>;
  /** An image of a message, for a browser that no longer has the file; a 404 when it is not kept. */
  openImage(image: { sessionId: string; messageId: string; index: number }): Promise<Response>;
  /** Plan mode on or off: the mode that the chat has then. */
  setMode(chat: { sessionId: string; permissionMode: AgentSession['permissionMode'] }): Promise<AgentSession['permissionMode']>;
  /** The provider and the model of the chat from its next message on. A 409: the chat has messages and is on another provider. */
  setModel(chat: { sessionId: string } & ChatModelChoice): Promise<void>;
  /** A title for a new chat from its first message, written on the provider of that chat. */
  writeTitle(message: { sessionId: string; text: string }): Promise<string>;
  /** One rule from a person's words, as a draft in propose_rule's shape, or why there is none. Saves nothing. */
  draftRule(words: Parameters<typeof writeAgentRuleDraft>[0]): ReturnType<typeof writeAgentRuleDraft>;
  /** Takes the chat back to just before one of its messages, to send it again edited. */
  /** `ifNothingDone`: refused when Madison did something for the message. Only the cloud looks at it. */
  rewind(message: { sessionId: string; messageId: string; ifNothingDone?: boolean }): Promise<{ seq: number }>;
  /** Staff's answer to a card of the chat. */
  resolveRequest(input: {
    sessionId: string;
    requestId: string;
    resolution: ChatResolution;
    userEmail: string;
    userId: string;
  }): Promise<void>;
  /**
   * The runtime of the chat's next turn, and that of new chats; each null when the backend does not say. `chosen`: what a person chose for this
   * chat; null when it follows the workspace.
   */
  readRuntimes(input: {
    sessionId: string;
  }): Promise<{ runtime: ModelProvider | null; newChats: ModelProvider | null; chosen: ChatModelChoice | null }>;
  interrupt(input: { sessionId: string }): Promise<void>;
  /** A chat moved to Deleted, and back. */
  closeSession(input: { sessionId: string }): Promise<void>;
  reopenSession(input: { sessionId: string }): Promise<void>;
  /** A chat deleted for good. `ifClosed`: only if it is still closed. */
  purgeSession(input: { sessionId: string; ifClosed?: boolean }): Promise<void>;
  /** The ad changes the chat staged and nobody decided yet, with their before and after. `alsoIn`: by change, the other
   * chats that staged one for the same campaign (cloud only). */
  listAdChanges(input: { sessionId: string }): Promise<{ changes: MadisonStagedAdChange[]; alsoIn: Record<string, string[]> }>;
  /**
   * Staff's decision on a staged change: Zernio's status and body as they came. In the cloud, only a change of this chat,
   * and only by a person who may approve (`owner`: the route checked it; the object checks it again for `userId`); self-hosted, the service's own rule (its one owner).
   */
  decideAdChange(input: {
    sessionId: string | null;
    changeId: string;
    decision: 'approve' | 'reject';
    userEmail: string;
    userId?: string;
    owner: boolean;
    /** The `version` of the change that the person saw: an approve is refused without it, and when the change has another one now. */
    seen?: string | null;
  }): Promise<AdChangeDecision>;
  /**
   * Several changes that a person confirmed with one click, under the rules of `decideAdChange`. The agent side compares and keeps them, and sends
   * nothing before `startAdChanges`. Null: it cannot send them together, so they go one by one.
   */
  prepareAdChanges(input: {
    sessionId: string;
    changes: { changeId: string; seen: string }[];
    userEmail: string;
    userId: string;
    owner: boolean;
  }): Promise<PreparedAdChanges | null>;
  /** Asked again, it changes nothing. */
  startAdChanges(input: { batchId: string }): Promise<void>;
  /** Takes back those of these changes that are not sent yet: their ids. */
  stopAdChanges(input: { confirms: { chatId: string; changeId: string; batchId: string }[] }): Promise<string[]>;
  /** How confirms stand that had not ended. It can say less than was asked, and nothing at all when the agent side is older. */
  adChangeResults(input: { confirms: AskedConfirm[] }): Promise<AdChangeResult[]>;
  /**
   * Staff's decision on the brain files the chat staged: approve publishes them, reject drops them. Refused
   * (409) while the chat's turn runs. Self-hosted: the service commits them as Madison; in the cloud the app publishes them
   * through the workspace's brain store (its caps, its lock, its history for Undo), as the person who approved. There, a
   * file that someone changed since the chat started from it is a 409 whose `details.conflict` (StagedConflict) shows the
   * file as it is now against the edit; an approve with `seen` publishes over exactly the versions that the person saw, and a reject with
   * `seen` drops only the staged set that they saw. An approve needs `seen`: it publishes only the staged set of that version.
   * `isOwner`: asked when the set removes files, which only an owner of the workspace publishes.
   */
  decideStaged(input: {
    sessionId: string;
    decision: 'approve' | 'reject';
    userEmail: string;
    seen?: SeenConflict | null;
    isOwner: () => Promise<boolean>;
  }): Promise<void>;
  /** The set-up's Brain step: the chat's state and the brain files it staged; null when the chat is not there. */
  brainRun(input: { workspaceId: string; sessionId: string }): Promise<BrainRun | null>;
}

/** A chat that builds the brain, as the set-up's Brain step shows it. */
/** `end`: its last words, which say why a build that is over has no file, or did not finish. */
/** `version`: of the staged set, for the decision. `diffs`: whether `staged` has the diffs of that set, or only its paths. */
export type BrainRun = { status: string; staged: StagedBrainFile[]; version?: string | null; diffs: boolean; end: RunEnd | null };

/** The most stored events a self-hosted Brain step reads to find what its chat staged. */
const BRAIN_RUN_PAGES = 20;
const BRAIN_RUN_PAGE = 1000;

const isStagedFile = (value: unknown): value is StagedBrainFile => {
  const file = value as Partial<StagedBrainFile> | null;
  return (
    !!file &&
    typeof file.path === 'string' &&
    (file.status === 'modified' || file.status === 'added' || file.status === 'deleted') &&
    typeof file.additions === 'number' &&
    typeof file.deletions === 'number' &&
    typeof file.diff === 'string'
  );
};

/** What a self-hosted chat has staged now: its last `session.staged`, unless a decision came after it. */
async function selfHostedBrainRun(workspaceId: string, sessionId: string): Promise<BrainRun | null> {
  let after = 0;
  let status: string | null = null;
  let staged: StagedBrainFile[] = [];
  let version: string | null = null;
  const words: Parameters<typeof runEndOf>[0][number][] = [];
  for (let page = 0; page < BRAIN_RUN_PAGES; page += 1) {
    const from = after;
    const detail = await readChatSession({ workspaceId, sessionId, after, limit: BRAIN_RUN_PAGE });
    if (!detail) return null;
    status = detail.session.status;
    words.push(...detail.events.filter(({ type }) => END_EVENTS.includes(type)));
    for (const event of detail.events) {
      if (event.type === 'session.staged') {
        const set = event.payload as { files?: unknown; version?: unknown };
        staged = Array.isArray(set.files) ? set.files.filter(isStagedFile) : [];
        version = typeof set.version === 'string' ? set.version : null;
      } else if (event.type === 'session.committed' || event.type === 'session.discarded') [staged, version] = [[], null];
      if (event.seq !== null) after = Math.max(after, event.seq);
    }
    // A stored event always has its number; a page that moved nothing on ends the read too.
    if (detail.events.length < BRAIN_RUN_PAGE || after === from) break;
  }
  return status === null ? null : { status, staged, version, diffs: true, end: runEndOf(words) };
}

/** An approve that does not say what the person saw. */
const pageIsOld = () =>
  new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: 'This page is older than Madison is now. Nothing was published. Reload the page, then publish',
  });

const selfHostedBackend: AgentBackend = {
  kind: 'self-hosted',
  createSession: async ({ choice, ...session }) => {
    await createAgentSession({ ...session, ...choice });
  },
  sendMessage: ({ files, ...message }) =>
    sendAgentMessage({ ...message, ...(files?.length ? { files, filesNote: describeChatFiles(files, Date.now()) } : {}) }),
  openImage: (image) => openAgentChatImage(image),
  rewind: ({ sessionId, messageId }) => rewindAgentSession({ sessionId, messageId }),
  setMode: async (chat) => (await setAgentMode(chat)).permissionMode,
  setModel: (chat) => setAgentModel(chat),
  writeTitle: (message) => writeAgentTitle(message),
  draftRule: (words) => writeAgentRuleDraft(words),
  openEventStream: ({ sessionId, after, signal }) => openAgentEventStream({ sessionId, after, signal }),
  resolveRequest: ({ sessionId, requestId, resolution, userEmail }) => resolveAgentRequest({ sessionId, requestId, resolution, userEmail }),
  readRuntimes: async ({ sessionId }) => {
    const [{ runtime, chosen }, newChats] = await Promise.all([
      readAgentSessionRuntime({ sessionId }).catch(() => ({ runtime: null, chosen: null })),
      readAgentProvider().then(
        ({ provider }) => provider?.running ?? null,
        () => null,
      ),
    ]);
    return { runtime, newChats, chosen };
  },
  interrupt: ({ sessionId }) => interruptAgentSession({ sessionId }),
  closeSession: ({ sessionId }) => closeAgentSession({ sessionId }),
  reopenSession: ({ sessionId }) => reopenAgentSession({ sessionId }),
  purgeSession: ({ sessionId, ifClosed }) => purgeAgentSession({ sessionId, ifClosed }),
  listAdChanges: async ({ sessionId }) => ({ changes: await listAgentAdChanges({ sessionId }), alsoIn: {} }),
  decideAdChange: ({ changeId, decision, userEmail, seen }) => decideAgentAdChange({ changeId, decision, userEmail, seen }),
  prepareAdChanges: ({ changes, userEmail }) => prepareAgentAdChanges({ changes, userEmail }),
  startAdChanges: ({ batchId }) => startAgentAdChanges(batchId),
  stopAdChanges: ({ confirms }) => stopAgentAdChanges(confirms.map(({ changeId, batchId }) => ({ changeId, batchId }))),
  adChangeResults: ({ confirms }) =>
    readAgentAdChangeResults(confirms.map(({ changeId, jobId, batchId }) => ({ changeId, jobId, batchId }))),
  decideStaged: async ({ sessionId, decision, userEmail, seen = null }) => {
    if (decision === 'reject') return decideAgentStaged({ sessionId, decision, userEmail });
    if (!seen) throw pageIsOld();
    // A card from before the versions has none: the service then answers with the set as it is now.
    await decideAgentStaged({ sessionId, decision, userEmail, seen: seen.version ?? '' });
  },
  brainRun: ({ workspaceId, sessionId }) => selfHostedBrainRun(workspaceId, sessionId),
};

// ---- the cloud

/** A Worker's WebSocket (`Response.webSocket`), the part the stream uses. */
interface WorkerSocket {
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', listener: (event: { reason?: string }) => void): void;
}

/** The Workspace Durable Object of one workspace, as its binding gives it (the WORKSPACE binding's `getByName(id)`). */
export type WorkspaceChatObject = WorkspaceChatRpc & { fetch(request: Request): Promise<Response> };

/** Gives the object of a workspace; the cloud's entry point registers it (apps/web/worker/cloud-stores.ts). */
export type CloudChatObjects = (workspaceId: string) => WorkspaceChatObject;

let cloudObjects: CloudChatObjects | null = null;

/** For the cloud's entry point only (MADISON_MODE=cloud). A self-hosted Madison never calls it. */
export function setCloudChatObjects(objects: CloudChatObjects | null): void {
  cloudObjects = objects;
}

const CHAT_HEADERS: WorkspaceChatHeaders = {
  workspace: 'x-madison-workspace',
  user: 'x-madison-user',
  chat: 'x-madison-chat',
  after: 'x-madison-after',
};

const MORE: WorkspaceChatMore = 'more';

/**
 * How many bytes of a chat's stream wait for a browser that does not read them. A socket cannot make the object wait, so above this the
 * stream ends with ROTATE_EVENT, and the page goes on from the last event of it. One part of a replay (REPLAY_PART in
 * infra/worker/src/config.ts) fits in it.
 */
export const UNREAD_MAX = 1024 * 1024;

/** How often the stream sends a comment, as madison-agentd does, so that no proxy closes a quiet stream. */
const PING_MS = 15_000;

/**
 * How long the app waits for one call of the workspace object in a chat. A chat call does a few database reads and writes
 * (the object's own and Postgres's, through Hyperdrive), never the turn itself, which goes on after the call: a call
 * this late hangs, and the person gets a plain error with an id instead of a page that waits for ever.
 */
export const OBJECT_CALL_MS = 25_000;

/**
 * The staged ad changes call Zernio, which is slow by design: a list reads up to 10 pages and then each change, and an
 * approve waits some seconds for the ad network's job (apps/server/src/ad-changes.ts). A list that takes longer ends
 * in a 504 with an error id. (The routes' maxDuration of 150 s is not enforced on Workers.)
 */
export const AD_CHANGE_CALL_MS = 140_000;
/** The results of confirms are some short reads at Zernio, for a page that does not wait for them. */
const AD_CHANGE_RESULTS_CALL_MS = 30_000;

/**
 * A chat's staged brain set is read whole (up to 1000 files and 24 MB from R2, one by one, each file's SHA-256 checked): as
 * long as the object's own staging of it may take (3 min). The read changes nothing, so a long wait is safe.
 */
export const STAGED_BRAIN_CALL_MS = 3 * 60_000;

/** The object stops a rule draft at 60 seconds; this leaves it time to say so. */
const RULE_DRAFT_CALL_MS = 75_000;

const LATE = Symbol('late');

/**
 * `call` of the object, ended after `ms` with a 504 whose text has an error id (reportError), and the hang in the log.
 * `what` says what the call did, for the person; `after` what to do now, as the call may still end in the object;
 * `dropLate` lets go of what a call that ended too late still gives (an open socket).
 */
async function inTime<T>(
  what: string,
  call: () => Promise<T>,
  { after = 'Try again in a minute.', ms = OBJECT_CALL_MS, dropLate }: { after?: string; ms?: number; dropLate?: (late: T) => void } = {},
): Promise<T> {
  const answer = call();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  try {
    const result = await Promise.race([answer, late]);
    if (result !== LATE) return result;
  } finally {
    clearTimeout(timer);
  }
  // What the call still gives is no one's now.
  answer.then((value) => dropLate?.(value)).catch(() => {});
  const { text } = reportError({
    where: `chat: ${what}`,
    error: new Error(`the workspace object gave no answer in ${ms / 1000} s`),
    text: `The workspace did not answer in time (${what}). ${after}`,
    log: (line) => logger.error(line),
  });
  throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 504, message: text });
}

/** The object's refusal as the app's error. */
function taken<T extends object>(answer: ChatAnswer<T>): T {
  if (answer.ok) return answer;
  const code =
    answer.status === 404
      ? ErrorCodes.RESOURCE_NOT_FOUND
      : answer.status === 409
        ? ErrorCodes.INVALID_RESOURCE_STATE
        : answer.status === 429
          ? ErrorCodes.RATE_LIMITED
          : answer.status === 503
            ? ErrorCodes.TEMPORARILY_UNAVAILABLE
            : ErrorCodes.INVALID_FIELD_VALUE;
  throw new ApiError({ code, status: answer.status, message: answer.message });
}

/** One event of the object as madison-agentd's SSE writes it: `id` (the seq), `event` (the type) and `data` (the event). */
const sseOf = (event: { seq: number; type: string }) => `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

/** The page tries again by itself, so the chat goes on when there is room. */
const TOO_MANY_OPEN = 'You have too many chats open in Madison. Close some of them, and this chat goes on by itself.';

/** The chat's socket of the object, read as madison-agentd's event stream. */
async function cloudEventStream(
  object: WorkspaceChatObject,
  workspaceId: string,
  { sessionId, after, signal, userId }: { sessionId: string; after: number; signal: AbortSignal; userId: string },
): Promise<Response> {
  const response = await inTime(
    'opening the chat',
    () =>
      object.fetch(
        new Request('https://workspace.internal/chat', {
          headers: {
            Upgrade: 'websocket',
            [CHAT_HEADERS.workspace]: workspaceId,
            [CHAT_HEADERS.user]: userId,
            [CHAT_HEADERS.chat]: sessionId,
            [CHAT_HEADERS.after]: String(after),
          },
        }),
      ),
    {
      // A Worker's socket must be accepted before it can be closed.
      dropLate: (late) => {
        const socket = (late as Response & { webSocket?: WorkerSocket | null }).webSocket;
        socket?.accept();
        socket?.close(1001, 'late');
      },
    },
  );
  const socket = (response as Response & { webSocket?: WorkerSocket | null }).webSocket;
  if (response.status !== 101 || !socket) {
    await response.body?.cancel();
    if (response.status === 429) throw new ApiError({ code: ErrorCodes.RATE_LIMITED, status: 429, message: TOO_MANY_OPEN });
    throw new ApiError({
      code: ErrorCodes.INTERNAL_ERROR,
      status: 502,
      message: `The workspace answered the chat stream with ${response.status}`,
    });
  }
  socket.accept();
  const encoder = new TextEncoder();
  let last = after;
  let ping: ReturnType<typeof setInterval> | undefined;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(ping);
    try {
      socket.close(1000, 'done');
    } catch {
      // closed already
    }
  };
  const start = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    const close = () => {
      if (ended) return;
      end();
      try {
        controller.close();
      } catch {
        // cancelled meanwhile
      }
    };
    /** The page connects again, from the last event that went into this stream. */
    const rotate = () => {
      if (ended) return;
      controller.enqueue(encoder.encode(rotateSse({ after: last })));
      close();
    };
    /** False when too much waits for the browser already: the stream ends without `text`. */
    const put = (text: string): boolean => {
      if ((controller.desiredSize ?? 0) <= 0) {
        rotate();
        return false;
      }
      controller.enqueue(encoder.encode(text));
      return true;
    };
    socket.addEventListener('message', ({ data }) => {
      if (ended || typeof data !== 'string') return;
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        return;
      }
      // Only events of this chat, each once: a seq at or below the last one sent is a replay.
      const parsed = agentEventSchema.safeParse(raw);
      if (!parsed.success || parsed.data.sessionId !== sessionId || parsed.data.seq <= last) return;
      if (put(sseOf(parsed.data))) last = parsed.data.seq;
    });
    socket.addEventListener('close', ({ reason }) => (reason === MORE ? rotate() : close()));
    socket.addEventListener('error', close);
    ping = setInterval(() => {
      if (!ended) put(': ping\n\n');
    }, PING_MS);
    if (signal.aborted) close();
    else signal.addEventListener('abort', close, { once: true });
  };
  const body = new ReadableStream<Uint8Array>({ start, cancel: end }, new ByteLengthQueuingStrategy({ highWaterMark: UNREAD_MAX }));
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

/** The refusal of a publish whose files changed meanwhile, with what the person must look at (`details.conflict`). */
function changedMeanwhile(conflict: StagedConflict, seen?: { version?: string | null }): ApiError {
  const [first] = conflict.files;
  if (!first)
    return new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: seen?.version
        ? 'Madison changed these edits after you looked at them. Nothing was published or discarded. Look at them again'
        : 'This card was not up to date. Nothing was published or discarded. Look at the edits again',
    });
  const what = conflict.files.length === 1 ? first.path : `${conflict.files.length} files`;
  return new ApiError({
    code: ErrorCodes.INVALID_RESOURCE_STATE,
    status: 409,
    message: `${what} changed after Madison started this edit. Nothing was published`,
    details: { conflict },
  });
}

/** The cloud backend: the object of `workspaceId`, the request's workspace. */
function cloudBackend(object: WorkspaceChatObject, workspaceId: string): AgentBackend {
  const setMode: AgentBackend['setMode'] = async ({ sessionId, permissionMode }) => {
    taken(await inTime('changing the mode', () => object.setChatMode(workspaceId, { chatId: sessionId, permissionMode })));
    return permissionMode;
  };
  const setModel: AgentBackend['setModel'] = async ({ sessionId, provider: chosen, model }) => {
    const provider = CLOUD_PROVIDERS.find((one) => one === chosen);
    // chat-models.ts offers a hosted chat only these.
    if (!provider) throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: 'Madison cannot use this model now.' });
    taken(await inTime('changing the model', () => object.setChatModel(workspaceId, { chatId: sessionId, provider, model })));
  };
  return {
    kind: 'cloud',
    createSession: async ({ id, permissionMode, choice }) => {
      if (choice) await setModel({ sessionId: id, ...choice });
      if (permissionMode === 'plan') await setMode({ sessionId: id, permissionMode });
    },
    setMode,
    setModel,
    writeTitle: async ({ sessionId, text }) =>
      taken(await inTime('writing the title', () => object.writeTitle(workspaceId, { chatId: sessionId, text }))).title,
    draftRule: async ({ text, customerId, context }) =>
      taken(
        await inTime('writing the rule', () => object.draftRule(workspaceId, { text, customerId, context }), {
          ms: RULE_DRAFT_CALL_MS,
          after: 'Try again, or fill in the form.',
        }),
      ).draft,
    rewind: async ({ sessionId, messageId, ifNothingDone }) => {
      const { seq } = taken(
        await inTime('editing the message', () =>
          object.rewindChat(workspaceId, { chatId: sessionId, messageId, ...(ifNothingDone && { ifNothingDone }) }),
        ),
      );
      return { seq };
    },
    sendMessage: async ({ sessionId, messageId, text, images, files, stills = [], note, fromApp, onWorkspaceModel, userEmail }) => {
      // The cloud has no MCP address, and its agent has no such limits: never as a message of the person.
      if (fromApp !== undefined) throw new Error('an app writes only in a self-hosted Madison');
      const { seq } = taken(
        await inTime(
          'sending the message',
          () =>
            object.sendMessage(workspaceId, {
              chatId: sessionId,
              messageId,
              text,
              images: images.map(({ data }) => new Uint8Array(Buffer.from(data, 'base64'))),
              ...(files?.length ? { files, stills: stills.map(({ data }) => new Uint8Array(Buffer.from(data, 'base64'))) } : {}),
              ...(note ? { note } : {}),
              ...(onWorkspaceModel ? { onWorkspaceModel } : {}),
              userEmail,
            }),
          {
            after: 'Reload the chat to see whether it was sent.',
          },
        ),
      );
      return { seq };
    },
    openImage: async ({ sessionId, messageId, index }) => {
      const image = taken(await inTime('reading the image', () => object.chatImage(workspaceId, { chatId: sessionId, messageId, index })));
      return new Response(new Uint8Array(image.data), { headers: { 'Content-Type': image.mediaType } });
    },
    openEventStream: (input) => cloudEventStream(object, workspaceId, input),
    resolveRequest: async ({ sessionId, requestId, resolution, userEmail, userId }) => {
      const after = 'Reload the chat to see whether the card is answered.';
      if (resolution.kind === 'plan') {
        const { decision, feedback } = resolution;
        taken(
          await inTime(
            'answering the plan',
            () =>
              object.answerPlan(workspaceId, {
                chatId: sessionId,
                cardId: requestId,
                approve: decision === 'approve',
                ...(feedback ? { feedback } : {}),
                userId,
                userEmail,
              }),
            { after },
          ),
        );
        return;
      }
      if (resolution.kind === 'question') {
        const { answers } = resolution;
        taken(
          await inTime(
            'answering the question',
            () => object.answerQuestion(workspaceId, { chatId: sessionId, cardId: requestId, answers, userId, userEmail }),
            { after },
          ),
        );
        return;
      }
      taken(
        await inTime(
          'answering the card',
          () =>
            object.answerCard(workspaceId, {
              chatId: sessionId,
              cardId: requestId,
              allow: resolution.decision === 'allow',
              ...(resolution.message ? { message: resolution.message } : {}),
              userId,
              userEmail,
            }),
          { after },
        ),
      );
    },
    readRuntimes: ({ sessionId }) =>
      inTime('reading the chat', () => object.chatRuntime(workspaceId, sessionId)).then(
        ({ runtime, newChats, chosen }) => ({ runtime, newChats, chosen: chosen ?? null }),
        () => ({ runtime: null, newChats: null, chosen: null }),
      ),
    interrupt: ({ sessionId }) => inTime('stopping the turn', () => object.interruptChat(workspaceId, sessionId)),
    // A deleted chat keeps its events in the object until its purge; its turn stops and its cards close.
    closeSession: ({ sessionId }) => inTime('closing the chat', () => object.closeChat(workspaceId, sessionId)),
    reopenSession: async () => {},
    purgeSession: async ({ sessionId }) => {
      taken(await inTime('deleting the chat', () => object.purgeChat(workspaceId, sessionId)));
    },
    listAdChanges: async ({ sessionId }) => {
      const reply = await inTime('reading the staged ad changes', () => object.adChanges(workspaceId, sessionId), {
        ms: AD_CHANGE_CALL_MS,
      });
      const changes = reply.status < 400 ? parseStagedAdChanges(reply.body) : null;
      if (changes) return { changes, alsoIn: parseAlsoIn(reply.body) };
      throw adChangesNotRead(reply.status, reply.body);
    },
    adChangeResults: async ({ confirms }) => {
      try {
        const reply = await inTime('reading the results of the ad changes', () => object.adChangeResults(workspaceId, confirms), {
          ms: AD_CHANGE_RESULTS_CALL_MS,
        });
        return parseAdChangeResults(reply);
      } catch (error) {
        // Also an object from before this call. The next look asks again.
        logger.error(`chat: the results of the ad changes were not read: ${error instanceof Error ? error.name : 'unknown'}`);
        return [];
      }
    },
    decideAdChange: async ({ sessionId, changeId, decision, owner, userId, seen }) => {
      if (!sessionId)
        throw new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message: 'sessionId is required', param: 'sessionId' });
      try {
        const answer = await inTime(
          'deciding the staged ad change',
          () => object.decideAdChange(workspaceId, { chatId: sessionId, changeId, decision, owner, userId, seen }),
          { ms: AD_CHANGE_CALL_MS, after: 'It may still be done: reload the list before you try again.' },
        );
        return { ...answer, change: parseConfirmedAdChange(answer.change), changeStatus: answer.changeStatus ?? null };
      } catch (error) {
        // Too late, or the object stopped: Zernio may have been asked, and the change may be on the ad network. The route writes its audit row.
        if (error instanceof ApiError && error.status !== 504) throw error;
        const message =
          error instanceof ApiError
            ? error.message
            : reportError({
                where: 'chat: deciding the staged ad change',
                error,
                text: 'Madison did not answer. It may still be done: reload the list, and check the ad account before you try again.',
                log: (line) => logger.error(line),
              }).text;
        const status = error instanceof ApiError ? 504 : 502;
        return {
          status,
          body: { error: message, code: ErrorCodes.TEMPORARILY_UNAVAILABLE },
          asked: true,
          change: null,
          changeStatus: null,
        };
      }
    },
    prepareAdChanges: async ({ sessionId, changes, userId, owner }) => {
      let answer: Awaited<ReturnType<WorkspaceChatRpc['prepareAdChanges']>>;
      try {
        answer = await inTime(
          'preparing the confirmed ad changes',
          () => object.prepareAdChanges(workspaceId, { chatId: sessionId, userId, owner, changes }),
          { ms: AD_CHANGE_CALL_MS, after: 'Nothing was sent. Try again in a minute.' },
        );
      } catch (error) {
        // An object from before this call.
        if (error instanceof Error && /does not implement/.test(error.message)) return null;
        throw error;
      }
      if ('prepared' in answer) return parsePreparedAdChanges(answer.prepared);
      const { status, body } = answer.refusal;
      return { batchId: '', accepted: [], refused: changes.map(({ changeId }) => ({ changeId, status, body })) };
    },
    startAdChanges: async ({ batchId }) => {
      await inTime('sending the confirmed ad changes', () => object.startAdChanges(workspaceId, batchId));
    },
    stopAdChanges: ({ confirms }) => inTime('stopping the ad changes', () => object.stopAdChanges(workspaceId, confirms)),
    decideStaged: async ({ sessionId, decision, userEmail, seen = null, isOwner }) => {
      if (decision === 'approve' && !seen) throw pageIsOld();
      const staged = taken(
        await inTime('reading the staged brain files', () => object.stagedBrain(workspaceId, sessionId, seen?.version), {
          ms: STAGED_BRAIN_CALL_MS,
        }),
      );
      const missing = staged.missing ?? [];
      const files = [...staged.entries.map((entry) => entry.path), ...missing];
      let id: string | null = null;
      // A decision is on the set that the person saw, never on one that a turn staged since.
      if (seen && seen.version !== staged.version) throw changedMeanwhile({ version: staged.version, files: [] }, seen);
      if (decision === 'approve' && missing.length > 0)
        // Never a part of what the person saw: they reject the set, or ask Madison to make the change again.
        throw new ApiError({
          code: ErrorCodes.INVALID_RESOURCE_STATE,
          status: 409,
          message: `Madison could not read ${missing.length === 1 ? 'a staged brain file' : `${missing.length} staged brain files`} (${missing.slice(0, 3).join(', ')}). Reject these changes, or ask Madison to make them again.`,
        });
      if (decision === 'approve') {
        const store = await brainStore();
        if (!store.publish)
          throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'The brain store cannot publish here' });
        const set = { entries: staged.entries, files: new Map(staged.files), ...(staged.version ? { version: staged.version } : {}) };
        const compared =
          store.list && store.getAtMost
            ? await compareStaged({ list: () => store.list!(), getAtMost: (path, max) => store.getAtMost!(path, max) }, set, seen)
            : null;
        const removals = staged.entries.filter(({ path, status }) => status === 'deleted' && !compared?.over.done.has(path));
        if (removals.some(({ path }) => path === MASTER_FILE))
          throw new ApiError({
            code: ErrorCodes.INVALID_RESOURCE_STATE,
            status: 409,
            message: `${MASTER_FILE} cannot be removed: Madison reads it in every chat. Discard these changes, then ask Madison to make the others again`,
          });
        if (removals.length > 0 && !(await isOwner()))
          throw new ApiError({
            code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
            status: 403,
            message: `These changes remove ${removals.length === 1 ? removals[0]!.path : `${removals.length} brain files`}. Only the owner of the workspace can publish that. Ask the owner to publish them in this chat`,
          });
        if (compared?.conflict) throw changedMeanwhile(compared.conflict);
        const change = chatStagedChange(
          set,
          { author: userEmail, subject: `Brain edits from a chat (${files.length} file${files.length === 1 ? '' : 's'})`, sessionId },
          compared?.over,
        );
        // A file changed meanwhile, the caps or the lock refuse it here (409, 413): the files stay staged.
        id = (await store.publish(change)).id;
      }
      const decided = { chatId: sessionId, decision, userEmail, id, version: staged.version, files };
      // Once more if the object cannot be told: else the published files stay staged until the chat's next turn.
      // After a publish, a second Approve is no help: the person reloads the chat to see whether it was told.
      const tell = () =>
        inTime('telling the chat of the decision', () => object.stagedBrainDecided(workspaceId, decided), {
          after: id !== null ? 'The brain was published: reload the chat.' : 'Try again.',
        });
      let lost: unknown = null;
      const answer = await tell()
        .catch(tell)
        .catch((error: unknown) => {
          lost = error;
          return null;
        });
      // A call that hung: its own text, with its error id, says it all.
      const hung = lost instanceof ApiError ? lost.message : null;
      if (id !== null && (!answer || !answer.ok))
        throw new ApiError({
          code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
          status: 503,
          message: hung ?? 'The brain was published, but this chat may not have been told. Reload the chat.',
        });
      if (!answer)
        throw new ApiError({
          code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
          status: 503,
          message: hung ?? 'Madison could not be reached. Try again.',
        });
      taken(answer);
    },
    brainRun: async ({ sessionId }) => {
      const answer = await inTime("reading the Brain step's chat", () => object.brainRun(workspaceId, sessionId));
      // A workspace Worker from before `last` or `diffs` says nothing of them.
      return answer.ok
        ? {
            status: answer.status,
            staged: answer.staged,
            version: answer.version ?? null,
            diffs: answer.diffs === true,
            end: runEndOf(answer.last ?? []),
          }
        : null;
    },
  };
}

/**
 * The backend of this request: madison-agentd on a self-hosted Madison; in the cloud, the object of the request's
 * workspace, as the shared route wrapper opened it from the member's session (never a value of the request). A cloud
 * install whose entry point registered no object binding answers 503, and never falls back to madison-agentd.
 */
export function agentBackend(): AgentBackend {
  if (!cloudObjects) {
    if (cloudMode())
      throw new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'Chat is not available in this Madison yet' });
    return selfHostedBackend;
  }
  const workspaceId = currentWorkspaceId();
  if (!workspaceId)
    throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: 'This request has no workspace' });
  return cloudBackend(cloudObjects(workspaceId), workspaceId);
}

/** A page with the keys does not wait longer than this for the sign beside them. */
const REFUSED_CALLS_MS = 2_000;

/**
 * The providers that did not take the last call of the request's workspace, of a hosted Madison. None when its object does not say: the page
 * then shows the keys without a sign.
 */
export async function readRefusedCalls(): Promise<RefusedCalls> {
  const workspaceId = cloudObjects && currentWorkspaceId();
  if (!cloudObjects || !workspaceId) return {};
  const object = cloudObjects(workspaceId);
  try {
    return await inTime('reading the last calls', () => object.refusedCalls(workspaceId), { ms: REFUSED_CALLS_MS });
  } catch (error) {
    logger.warn('[madison/chat] the last calls were not read', { error: error instanceof Error ? error.name : 'unknown' });
    return {};
  }
}

/** True when the chats of this install run in the cloud's workspace objects. */
export const chatsInCloud = (): boolean => cloudObjects !== null || cloudMode();
