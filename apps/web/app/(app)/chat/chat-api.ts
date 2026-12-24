import type {
  ChatCatalog,
  ChatResolution,
  ChatRoutine,
  ChatRoutineCampaigns,
  ChatRoutineDates,
  ChatRoutineDraft,
  ChatRoutineScope,
  ChatSession,
  ChatSessionsPage,
  DeletedChatRoutine,
  DeletedChatSession,
} from '@madison/core/madison';
import type { ModelProvider } from '@madison/core/madison/providers/providers';
import type { SeenConflict, StagedConflict } from '@madison/core/madison/brain/store/chat-staged';
import type { PushedChangeRow } from '@madison/core/madison/chat/pushed-changes';
import type { StagedAdChange } from './ad-change-tree';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { LONG_LIMIT_MS, timedFetch, type TimedInit } from '@/libs/timed-fetch';
import { getJson } from '../paged-list';

export const CHAT_API = '/api/chat';

const SESSIONS_LISTED = 100;

export interface MessageDraft {
  text: string;
  images: File[];
}

/** A request the server refused, with the field it named (`param`) so a form can show the problem there. */
export class ChatApiError extends Error {
  readonly status: number;
  readonly param: string | null;
  /** What the refusal gives to act on, as the route sent it. */
  readonly details: Record<string, unknown> | null;
  constructor({
    message,
    status,
    param,
    details = null,
  }: {
    message: string;
    status: number;
    param: string | null;
    details?: Record<string, unknown> | null;
  }) {
    super(message);
    this.status = status;
    this.param = param;
    this.details = details;
  }
}

async function request(path: string, init: TimedInit): Promise<Response> {
  const response = await timedFetch(`${CHAT_API}${path}`, init);
  if (response.ok) return response;
  leaveWhenSignedOut(response);
  const { message, param, details } = await failedRequest(response, { writes: (init.method ?? 'GET') !== 'GET' });
  throw new ChatApiError({ message, status: response.status, param, details: (details as Record<string, unknown> | undefined) ?? null });
}

const withJson = (method: string, body: unknown): TimedInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** `routineId` lists only the chats that routine's runs opened. */
export const listSessions = (routineId?: string | null) =>
  getJson<ChatSessionsPage>(`${CHAT_API}/sessions?limit=${SESSIONS_LISTED}${routineId ? `&routineId=${routineId}` : ''}`);

/** A chat given a title keeps it; one without is named after its first message. */
export async function createSession({ title }: { title?: string } = {}): Promise<ChatSession> {
  const response = await request('/sessions', withJson('POST', title ? { title } : {}));
  return ((await response.json()) as { session: ChatSession }).session;
}

export async function renameSession({ sessionId, title }: { sessionId: string; title: string }): Promise<void> {
  await request(`/sessions/${sessionId}`, withJson('PATCH', { title }));
}

/** Moves the chat to Deleted, where it stays 30 days and can be restored. */
export async function deleteSession(sessionId: string): Promise<void> {
  await request(`/sessions/${sessionId}`, { method: 'DELETE' });
}

/** The chats in Deleted, last deleted first. */
export const listDeletedSessions = () => getJson<{ items: DeletedChatSession[] }>(`${CHAT_API}/sessions/deleted`);

export async function restoreSession(sessionId: string): Promise<void> {
  await request(`/sessions/${sessionId}/restore`, { method: 'POST' });
}

/** Deletes the chat for good, now: its messages, reports and staged edits. */
export async function purgeSession(sessionId: string): Promise<void> {
  await request(`/sessions/${sessionId}?permanent=true`, { method: 'DELETE' });
}

/** Text and image files go up in one multipart request. */
export async function sendMessage({
  sessionId,
  messageId,
  draft,
}: {
  sessionId: string;
  messageId: string;
  draft: MessageDraft;
}): Promise<void> {
  const form = new FormData();
  form.set('messageId', messageId);
  form.set('text', draft.text);
  for (const image of draft.images) form.append('images', image);
  // Images on a slow line take long to go up.
  await request(`/sessions/${sessionId}/messages`, { method: 'POST', body: form, limitMs: LONG_LIMIT_MS });
}

export async function respondToRequest({
  sessionId,
  requestId,
  resolution,
}: {
  sessionId: string;
  requestId: string;
  resolution: ChatResolution;
}): Promise<void> {
  await request(`/sessions/${sessionId}/respond`, withJson('POST', { requestId, resolution }));
}

export async function setMode({
  sessionId,
  permissionMode,
}: {
  sessionId: string;
  permissionMode: ChatSession['permissionMode'];
}): Promise<void> {
  await request(`/sessions/${sessionId}/mode`, withJson('POST', { permissionMode }));
}

/**
 * Approve commits the conversation's staged knowledge edits to main; reject discards them. `version`: of the staged set on screen. An
 * approve of another set is refused; in the cloud a reject too. There, an approve whose
 * files changed in the brain meanwhile is refused with a conflict (conflictOf). `over`: that conflict, once the person saw it: an
 * approve publishes over exactly those versions, and either decision is refused for a set that Madison staged since.
 */
export async function decideStaged({
  sessionId,
  decision,
  version,
  over,
}: {
  sessionId: string;
  decision: 'approve' | 'reject';
  version: string | null;
  over?: StagedConflict | null;
}): Promise<void> {
  const seen: SeenConflict = {
    version: over ? over.version : version,
    files: Object.fromEntries((over?.files ?? []).map(({ path, now }) => [path, now])),
  };
  await request(`/sessions/${sessionId}/staged`, {
    ...withJson('POST', { decision, seen }),
    limitMs: LONG_LIMIT_MS,
    next: `The files can still be ${decision === 'approve' ? 'published' : 'discarded'}: look again in a minute.`,
  });
}

/** Whether the files changed in the brain once more after the person saw `over`: not when only the staged set is another one. */
export const changedAgain = (now: StagedConflict | null, over: StagedConflict | null | undefined): boolean =>
  Boolean(now && over && now.version === over.version);

/** The files that changed in the brain after the chat started its edit, when that is why a publish was refused. */
export function conflictOf(error: unknown): StagedConflict | null {
  const conflict = error instanceof ChatApiError ? (error.details?.conflict as StagedConflict | undefined) : undefined;
  return conflict && Array.isArray(conflict.files) && conflict.files.length > 0 ? conflict : null;
}

/**
 * Editing a message: the chat goes back to just before it. The edited text is then sent as a new message. `ifNothingDone`: the same message
 * goes out once more, so a hosted Madison refuses when a call was made for it.
 */
export async function rewindToMessage({
  sessionId,
  messageId,
  ifNothingDone = false,
}: {
  sessionId: string;
  messageId: string;
  ifNothingDone?: boolean;
}): Promise<void> {
  await request(`/sessions/${sessionId}/rewind`, withJson('POST', { messageId, ...(ifNothingDone && { ifNothingDone }) }));
}

export async function interruptTurn(sessionId: string): Promise<void> {
  await request(`/sessions/${sessionId}/interrupt`, withJson('POST', {}));
}

export const readCatalog = () => getJson<ChatCatalog>(`${CHAT_API}/catalog`);

export type RoutineDraft = ChatRoutineDraft;

/** The browser's zone: where a new schedule runs and an unscheduled routine's dates resolve. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const listRoutines = () => getJson<{ items: ChatRoutine[] }>(`${CHAT_API}/routines`);

export async function createRoutine(draft: RoutineDraft): Promise<ChatRoutine> {
  const response = await request('/routines', withJson('POST', draft));
  return ((await response.json()) as { routine: ChatRoutine }).routine;
}

export async function updateRoutine({
  routineId,
  draft,
}: {
  routineId: string;
  draft: RoutineDraft | Pick<RoutineDraft, 'enabled'>;
}): Promise<ChatRoutine> {
  const response = await request(`/routines/${routineId}`, withJson('PATCH', draft));
  return ((await response.json()) as { routine: ChatRoutine }).routine;
}

/** Moves a routine to Deleted, where it stays 30 days and can be restored; cancels a follow-up for good. */
export async function deleteRoutine(routineId: string): Promise<void> {
  await request(`/routines/${routineId}`, { method: 'DELETE' });
}

/** The routines in Deleted, last deleted first. */
export const listDeletedRoutines = () => getJson<{ items: DeletedChatRoutine[] }>(`${CHAT_API}/routines/deleted`);

/** Brings a routine back from Deleted, paused. */
export async function restoreRoutine(routineId: string): Promise<void> {
  await request(`/routines/${routineId}/restore`, { method: 'POST' });
}

/** Deletes a routine in Deleted for good, now. */
export async function purgeRoutine(routineId: string): Promise<void> {
  await request(`/routines/${routineId}?permanent=true`, { method: 'DELETE' });
}

/** Opens a new chat for the routine on the server and sends its first message there; `dates` changes the period for this run only. */
export async function runRoutine({ routineId, dates }: { routineId: string; dates?: ChatRoutineDates }): Promise<ChatSession> {
  const response = await request(
    `/routines/${routineId}/run`,
    withJson('POST', { ...(dates ? { dates } : {}), timeZone: browserTimeZone() }),
  );
  return ((await response.json()) as { session: ChatSession }).session;
}

/** The runtime a chat runs on and the runtime of new chats; each null when the agent service does not say. */
export interface ChatRuntimes {
  runtime: ModelProvider | null;
  newChats: ModelProvider | null;
}
export const readChatRuntimes = (sessionId: string) => getJson<ChatRuntimes>(`${CHAT_API}/sessions/${sessionId}/runtime`);

export const listRoutineCampaigns = () => getJson<ChatRoutineCampaigns>(`${CHAT_API}/routines/campaigns`);

export const listFollowups = (sessionId: string) => getJson<{ items: ChatRoutine[] }>(`${CHAT_API}/sessions/${sessionId}/followups`);

export interface FollowupDraft {
  at: string;
  note?: string;
  scope?: ChatRoutineScope;
}

export async function createFollowup({ sessionId, draft }: { sessionId: string; draft: FollowupDraft }): Promise<ChatRoutine> {
  const response = await request(`/sessions/${sessionId}/followups`, withJson('POST', { ...draft, timeZone: browserTimeZone() }));
  return ((await response.json()) as { followup: ChatRoutine }).followup;
}

const AD_CHANGES_API = '/api/ad-changes';

/** The ad changes Madison staged in one conversation and nobody has decided on yet, with their before and after. */
/** `canDecide`: whether this person may confirm the changes (in the cloud, an owner of the workspace; a member only sees them). */
export const listAdChanges = (sessionId: string) =>
  getJson<{ changes: StagedAdChange[]; canDecide?: boolean }>(`${CHAT_API}/sessions/${sessionId}/ad-changes`, {
    limitMs: LONG_LIMIT_MS,
  });

export type PushedChange = Omit<PushedChangeRow, 'at'> & { at: string; currency: string | null };

/** The ad changes of one conversation that a person confirmed, newest first, a page from `offset`. */
export const listPushedChanges = ({ sessionId, offset }: { sessionId: string; offset: number }) =>
  getJson<{ changes: PushedChange[]; more: boolean }>(`${CHAT_API}/sessions/${sessionId}/pushed-changes?offset=${offset}`);

/**
 * Approve writes the staged change to the ad network; reject discards it. A refusal throws with Zernio's own message.
 * `sessionId`: the chat that staged it (the cloud decides only a change of that chat).
 */
export async function decideAdChange({
  changeId,
  decision,
  sessionId,
  seen,
}: {
  changeId: string;
  decision: 'approve' | 'reject';
  sessionId?: string | null;
  /** The `version` of the change that the person saw: the server confirms only that one. */
  seen?: string;
}): Promise<void> {
  const response = await timedFetch(`${AD_CHANGES_API}/${changeId}`, {
    ...withJson('POST', { decision, ...(sessionId ? { sessionId } : {}), ...(seen ? { seen } : {}) }),
    limitMs: LONG_LIMIT_MS,
    next: 'Check the ad account before you try again: the change may be done.',
  });
  if (response.ok) return;
  // `plainError` (staged-change-view.ts) puts a status without words in words.
  const { message } = await failedRequest(response, { fallback: `Request failed (${response.status})` });
  throw new ChatApiError({ message, status: response.status, param: null });
}
