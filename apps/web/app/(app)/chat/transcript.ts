import { namedMoment, withLocalMoments } from '@madison/core/limits/retry-time';
import { openRouterPageOf } from '@madison/core/madison/providers/openrouter';
import { CLOUD_PROVIDERS, type CloudProvider } from '@madison/core/madison/setup/cloud-keys-contract';
import { modelErrorFix } from '@madison/errors';
import type { ChatContentBlock, ChatEvent, ChatFile, ChatRequest, ChatSession } from '@madison/core/madison';
import { agentLoginSchema, LOGIN_NEEDED, type AgentLogin } from '@madison/core/madison/agent-login';
import { answerBlocks, failedStepText, keepsResult, publishErrorText, turnErrorText } from '@madison/core/madison/chat/event-errors';
import { reportEventSchema, type ReportEvent } from '@madison/core/madison/chart-spec';
import { chatState, type ChatState, type LastTurn, type TurnTime } from './chat-state';
import { customToolNames, toolStep } from './tool-names';

/**
 * What a stored message says about an image it carried. The event has not the image. A self-hosted install keeps it on
 * its own computer, the cloud beside the brain, and `stored` says so: the route of this app then serves it. A message that no
 * model read (no API key) has none kept.
 */
export interface ChatImage {
  mediaType: string;
  bytes: number;
  stored?: boolean;
}

export interface McpServer {
  name: string;
  status: string;
}

/** A knowledge file Madison edited in this conversation, waiting in its worktree for a decision. */
export interface StagedFile {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  additions: number;
  deletions: number;
  diff: string;
}

/** The last decision on the conversation's staged files. */
export type StagedDecision =
  | { kind: 'committed'; sha: string | null; files: string[]; pushed: boolean; error: string | null; by: string | null }
  | { kind: 'discarded'; files: string[]; by: string | null };

/** Files that a person published from this conversation. */
export interface PublishedFiles {
  seq: number;
  files: string[];
  by: string | null;
  at: string;
  /** Null in the cloud, whose brain is no git repository. */
  sha: string | null;
}

export interface RequestOutcome {
  resolution: Record<string, unknown>;
  /** Null when the request was cancelled without anyone answering it. */
  resolvedBy: string | null;
}

/** A subagent of the running turn (an Agent tool call or a workflow), as `session.subagents` lists it. */
export interface Subagent {
  taskId: string;
  description: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  background: boolean;
}

/** The subagents of the running turn, and whether its main reply already ended while background ones still run. */
export interface Subagents {
  tasks: Subagent[];
  replyDone: boolean;
}

export type TranscriptItem =
  | {
      kind: 'user';
      seq: number;
      messageId: string;
      text: string;
      images: ChatImage[];
      files?: ChatFile[];
      userEmail: string | null;
      planMode: boolean;
    }
  | { kind: 'assistant'; seq: number; messageId: string; blocks: ChatContentBlock[] }
  | { kind: 'request'; seq: number; request: ChatRequest; outcome: RequestOutcome | null }
  | {
      kind: 'turn';
      seq: number;
      status: 'success' | 'error' | 'interrupted';
      result: string | null;
      durationMs: number | null;
      costUsd: number | null;
      /** A failed turn of a hosted chat that made no call. */
      didNothing?: true;
    }
  /** `opensAt`: a limit ended the turn, and the message says that it starts again at this moment. */
  | { kind: 'error'; seq: number; message: string; fix?: ModelFix; opensAt?: number }
  /** A plain line of Madison's, for example that a chat starts without its older files: nothing failed, and the turn goes on. */
  | { kind: 'info'; seq: number; message: string }
  /** The turn failed because the agent has no Claude login that works; shown as the sign-in card. */
  | { kind: 'login'; seq: number; login: AgentLogin };

export interface Transcript {
  /** The highest stored seq applied; the stream resumes after it and anything at or below it is a replay. */
  lastSeq: number;
  items: TranscriptItem[];
  toolResults: Record<string, { content: string; isError: boolean }>;
  /** Text of the assistant messages still being written, by message id; replaced by the stored message when it lands. */
  streaming: Record<string, string>;
  status: ChatSession['status'];
  /** Hosted, while `status` is `queued`: the place of its message among those that wait for Madison, from 1. */
  place: number | null;
  permissionMode: ChatSession['permissionMode'];
  model: string | null;
  /** The last entry that changed the model of the chat; 0 when nothing did. */
  modelChangedAt: number;
  mcpServers: McpServer[];
  /** The tools madison-agentd itself gives Madison, by their own names, as the session reported them. */
  customTools: string[];
  /** Knowledge files edited and not yet decided on; the service replaces the list after every turn. */
  staged: StagedFile[];
  /** The version of that list, which a decision names; null when the event of the list has none. */
  stagedVersion: string | null;
  /** What staff last did with the staged files. */
  lastDecision: StagedDecision | null;
  /** Every publish of staged files that worked, oldest first. */
  published: PublishedFiles[];
  /** The reports Madison published in this conversation, by report id, each at its highest revision. */
  reports: Record<string, ReportEvent>;
  /** The subagents of the turn that runs now; null when it has none, and from the moment a turn ends. */
  subagents: Subagents | null;
  /** How the last turn ended; null while a newer message has no end yet. The list of chats reads the same from the stored events. */
  lastTurn: LastTurn;
  /** The time of the turn that is open; null when none is. */
  time: TurnTime | null;
}

/** Where the permission asked for a tool call stands, by tool_use id: still open, or refused. */
export type PermissionStates = Record<string, 'waiting' | 'denied'>;

export function permissionStates(items: TranscriptItem[]): PermissionStates {
  return Object.fromEntries(
    items.flatMap((item): Array<[string, PermissionStates[string]]> => {
      if (item.kind !== 'request' || item.request.kind !== 'permission') return [];
      if (!item.outcome) return [[item.request.toolUseId, 'waiting']];
      return item.outcome.resolution.decision === 'deny' ? [[item.request.toolUseId, 'denied']] : [];
    }),
  );
}

const STATUSES: ReadonlyArray<ChatSession['status']> = ['idle', 'queued', 'running', 'waiting', 'closed'];
const TURN_STATUSES = ['success', 'error', 'interrupted'] as const;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const amount = (value: unknown): number | null => (typeof value === 'number' ? value : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const isMode = (value: unknown): value is ChatSession['permissionMode'] => value === 'default' || value === 'plan';
const STAGED_STATUSES = ['modified', 'added', 'deleted'] as const;
const stagedFiles = (value: unknown): StagedFile[] =>
  list(value).flatMap((entry) => {
    const { path, status, additions, deletions, diff } = (entry ?? {}) as Record<string, unknown>;
    if (!text(path)) return [];
    return [
      {
        path: text(path),
        status: STAGED_STATUSES.find((known) => known === status) ?? 'modified',
        additions: amount(additions) ?? 0,
        deletions: amount(deletions) ?? 0,
        diff: text(diff),
      },
    ];
  });
const SUBAGENT_STATUSES = ['running', 'completed', 'failed', 'stopped'] as const;
function subagentsOf(payload: Record<string, unknown>): Subagents | null {
  const tasks = list(payload.tasks).flatMap((entry): Subagent[] => {
    const { taskId, description, status, background } = (entry ?? {}) as Record<string, unknown>;
    if (!text(taskId)) return [];
    return [
      {
        taskId: text(taskId),
        description: text(description) || 'Subagent',
        status: SUBAGENT_STATUSES.find((known) => known === status) ?? 'running',
        background: background === true,
      },
    ];
  });
  return tasks.length > 0 ? { tasks, replyDone: payload.replyDone === true } : null;
}
const paths = (value: unknown): string[] => list(value).map(text).filter(Boolean);
const mcpServers = (value: unknown): McpServer[] =>
  list(value).flatMap((entry) => {
    const { name, status } = (entry ?? {}) as Record<string, unknown>;
    return text(name) ? [{ name: text(name), status: text(status) }] : [];
  });

export function emptyTranscript({
  status,
  permissionMode,
  model = null,
}: Pick<ChatSession, 'status' | 'permissionMode'> & { model?: string | null }): Transcript {
  return {
    lastSeq: 0,
    items: [],
    toolResults: {},
    streaming: {},
    status,
    place: null,
    permissionMode,
    model,
    modelChangedAt: 0,
    mcpServers: [],
    customTools: [],
    staged: [],
    stagedVersion: null,
    lastDecision: null,
    published: [],
    reports: {},
    subagents: null,
    lastTurn: null,
    time: null,
  };
}

export const isBusy = (transcript: Transcript) =>
  transcript.status === 'running' || transcript.status === 'waiting' || transcript.status === 'queued';

const loginOf = (value: unknown): AgentLogin =>
  agentLoginSchema.catch({ state: 'needed', setup: 'computer', kind: null, setting: null }).parse(value);

/**
 * The message that failed for a missing Claude login and its card, while nothing came after them; null otherwise. Other
 * messages wait meanwhile: each would fail the same way.
 */
export function loginFailure({
  items,
}: Pick<Transcript, 'items'>): { seq: number; login: AgentLogin; message: Extract<TranscriptItem, { kind: 'user' }> | null } | null {
  const last = items.findLast((item) => item.kind !== 'turn');
  if (last?.kind !== 'login') return null;
  const message = items.findLast((item) => item.kind === 'user');
  return { seq: last.seq, login: last.login, message: message?.kind === 'user' ? message : null };
}

/** What an owner can change so that the provider takes the next message. `provider`: the one of the chat. */
export type ModelFix = {
  what: 'add-key' | 'login' | 'key' | 'model' | 'page';
  provider: CloudProvider | null;
  /** The key has used up the chat's model for today, and not this one of the same provider. `model`: null for the default, whose id is `id`. `name`: for a person. */
  otherModel?: { model: string | null; id: string; name: string };
  /** With `page`: the one of OpenRouter where the owner ends the error. */
  page?: { label: string; href: string };
};
function fixOf({ kind, provider, otherModel }: Record<string, unknown>): { fix?: ModelFix } {
  const page = provider === 'openrouter' ? openRouterPageOf(kind) : null;
  if (page) return { fix: { what: 'page', provider: null, page } };
  const what = kind === 'no-key' ? 'add-key' : kind === 'login' ? 'login' : modelErrorFix(kind);
  if (!what) return {};
  const { model, name, isDefault } = (otherModel ?? {}) as Record<string, unknown>;
  return {
    fix: {
      what,
      provider: CLOUD_PROVIDERS.find((id) => id === provider) ?? null,
      ...(what === 'model' && text(model) && text(name)
        ? { otherModel: { model: isDefault === true ? null : text(model), id: text(model), name: text(name) } }
        : {}),
    },
  };
}
/** The failure at the end of the chat that an owner can repair, and its entry; null when there is none. */
export function openFix({ items }: Pick<Transcript, 'items'>): { seq: number; fix: ModelFix } | null {
  const last = items.findLast((item) => item.kind !== 'turn');
  return last?.kind === 'error' && last.fix ? { seq: last.seq, fix: last.fix } : null;
}

/** The entries that say why a turn failed: the last one before its end. */
export const isReason = (item: TranscriptItem | undefined): boolean => item?.kind === 'login' || item?.kind === 'error';

/** An error that a new try in this chat only meets again. A pause that staff made (packages/core/limits/paused.ts) names no moment that
 * ends it; the last words are those of an older Madison. */
const MEETS_IT_AGAIN =
  /\bStart a new chat\b|\brefused Madison's request\b|\bMadison is paused for this workspace\. |^This workspace has a limit of \$?0 /;

/** Whether the chat has no call and no card after this message: only words, and why the turn ended. */
export function didNothingAfter(items: TranscriptItem[], message: TranscriptItem): boolean {
  return items.slice(items.indexOf(message) + 1).every((item) => {
    if (item.kind === 'assistant') return item.blocks.every(({ type }) => type === 'text' || type === 'thinking');
    return item.kind === 'error' || item.kind === 'info' || item.kind === 'login' || item.kind === 'turn';
  });
}

/** Whether Madison wrote nothing after this message, not even a word. */
export const saidNothingAfter = (items: TranscriptItem[], message: TranscriptItem): boolean =>
  !items.slice(items.indexOf(message) + 1).some(({ kind }) => kind === 'assistant');

/**
 * The message whose turn failed before Madison did anything, and the entry that says so, while nothing came after it; null otherwise. The
 * chat can go back to before such a message and send it once more. After a tool call it cannot: what the call did would be done twice. A
 * failure of the login has its own card. `hosted`: there a call is an entry of the chat only once its result came, so the end of the turn
 * must say that nothing was done. A limit takes no new try before the moment that it starts again. `now`: the server's time, as far as
 * the page knows it.
 */
export function failedMessage(
  { items }: Pick<Transcript, 'items'>,
  { hosted = false, now = Date.now() } = {},
): { seq: number; message: Extract<TranscriptItem, { kind: 'user' }> } | null {
  const at = items.findLastIndex((item) => item.kind === 'user');
  const message = items[at];
  const end = items.at(-1);
  if (message?.kind !== 'user' || end?.kind !== 'turn' || end.status !== 'error') return null;
  if (hosted && !end.didNothing) return null;
  const after = items.slice(at + 1);
  if (!didNothingAfter(items, message) || after.some((item) => item.kind === 'login' || (item.kind === 'turn' && item !== end)))
    return null;
  if (after.some((item) => item.kind === 'error' && (MEETS_IT_AGAIN.test(item.message) || (item.opensAt ?? 0) > now))) return null;
  const reason = items.at(-2);
  return { seq: reason && isReason(reason) ? reason.seq : end.seq, message };
}

/** The plan Madison is waiting on staff to approve, or null. */
export function waitingPlan(transcript: Transcript): Extract<ChatRequest, { kind: 'plan' }> | null {
  for (let index = transcript.items.length - 1; index >= 0; index -= 1) {
    const item = transcript.items[index];
    if (item.kind === 'request' && item.request.kind === 'plan' && item.outcome === null) return item.request;
  }
  return null;
}

function withoutStream(streaming: Transcript['streaming'], messageId: string): Transcript['streaming'] {
  const { [messageId]: _finished, ...rest } = streaming;
  return rest;
}

/**
 * madison-agentd stores one event per content block, so the blocks of one model message arrive apart and are gathered
 * under its id. The live text is dropped only when a text block lands: a thinking block stored first must not erase it.
 */
function appendBlocks(
  transcript: Transcript,
  { seq, messageId, blocks }: { seq: number; messageId: string; blocks: ChatContentBlock[] },
): Partial<Transcript> {
  const started = transcript.items.some((item) => item.kind === 'assistant' && item.messageId === messageId);
  const items = started
    ? transcript.items.map((item) =>
        item.kind === 'assistant' && item.messageId === messageId ? { ...item, blocks: [...item.blocks, ...blocks] } : item,
      )
    : [...transcript.items, { kind: 'assistant' as const, seq, messageId, blocks }];
  return {
    items,
    streaming: blocks.some((block) => block.type === 'text') ? withoutStream(transcript.streaming, messageId) : transcript.streaming,
  };
}

function withReport(reports: Transcript['reports'], payload: Record<string, unknown>): Transcript['reports'] {
  const parsed = reportEventSchema.safeParse(payload);
  if (!parsed.success) return reports;
  const report = parsed.data;
  const held = reports[report.reportId];
  return held && held.revision >= report.revision ? reports : { ...reports, [report.reportId]: report };
}

function applyStored(
  transcript: Transcript,
  { seq, ts, type, payload }: { seq: number; ts: string; type: string; payload: Record<string, unknown> },
): Partial<Transcript> {
  const push = (item: TranscriptItem) => ({ items: [...transcript.items, item] });
  switch (type) {
    case 'user.message':
      return {
        ...push({
          kind: 'user',
          seq,
          messageId: text(payload.messageId),
          text: text(payload.text),
          images: list(payload.images) as ChatImage[],
          ...(list(payload.files).length > 0 ? { files: list(payload.files) as ChatFile[] } : {}),
          userEmail: text(payload.userEmail) || null,
          planMode: transcript.permissionMode === 'plan',
        }),
        lastTurn: null,
      };
    case 'assistant.message': {
      const blocks = answerBlocks(list(payload.content)) as ChatContentBlock[];
      // An older failed answer holds only the raw error: the error line of its turn says what happened.
      if (blocks.length === 0) return {};
      return appendBlocks(transcript, { seq, messageId: text(payload.messageId), blocks });
    }
    case 'tool.result':
      return {
        toolResults: {
          ...transcript.toolResults,
          [text(payload.toolUseId)]:
            payload.isError === true
              ? { content: failedStepText(text(payload.content)), isError: true }
              : { content: text(payload.content), isError: false },
        },
      };
    case 'request.opened':
      return push({ kind: 'request', seq, request: payload as unknown as ChatRequest, outcome: null });
    case 'request.resolved': {
      const outcome = { resolution: (payload.resolution ?? {}) as Record<string, unknown>, resolvedBy: text(payload.resolvedBy) || null };
      return {
        items: transcript.items.map((item) =>
          item.kind === 'request' && item.request.requestId === payload.requestId ? { ...item, outcome } : item,
        ),
      };
    }
    case 'session.init':
      return {
        ...(isMode(payload.permissionMode) ? { permissionMode: payload.permissionMode } : {}),
        model: text(payload.model) || transcript.model,
        mcpServers: mcpServers(payload.mcpServers),
        customTools: customToolNames(paths(payload.tools)),
      };
    case 'session.mcp':
      return { mcpServers: mcpServers(payload.mcpServers) };
    case 'session.staged':
      return { staged: stagedFiles(payload.files), stagedVersion: text(payload.version) || null };
    case 'session.committed':
      return {
        staged: [],
        ...(payload.pushed === true
          ? {
              published: [
                ...transcript.published,
                { seq, files: paths(payload.files), by: text(payload.approvedBy) || null, at: ts, sha: text(payload.sha) || null },
              ],
            }
          : {}),
        lastDecision: {
          kind: 'committed',
          sha: text(payload.sha) || null,
          files: paths(payload.files),
          pushed: payload.pushed === true,
          error: text(payload.error) ? publishErrorText(text(payload.error)) : null,
          by: text(payload.approvedBy) || null,
        },
      };
    case 'session.discarded':
      return { staged: [], lastDecision: { kind: 'discarded', files: paths(payload.files), by: text(payload.discardedBy) || null } };
    case 'session.report':
      return { reports: withReport(transcript.reports, payload) };
    case 'session.subagents':
      return { subagents: subagentsOf(payload) };
    case 'mode.changed':
      return isMode(payload.permissionMode) ? { permissionMode: payload.permissionMode } : {};
    case 'model.changed':
      // With the provider's default, the next `session.init` says which model that is.
      return { model: text(payload.model) || null, modelChangedAt: seq };
    case 'session.status':
      return STATUSES.includes(payload.status as ChatSession['status'])
        ? { status: payload.status as ChatSession['status'], place: amount(payload.position) }
        : {};
    case 'turn.completed': {
      const status = TURN_STATUSES.find((known) => known === payload.status) ?? 'error';
      return {
        ...push({
          kind: 'turn',
          seq,
          status,
          result: keepsResult(payload.status) ? text(payload.result) || null : null,
          durationMs: amount(payload.durationMs),
          costUsd: amount(payload.costUsd),
          ...(payload.didNothing === true ? { didNothing: true } : {}),
        }),
        streaming: {},
        subagents: null,
        lastTurn: status,
      };
    }
    case 'session.rewound': {
      // A message was edited: it and everything after it are gone, from the thread and from Madison's memory.
      const cut = amount(payload.seq);
      return cut === null
        ? {}
        : { items: transcript.items.filter((item) => item.seq < cut), streaming: {}, subagents: null, lastTurn: null };
    }
    case 'error': {
      if (payload.code === LOGIN_NEEDED) return push({ kind: 'login', seq, login: loginOf(payload.login) });
      const said = turnErrorText({ code: payload.code, message: text(payload.message) });
      const message = withLocalMoments(said);
      if (payload.info === true) return push({ kind: 'info', seq, message });
      const opensAt = namedMoment(said)?.getTime();
      return push({ kind: 'error', seq, message, ...fixOf(payload), ...(opensAt === undefined ? {} : { opensAt }) });
    }
    default:
      return {};
  }
}

export function applyEvent(transcript: Transcript, event: ChatEvent): Transcript {
  if (event.seq === null) {
    if (event.type !== 'assistant.delta') return transcript;
    const messageId = text(event.payload.messageId);
    return {
      ...transcript,
      streaming: { ...transcript.streaming, [messageId]: (transcript.streaming[messageId] ?? '') + text(event.payload.text) },
    };
  }
  if (event.seq <= transcript.lastSeq) return transcript;
  const next = {
    ...transcript,
    ...applyStored(transcript, { seq: event.seq, ts: event.ts, type: event.type, payload: event.payload }),
    lastSeq: event.seq,
  };
  return { ...next, time: timeAfter({ before: transcript, after: next, event }) };
}

/** Whether a question, a plan or an approval of the open turn waits for a person. A card that an older turn left open does not count. */
function asksPerson({ items }: Pick<Transcript, 'items'>): boolean {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === 'turn') return false;
    if (item.kind === 'request' && item.outcome === null) return true;
  }
  return false;
}

/** The time of the open turn after an event, by the times of the events: a page that loads later gets the same. */
function timeAfter({ before, after, event }: { before: Transcript; after: Transcript; event: ChatEvent }): TurnTime | null {
  if (event.type === 'turn.completed' || event.type === 'session.rewound') return null;
  const at = Date.parse(event.ts);
  if (Number.isNaN(at)) return before.time;
  if (event.type === 'user.message') return isBusy(before) && before.time ? before.time : { since: at, paused: 0, asked: null };
  if (event.type === 'session.status') return isBusy(after) ? (before.time ?? { since: at, paused: 0, asked: null }) : null;
  if (!before.time || (event.type !== 'request.opened' && event.type !== 'request.resolved')) return before.time;
  const { since, paused, asked } = before.time;
  if (asksPerson(after)) return asked === null ? { since, paused, asked: at } : before.time;
  return asked === null ? before.time : { since, paused: paused + Math.max(0, at - asked), asked: null };
}

/** The last tool call of the last answer that has no result yet: what Madison does now. */
function openCall(transcript: Transcript): Extract<ChatContentBlock, { type: 'tool_use' }> | null {
  const last = transcript.items[transcript.items.length - 1];
  if (last?.kind !== 'assistant') return null;
  const call = last.blocks.findLast((block) => block.type === 'tool_use' && !transcript.toolResults[block.id]);
  return call?.type === 'tool_use' ? call : null;
}

/** The main reply of the running turn ended, and the turn waits on subagents that run in the background. */
export const waitingOnBackground = ({ subagents }: Transcript): boolean =>
  subagents !== null && subagents.replyDone && subagents.tasks.some((task) => task.background && task.status === 'running');

/**
 * The state of the chat that is open. A message sent in this tab counts from the click, and one that arrived live counts until its turn
 * ends, so the gap before the service says `running` shows no idle. A message that the history already held counts only by the status.
 */
export function openChatState({
  transcript,
  sending,
  liveSince,
}: {
  transcript: Transcript;
  sending: boolean;
  liveSince: number;
}): ChatState {
  const last = transcript.items[transcript.items.length - 1];
  const answerDue = last?.kind === 'user' && last.seq > liveSince;
  return chatState({
    status: transcript.status,
    lastTurn: transcript.lastTurn,
    asks: asksPerson(transcript),
    sending: sending || answerDue,
  });
}

/** The step of a chat that works, in plain words, or null when there is none to name. Never a command, a path or the name of a tool. */
export function describeStep(transcript: Transcript): string | null {
  if (transcript.status === 'queued') {
    if (transcript.place === null) return 'Waiting for a free place';
    return transcript.place === 1 ? 'Next in line' : `Number ${transcript.place} in line`;
  }
  if (Object.values(transcript.streaming).some(Boolean)) return 'Writing the answer';
  const call = openCall(transcript);
  if (call) return toolStep(call);
  return waitingOnBackground(transcript) ? 'Finishing work in the background' : null;
}
