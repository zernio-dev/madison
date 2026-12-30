import { z, type ZodType } from 'zod';
import { CUSTOM_LIMITS, CUSTOM_PROBLEMS } from '@madison/chat-tools';
import { relayedText, relayedWords, reportError } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes, type ErrorCode } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import {
  agentGateSchema,
  agentLoginAnswerSchema,
  agentLoginProofSchema,
  agentNeedsLogin,
  modelLoginOf,
  type AgentLogin,
  type AgentLoginProof,
  type ModelLogin,
} from '../agent-login';
import {
  agentEndpointFrom,
  agentFetch,
  agentMessageRequest,
  agentRuleDraftRequest,
  agentSessionRequest,
  agentTitleRequest,
  MissingAgentHeadersError,
  type AgentEndpoint,
} from '../agent-transport';
import type { CompanyFile } from '../brain/company-files-types';
import { brainSchema, type Brain } from '../brain/contract';
import type { ChatModelChoice } from '../providers/chat-models';
import { MODEL_PROVIDERS, type ModelProvider } from '../providers/providers';
import {
  agentProviderAnswerSchema,
  codexDeviceSignInSchema,
  codexLoginSchema,
  type AgentCodexState,
  type AgentProvider,
  type CodexDeviceSignIn,
  type CodexLogin,
} from '../providers/agent-provider';
import {
  importPlanSchema,
  importResultSchema,
  undoResultSchema,
  type BrainImportMode,
  type ImportPlan,
  type ImportResult,
  type UndoResult,
} from '../brain/brain-transfer-types';
import {
  agentSessionSchema,
  chatCatalogSchema,
  type AgentSession,
  type ChatCatalog,
  type ChatImageType,
  type ChatResolution,
} from '../chat/contract';
import type { ChatFile } from '@madison/chat-tools';
import type { MadisonPlatform } from '../config';
import { agentJobSchema, type AgentJob } from '../jobs/contract';

const REQUEST_TIMEOUT_MS = 20_000;
/** What madison-agentd answers for a route it does not have. */
const NO_SUCH_ROUTE = 'no such route';
// A message can carry 4 MB of images, about 5.5 MB once base64-encoded.
const MESSAGE_TIMEOUT_MS = 60_000;
// The list reads each staged change from Zernio, and an approve writes to the ad network before it answers.
const AD_CHANGES_TIMEOUT_MS = 120_000;

const RELAYED: Record<string, { code: ErrorCode; status: number }> = {
  not_found: { code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404 },
  invalid_request: { code: ErrorCodes.INVALID_FIELD_VALUE, status: 400 },
  conflict: { code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409 },
  busy: { code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503 },
  // The runtime of the chat still starts: the message was not taken.
  starting: { code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503 },
  // POST /rules/draft: no Claude login, a run that took too long, a run that failed. The message is a line for the person.
  login_needed: { code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409 },
  timeout: { code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 504 },
  draft_failed: { code: ErrorCodes.INTERNAL_ERROR, status: 502 },
};

const agentErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const sessionEnvelopeSchema = z.object({ session: agentSessionSchema });
// The contract shows `GET /jobs/:id` answering a bare Job while `POST /jobs` wraps it; both are read until the contract settles.
const jobAnswerSchema = z.union([z.object({ job: agentJobSchema }).transform(({ job }) => job), agentJobSchema]);
const messageAcceptedSchema = z.object({ seq: z.number().int().positive() });
const titleSchema = z.object({ title: z.string() });
// A title is one short model call; past this, the chat keeps its first line.
const TITLE_TIMEOUT_MS = 20_000;

export function requireAgentEndpoint(): AgentEndpoint {
  const off = (error: unknown) =>
    new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: reported(
        error,
        "This app is not connected to Madison's agent service. Check the settings of the install, and start it again.",
      ),
    });
  let found: AgentEndpoint | null;
  try {
    found = agentEndpointFrom({
      MADISON_AGENT_URL: process.env.MADISON_AGENT_URL,
      MADISON_AGENT_TOKEN: process.env.MADISON_AGENT_TOKEN,
      MADISON_AGENT_HEADERS: process.env.MADISON_AGENT_HEADERS,
      MADISON_AGENT_CALLBACK_APP: process.env.MADISON_AGENT_CALLBACK_APP,
    });
  } catch (error) {
    throw off(error);
  }
  if (!found) throw off('MADISON_AGENT_URL is not configured');
  return found;
}

/** The agent has no such route: a service from before that route was added. */
class NoSuchRouteError extends ApiError {}

/** The agent cannot be reached, or did not answer in time. */
class AgentUnreachableError extends ApiError {
  /** The connection was never open. */
  neverSent = false;
}

/** The text for the person, and what happened in the log: names of services, settings and paths stay there. */
const reported = (error: unknown, text: string): string =>
  reportError({ where: 'agent service', error, text, log: (line) => logger.error(line) }).text;

const badAnswer = (error: unknown) =>
  new ApiError({
    code: ErrorCodes.INTERNAL_ERROR,
    status: 502,
    message: reported(error, 'Something went wrong in Madison. Try again in a minute.'),
  });

/** The error of a route whose failures have a form of their own; null for an answer in the form of all routes. */
type OwnError = (status: number, body: unknown) => ApiError | null;

async function relayedError(response: Response, ownError?: OwnError): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const own = body === null ? null : ownError?.(response.status, body);
  if (own) return own;
  const parsed = agentErrorSchema.safeParse(body);
  const relayed = parsed.success ? RELAYED[parsed.data.error.code] : undefined;
  if (parsed.success && relayed) {
    const { message } = parsed.data.error;
    if (relayed.status === 404 && message === NO_SUCH_ROUTE)
      return new NoSuchRouteError({
        ...relayed,
        message: 'Madison cannot do this yet: her service is older than this app. Update it first.',
      });
    return new ApiError({ ...relayed, message });
  }
  const detail = parsed.success ? `: ${parsed.data.error.message}` : '';
  return badAnswer(`madison-agentd answered ${response.status}${detail}`);
}

/** Why a request got no answer of the agent, as a 502. */
function notReached(error: unknown): ApiError {
  const failed = { code: ErrorCodes.INTERNAL_ERROR, status: 502 };
  if (error instanceof MissingAgentHeadersError)
    return new ApiError({
      ...failed,
      message: reported(error, "Madison's agent service refused this app. Check the settings of the install."),
    });
  const unreachable = new AgentUnreachableError({
    ...failed,
    message: reported(error, 'Madison did not answer. Check that she runs, and try again.'),
  });
  unreachable.neverSent = wasNeverSent(error);
  return unreachable;
}

async function call(request: Parameters<typeof agentFetch>[1], ownError?: OwnError): Promise<Response> {
  const target = requireAgentEndpoint();
  let response: Response;
  try {
    response = await agentFetch(target, request);
  } catch (error) {
    if (request.signal?.aborted && !isTimeout(error)) throw error;
    throw notReached(error);
  }
  if (!response.ok) throw await relayedError(response, ownError);
  return response;
}

/** True when madison-agentd is off, cannot be reached or did not answer in time, as opposed to answering with an error. */
export const isAgentUnavailable = (error: unknown) =>
  error instanceof ApiError && (error.status === 503 || error instanceof AgentUnreachableError);

const isTimeout = (error: unknown) => error instanceof Error && error.name === 'TimeoutError';

/** The connection was never open, so the request did not leave this app. */
const NEVER_SENT: readonly unknown[] = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];
const wasNeverSent = (error: unknown) =>
  error instanceof MissingAgentHeadersError ||
  (error instanceof Error && NEVER_SENT.includes((error.cause as { code?: unknown } | undefined)?.code));

/**
 * Whether it is sure that a message was not taken: something refused it, or it never left this app. After a lost connection, a time-out or an
 * answer that nobody can read (502), the agent may work on it.
 */
export const wasNotTaken = (error: unknown): boolean =>
  error instanceof ApiError && (error.status !== 502 || (error instanceof AgentUnreachableError && error.neverSent));

async function callJson<T>(
  { timeoutMs = REQUEST_TIMEOUT_MS, ...request }: Omit<Parameters<typeof agentFetch>[1], 'signal'> & { timeoutMs?: number },
  schema: ZodType<T>,
  ownError?: OwnError,
): Promise<T> {
  const response = await call({ ...request, signal: AbortSignal.timeout(timeoutMs) }, ownError);
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw badAnswer(`madison-agentd answered ${request.path} with an unexpected shape`);
  }
  return parsed.data;
}

const sessionPath = (sessionId: string) => `/sessions/${sessionId}`;

/** madison-agentd's title for a chat whose first message is `text` (`POST /titles`), on the provider of that chat; it may be longer than the sidebar shows. */
export async function writeAgentTitle(message: { text: string; sessionId: string }): Promise<string> {
  return (await callJson({ ...agentTitleRequest(message), timeoutMs: TITLE_TIMEOUT_MS }, titleSchema)).title;
}

const ruleDraftAnswerSchema = z.union([
  z.object({ rule: z.record(z.string(), z.unknown()), problem: z.null() }),
  z.object({ rule: z.null(), problem: z.string() }),
]);
// madison-agentd stops the run at 60 seconds; this leaves it time to say so.
const RULE_DRAFT_TIMEOUT_MS = 75_000;

/**
 * One rule from a person's words (`POST /rules/draft`): `rule` is in the shape of propose_rule, or `problem` says in one line why there
 * is none. Nothing is saved. `context` is the data the run reads: it has no tools.
 */
export async function writeAgentRuleDraft(body: {
  text: string;
  userEmail: string;
  customerId: string;
  context: Record<string, unknown>;
}): Promise<z.infer<typeof ruleDraftAnswerSchema>> {
  return callJson({ ...agentRuleDraftRequest(body), timeoutMs: RULE_DRAFT_TIMEOUT_MS }, ruleDraftAnswerSchema);
}

/** The session names `callbackApp` (`MADISON_AGENT_CALLBACK_APP`) when it is set, so its events go back to this app. */
export async function createAgentSession(session: {
  id: string;
  userEmail: string;
  permissionMode: AgentSession['permissionMode'];
  /** Chosen for this chat; without it the chat follows the service. */
  provider?: ModelProvider;
  model?: string | null;
}): Promise<AgentSession> {
  const app = requireAgentEndpoint().callbackApp;
  return (await callJson(agentSessionRequest(app ? { ...session, app } : session), sessionEnvelopeSchema)).session;
}

/** Starts a turn that outlives this request; a 409 means the session already has a turn running or waiting. */
export async function sendAgentMessage(message: {
  sessionId: string;
  messageId: string;
  text: string;
  /** `data` is base64 with no `data:` prefix. */
  images: Array<{ data: string; mediaType: ChatImageType }>;
  /** The files that the person added, their list as the agent reads it, and the stills of its videos, which the agent does not get. */
  files?: ChatFile[];
  filesNote?: string;
  stills?: Array<{ data: string; mediaType: ChatImageType }>;
  /** What the app tells the agent with this message; the chat does not show it. */
  note?: string;
  /** As in agentMessageRequest. An older agent service refuses such a message, and it is never sent without this. */
  fromApp?: string;
  userEmail: string;
}): Promise<{ seq: number }> {
  const send = (sent: typeof message) => callJson({ ...agentMessageRequest(sent), timeoutMs: MESSAGE_TIMEOUT_MS }, messageAcceptedSchema);
  if (!message.note) return send(message);
  try {
    return await send(message);
  } catch (error) {
    // An agent service from before the note takes no such message, and stored nothing of it.
    if (!(error instanceof ApiError && error.status === 400)) throw error;
    const { note: _note, ...plain } = message;
    return send(plain);
  }
}

/** The raw SSE response: replays every stored event after `after`, then stays open until `signal` aborts. Only the connect is timed out. */
export async function openAgentEventStream({
  sessionId,
  after,
  signal,
}: {
  sessionId: string;
  after: number;
  signal: AbortSignal;
}): Promise<Response> {
  const response = await callStream({ path: `${sessionPath(sessionId)}/events?after=${after}`, signal });
  if (!response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw badAnswer('madison-agentd answered the event stream with something else');
  }
  return endQuietlyWhenUpstreamDrops(response);
}

/** An answer whose body is passed on as it arrives: madison-agentd must start answering in time, the body may take longer. */
async function callStream({ path, signal }: { path: string; signal?: AbortSignal }): Promise<Response> {
  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(new DOMException('madison-agentd did not answer', 'TimeoutError')), REQUEST_TIMEOUT_MS);
  try {
    return await call({ path, signal: signal ? AbortSignal.any([signal, connect.signal]) : connect.signal });
  } finally {
    clearTimeout(timer);
  }
}

function endQuietlyWhenUpstreamDrops(response: Response): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (chunk.done) return controller.close();
      controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

const openRequestsSchema = z.object({
  openRequests: z
    .array(
      z.object({
        requestId: z.string(),
        kind: z.string(),
        toolUseId: z.string().optional(),
        toolName: z.string().optional(),
        input: z.unknown().optional(),
      }),
    )
    .optional()
    .default([]),
});
/** A card madison-agentd is waiting on in a chat: a question, a permission (with its tool and input) or a plan. */
export type AgentOpenRequest = z.infer<typeof openRequestsSchema>['openRequests'][number];

/** The cards a chat is waiting on, as madison-agentd holds them (`GET /sessions/:id`): what staff see and answer. */
export async function getAgentOpenRequests({ sessionId }: { sessionId: string }): Promise<AgentOpenRequest[]> {
  return (await callJson({ path: sessionPath(sessionId), method: 'GET' }, openRequestsSchema)).openRequests;
}

// A service from before the field, or a runtime that this app does not know, gives null.
const sessionRuntimeSchema = z.object({
  runtime: z.enum(MODEL_PROVIDERS).nullable().optional().catch(null),
  session: z
    .object({ provider: z.enum(MODEL_PROVIDERS), model: z.string().nullable() })
    .optional()
    .catch(undefined),
});

/**
 * The runtime that a chat's next turn runs on (`GET /sessions/:id`, field `runtime`): a chat keeps the runtime its conversation started
 * on. Null from a service that does not say. `chosen`: the provider and the model that a person chose for this chat.
 */
export async function readAgentSessionRuntime({
  sessionId,
}: {
  sessionId: string;
}): Promise<{ runtime: ModelProvider | null; chosen: ChatModelChoice | null }> {
  const { runtime, session } = await callJson({ path: sessionPath(sessionId), method: 'GET' }, sessionRuntimeSchema);
  return { runtime: runtime ?? null, chosen: session ? { provider: session.provider, model: session.model } : null };
}

export async function resolveAgentRequest({
  sessionId,
  requestId,
  resolution,
  userEmail,
}: {
  sessionId: string;
  requestId: string;
  resolution: ChatResolution;
  userEmail: string;
}): Promise<void> {
  // madison-agentd takes no other key; shownInput is only for the web app's own approval check.
  const answer = resolution.kind === 'permission' ? (({ shownInput: _shown, ...rest }) => rest)(resolution) : resolution;
  await callJson(
    { path: `${sessionPath(sessionId)}/requests/${encodeURIComponent(requestId)}`, method: 'POST', body: { ...answer, userEmail } },
    z.unknown(),
  );
}

export async function setAgentMode({
  sessionId,
  permissionMode,
}: {
  sessionId: string;
  permissionMode: AgentSession['permissionMode'];
}): Promise<AgentSession> {
  return (await callJson({ path: `${sessionPath(sessionId)}/mode`, method: 'POST', body: { permissionMode } }, sessionEnvelopeSchema))
    .session;
}

/** The provider and the model of a chat from its next message on; a 409 when the chat has a conversation on another provider. */
export async function setAgentModel({ sessionId, provider, model }: { sessionId: string } & ChatModelChoice): Promise<void> {
  await callJson({ path: `${sessionPath(sessionId)}/model`, method: 'POST', body: { provider, model } }, sessionEnvelopeSchema);
}

/**
 * A staff decision on the knowledge files Madison staged in the conversation: approve commits, reject discards. `seen`: for an approve, the
 * version of the set that the person saw. A service from before it knows no such field, and publishes nothing.
 */
export async function decideAgentStaged({
  sessionId,
  decision,
  userEmail,
  seen,
}: {
  sessionId: string;
  decision: 'approve' | 'reject';
  userEmail: string;
  seen?: string;
}): Promise<void> {
  const body = { decision, userEmail, ...(seen === undefined ? {} : { seen }) };
  try {
    await callJson({ path: `${sessionPath(sessionId)}/staged`, method: 'POST', body }, z.unknown());
  } catch (error) {
    if (seen === undefined || !(error instanceof ApiError) || error.status !== 400) throw error;
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message:
        "Madison's app and her agent service have different versions, so nothing was published. The owner updates both with `npx @zernio/madison@latest update`. Then reload the page and publish",
    });
  }
}

const adChangeDiffEntrySchema = z.object({
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  beforeAvailable: z.boolean(),
  added: z.array(z.unknown()).optional(),
  removed: z.array(z.unknown()).optional(),
});
const stagedAdChangeSchema = z.object({
  id: z.string(),
  type: z.string(),
  platform: z.string(),
  adAccountId: z.string(),
  targetId: z.string().nullable(),
  targetName: z.string().nullable(),
  creates: z.boolean(),
  createdAt: z.string(),
  diff: z.array(adChangeDiffEntrySchema),
  /** Names these values: an approve sends it back, and is refused when the change has another one by then. Absent when they were not read. */
  version: z.string().optional(),
  /** Only on a write staged as its request (type `operation`): which write, so a delete reads as one. */
  request: z.object({ operation: z.string(), method: z.string(), path: z.string() }).nullish(),
  /** Zernio did not give the change's values; `diff` then holds one entry that says so. */
  unread: z.boolean().optional(),
  /**
   * Zernio's status of the change (API v2: staged, confirming, confirmed, failed, expired; more may come). Absent on
   * API v1 and from older services: the change is then staged.
   */
  status: z.string().nullish(),
  /** When Zernio drops the change unless someone decides (API v2). */
  expiresAt: z.string().nullish(),
  /** Why a failed change failed, in Zernio's words (API v2). */
  errorMessage: z
    .string()
    .nullish()
    .transform((said) => said && (relayedWords(said) ?? 'Zernio gave no reason that Madison can show. Check the ad account.'))
    .optional(),
});
const stagedAdChangesSchema = z.object({ changes: z.array(stagedAdChangeSchema) });
/** An ad change Madison staged, with its before and after per value. */
export type MadisonStagedAdChange = z.infer<typeof stagedAdChangeSchema>;

const alsoInSchema = z.object({ alsoIn: z.record(z.string(), z.array(z.string())) });
/** By change, the other chats that staged one for the same campaign, from the cloud's workspace object; none when the list does not say. */
export function parseAlsoIn(body: unknown): Record<string, string[]> {
  const parsed = alsoInSchema.safeParse(body);
  return parsed.success ? parsed.data.alsoIn : {};
}

/** Zernio's list of staged changes, as the agent service or the cloud's workspace object passes it on; null when it is not one. */
export function parseStagedAdChanges(body: unknown): MadisonStagedAdChange[] | null {
  const parsed = stagedAdChangesSchema.safeParse(body);
  return parsed.success ? parsed.data.changes : null;
}

/** The answer to a decision: Zernio's status and body as they came. */
export type AdChangeDecision = {
  status: number;
  body: unknown;
  asked: boolean;
  change: MadisonStagedAdChange | null;
  changeStatus: string | null;
};

/** The change that a confirm was sent for, as the server read it right before; null when the answer has none (an older service). */
export const parseConfirmedAdChange = (change: unknown): MadisonStagedAdChange | null =>
  parseStagedAdChanges({ changes: [change] })?.[0] ?? null;

/** The ad changes one conversation staged and nobody has decided on yet, newest first. */
export async function listAgentAdChanges({ sessionId }: { sessionId: string }): Promise<MadisonStagedAdChange[]> {
  const request = { path: `${sessionPath(sessionId)}/ad-changes`, method: 'GET', timeoutMs: AD_CHANGES_TIMEOUT_MS } as const;
  return (await callJson(request, stagedAdChangesSchema, wordsOfZernio)).changes;
}

/** The agent service passes Zernio's answer on as it is (`{ error: "..." }`); its own errors have the form of all its routes. */
const wordsOfZernio: OwnError = (status, body) =>
  typeof (body as { error?: unknown }).error === 'string' ? adChangesNotRead(status, body) : null;

/** Why the staged changes could not be read. A login that Zernio refuses is no 401 here: the page would take it for the person's own. */
export function adChangesNotRead(status: number, body: unknown): ApiError {
  return new ApiError({
    code: status === 503 ? ErrorCodes.TEMPORARILY_UNAVAILABLE : ErrorCodes.INTERNAL_ERROR,
    status: status === 503 ? 503 : 502,
    message:
      status === 401
        ? 'Zernio does not accept this Madison. Check Zernio in Settings.'
        : relayedText({
            where: `staged ad changes, answer ${status}`,
            said: (body as { error?: unknown } | null)?.error,
            text: 'Madison could not read the staged ad changes. Try again in a minute.',
            log: (line) => logger.error(line),
          }),
  });
}

const adChangeResultSchema = z.object({
  changeId: z.string(),
  /** A state of a newer service that is not known here reads as not asked. */
  state: z.enum(['done', 'failed', 'unknown', 'not_sent', 'waiting', 'in_progress', 'later']).catch('later'),
  /** Why it failed or was not sent, and what to do, for a person. */
  reason: z.string().optional(),
});
/** How a confirmed change stands: ended (`not_sent`: nothing was written), `waiting` in Madison, in progress, or `later` when Zernio was not asked or gave no answer. */
export type AdChangeResult = z.infer<typeof adChangeResultSchema>;

/** The results in an answer of the agent service or of the cloud's workspace object; none when it is another answer. */
export function parseAdChangeResults(body: unknown): AdChangeResult[] {
  const parsed = z.object({ results: z.array(adChangeResultSchema) }).safeParse(body);
  return parsed.success ? parsed.data.results : [];
}

/** Zernio is asked for some of them, and each one can take some seconds. The service keeps what it read when nobody waits any more. */
const AD_CHANGE_RESULTS_TIMEOUT_MS = 30_000;

/** How confirms stand that had not ended. None from a service from before this route. */
export async function readAgentAdChangeResults(
  confirms: { changeId: string; jobId: string | null; batchId: string | null }[],
  agent: AgentEndpoint = requireAgentEndpoint(),
): Promise<AdChangeResult[]> {
  const send = (asked: object[]) =>
    agentFetch(agent, {
      path: '/ad-change-results',
      method: 'POST',
      body: { confirms: asked },
      signal: AbortSignal.timeout(AD_CHANGE_RESULTS_TIMEOUT_MS),
    });
  const alone = confirms.map(({ changeId, jobId }) => ({ changeId, jobId }));
  let response = await send(confirms.map(({ batchId }, at) => ({ ...alone[at], ...(batchId ? { batchId } : {}) })));
  // A service from before the batches refuses the field, and more than 50. It reads each change itself.
  if (await isOwnBadRequest(response)) response = await send(alone.slice(0, 50));
  return response.ok ? parseAdChangeResults(await response.json().catch(() => null)) : [];
}

/** Changes that a person confirmed together, kept by the agent side, which has sent nothing yet. */
export type PreparedAdChanges = {
  batchId: string;
  /** Each change as it was read. `waits`: it goes after others of its ad account. */
  accepted: { change: MadisonStagedAdChange; waits: boolean }[];
  /** Zernio's or Madison's own refusal of one of them, as an answer to one decision. */
  refused: { changeId: string; status: number; body?: unknown }[];
};
const preparedSchema = z.discriminatedUnion('oneByOne', [
  z.object({ oneByOne: z.literal(true) }),
  z.object({
    oneByOne: z.literal(false),
    batchId: z.string(),
    accepted: z.array(z.object({ change: stagedAdChangeSchema, waits: z.boolean() })),
    refused: z.array(z.object({ changeId: z.string(), status: z.number(), body: z.unknown() })),
  }),
]);
/** The answer of the agent service or of the cloud's workspace object. Null: this Zernio takes one change at a time. */
export function parsePreparedAdChanges(body: unknown): PreparedAdChanges | null {
  const parsed = preparedSchema.safeParse(body);
  if (!parsed.success) throw badAnswer('the agent side answered the confirmed ad changes with an unexpected shape');
  if (parsed.data.oneByOne) return null;
  const { batchId, accepted, refused } = parsed.data;
  return { batchId, accepted, refused };
}

/** Compares and keeps changes that a person confirmed together. Null: the service cannot send them together, so they go one by one. */
export async function prepareAgentAdChanges(input: {
  changes: { changeId: string; seen: string }[];
  userEmail: string;
}): Promise<PreparedAdChanges | null> {
  const request = { path: '/ad-change-batches', method: 'POST', body: input, timeoutMs: AD_CHANGES_TIMEOUT_MS } as const;
  try {
    return parsePreparedAdChanges(await callJson(request, z.unknown()));
  } catch (error) {
    // A service from before this route.
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** Sends them. A batch that is gone was given back: the results say so. */
export async function startAgentAdChanges(batchId: string): Promise<void> {
  try {
    await callJson({ path: `/ad-change-batches/${encodeURIComponent(batchId)}/start`, method: 'POST', body: {} }, z.unknown());
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
}

/** Takes back those that are not sent yet: their ids. */
export async function stopAgentAdChanges(confirms: { changeId: string; batchId: string }[]): Promise<string[]> {
  const request = { path: '/ad-change-batches/stop', method: 'POST', body: { confirms } } as const;
  return (await callJson(request, z.object({ stopped: z.array(z.string()) }))).stopped;
}

/** Whether the service itself refused the form of a request, before it did anything: its own errors are objects, and Zernio's come as a text. */
async function isOwnBadRequest(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { code?: unknown } | null } | null;
  return body?.error?.code === 'invalid_request';
}

/** The answer for a decision that was sent and got none that says what came of it. */
function lostDecision(error: unknown, decision: 'approve' | 'reject') {
  const next =
    decision === 'approve'
      ? 'This change may be on the ad network. Check the ad account before you try again.'
      : 'It may still be done: reload the list before you try again.';
  const body = { error: reported(error, `Madison did not answer. ${next}`), code: ErrorCodes.INTERNAL_ERROR };
  return { status: 502, body, asked: true, change: null, changeStatus: null };
}

/**
 * A staff decision on one staged ad change: approve writes it to the ad network, reject discards it. The service
 * passes Zernio's own status and body on, so a refusal (the object changed since staging) reaches the caller as it is. `asked`: Zernio may
 * have been asked, so it is not the service's own refusal, which has an error object. A request that left and got no answer is a 502 with
 * `asked`. `change`: the one that a confirm was sent for. `changeStatus`: Zernio's status of it after a refusal.
 */
export async function decideAgentAdChange({
  changeId,
  decision,
  userEmail,
  seen = null,
}: {
  changeId: string;
  decision: 'approve' | 'reject';
  userEmail: string;
  /** The `version` of the change that the person saw: an approve is refused when the change has another one now. */
  seen?: string | null;
}): Promise<AdChangeDecision> {
  const target = requireAgentEndpoint();
  let response: Response;
  try {
    response = await agentFetch(target, {
      path: `/ad-changes/${encodeURIComponent(changeId)}`,
      method: 'POST',
      body: { decision, userEmail, ...(seen ? { seen } : {}) },
      signal: AbortSignal.timeout(AD_CHANGES_TIMEOUT_MS),
    });
  } catch (error) {
    if (wasNeverSent(error)) throw notReached(error);
    return lostDecision(error, decision);
  }
  // A proxy sends the request to its login page: the service did not get it.
  if (response.status >= 300 && response.status < 400) throw notReached(new Error(`madison-agentd answered ${response.status}`));
  const body: unknown = await response.json().catch(() => null);
  // The service always answers with an object: a page of a proxy says nothing about the change.
  if (response.ok && (typeof body !== 'object' || body === null))
    return lostDecision(new Error(`madison-agentd answered ${response.status} with no JSON object`), decision);
  const { error, confirmed, changeStatus } = (body ?? {}) as { error?: unknown; confirmed?: unknown; changeStatus?: unknown };
  // The service's own refusal. A change that Zernio confirmed has `error: null`, and an error that the service did not expect can come
  // after the confirm.
  const own = typeof error === 'object' && error !== null ? (error as { code?: unknown }) : null;
  const refused = own !== null && (response.status < 500 || own.code === 'busy');
  return {
    status: response.status,
    body,
    asked: !refused,
    change: parseConfirmedAdChange(confirmed),
    changeStatus: typeof changeStatus === 'string' ? changeStatus : null,
  };
}

/**
 * Takes the chat back to just before one of its user messages (`POST /sessions/:id/rewind`): that message and every
 * event after it stop counting, for the transcript and for Madison. A service that does not have the route yet
 * removes nothing, and the caller gets a 503 that says so.
 */
export async function rewindAgentSession({ sessionId, messageId }: { sessionId: string; messageId: string }): Promise<{ seq: number }> {
  try {
    return await callJson({ path: `${sessionPath(sessionId)}/rewind`, method: 'POST', body: { messageId } }, messageAcceptedSchema);
  } catch (error) {
    if (error instanceof NoSuchRouteError) {
      throw new ApiError({
        code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
        status: 503,
        message: 'Madison cannot edit messages yet: its service has not been updated. Nothing was removed.',
      });
    }
    throw error;
  }
}

export async function interruptAgentSession({ sessionId }: { sessionId: string }): Promise<void> {
  await callJson({ path: `${sessionPath(sessionId)}/interrupt`, method: 'POST', body: {} }, z.unknown());
}

/** The chat is deleted: madison-agentd stops it and keeps its log and staged edits, so it can be restored. */
export async function closeAgentSession({ sessionId }: { sessionId: string }): Promise<void> {
  await callJson({ path: sessionPath(sessionId), method: 'DELETE' }, z.unknown());
}

/** A deleted chat is restored: madison-agentd makes it idle again. A 404 means it purged the chat already. */
export async function reopenAgentSession({ sessionId }: { sessionId: string }): Promise<void> {
  await callJson({ path: `${sessionPath(sessionId)}/reopen`, method: 'POST' }, z.unknown());
}

/**
 * The chat is deleted for good: madison-agentd removes its log, its worktree with the staged edits, and the files of its
 * conversations. When it cannot remove them, it keeps the chat and answers with an error.
 * `ifClosed` makes it refuse with a 409 a session that is not closed, as one just restored is.
 */
export async function purgeAgentSession({ sessionId, ifClosed = false }: { sessionId: string; ifClosed?: boolean }): Promise<void> {
  await callJson({ path: `${sessionPath(sessionId)}?purge=true${ifClosed ? '&ifClosed=true' : ''}`, method: 'DELETE' }, z.unknown());
}

/** The skills, tools, assets and knowledge files a chat message can name with `/` and `@`. */
export async function readAgentCatalog(): Promise<ChatCatalog> {
  return callJson({ path: '/catalog', method: 'GET' }, chatCatalogSchema);
}

/** The files of Madison's knowledge base and the links between them, as the live checkout holds them. */
export async function readAgentBrain(): Promise<Brain> {
  return callJson({ path: '/brain', method: 'GET' }, brainSchema);
}

/**
 * The agent for a job that staff start by hand. Without a Claude login the job would only wait, with nothing on the page
 * that says why, so it is refused with the reason.
 */
export async function requireSignedInAgent(): Promise<AgentEndpoint> {
  const agent = requireAgentEndpoint();
  if (await agentNeedsLogin(agent)) {
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message:
        'Madison needs its login first: to Claude, to OpenAI on a Codex install, or a Gemini key on a Gemini install. Settings > Connections shows how.',
    });
  }
  return agent;
}

// A page waits for this answer, which the service has ready.
const LOGIN_READ_TIMEOUT_MS = 8_000;

/** Only a version number: the page shows it. Anything else is no version. */
const claudeCodeSchema = z.object({
  installed: z.boolean(),
  version: z
    .string()
    .regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/)
    .nullable()
    .catch(null),
});

const agentStateSchema = agentGateSchema.extend({
  zernioKey: z.boolean().optional(),
  claudeCode: claudeCodeSchema.optional().catch(undefined),
});

/**
 * What madison-agentd last knew (`GET /health`): its Claude login, Claude Code and its version, whether it has a Zernio key for
 * the agent's tools, and the login that its runtime needs (`modelLoginOf`: Claude's, or Codex's on a Codex install). Each is null
 * from a service that does not say.
 */
export async function readAgentState(): Promise<{
  login: AgentLogin | null;
  claudeCode: z.infer<typeof claudeCodeSchema> | null;
  zernioKey: boolean | null;
  model: ModelLogin;
}> {
  const answer = await callJson({ path: '/health', method: 'GET', timeoutMs: LOGIN_READ_TIMEOUT_MS }, agentStateSchema);
  return {
    login: answer.login ?? null,
    claudeCode: answer.claudeCode ?? null,
    zernioKey: answer.zernioKey ?? null,
    model: modelLoginOf(answer),
  };
}

export const readAgentLogin = async (): Promise<AgentLogin | null> => (await readAgentState()).login;

// After a refused login the check sends Claude one short message.
const LOGIN_CHECK_TIMEOUT_MS = 70_000;

/** The ad account a person chose for one platform, as `madison.yaml` names it. */
export interface ChosenAdAccount {
  customerId: string;
  socialAccountId: string;
  profileId: string;
  currency: string;
  timeZone: string;
}

/** `agentKnows` is false when the agent's own list of ad accounts, in the company's `CLAUDE.md`, could not change. */
const savedSchema = z.object({ ok: z.literal(true), agentKnows: z.boolean() });
export type SavedAdAccount = z.infer<typeof savedSchema>;
const undoneSchema = savedSchema.extend({ undone: z.boolean() });
/** The service can wait for its other work in the company folder, then takes new commits from the remote, pushes, and asks the remote again when the push fails: at most a minute each. */
const COMPANY_SAVE_TIMEOUT_MS = 260_000;
const companyAccountPath = (platform: MadisonPlatform) => `/company/ad-accounts/${platform}`;

/** Has madison-agentd write the ad account in the company's `madison.yaml`. The web app has that folder read-only. */
export async function saveCompanyAdAccount(platform: MadisonPlatform, account: ChosenAdAccount): Promise<SavedAdAccount> {
  return callJson({ path: companyAccountPath(platform), method: 'PUT', body: account, timeoutMs: COMPANY_SAVE_TIMEOUT_MS }, savedSchema);
}

/**
 * Takes back the choice of this ad account over this connection, with the whole entry of before. False when the service does not know what was there before,
 * or is an older one without this route: then nothing changed.
 */
export async function undoCompanyAdAccount(
  platform: MadisonPlatform,
  { customerId, socialAccountId }: { customerId: string; socialAccountId: string },
): Promise<boolean> {
  const path = `${companyAccountPath(platform)}/${encodeURIComponent(customerId)}?socialAccountId=${encodeURIComponent(socialAccountId)}`;
  try {
    const { undone } = await callJson({ path, method: 'DELETE', timeoutMs: COMPANY_SAVE_TIMEOUT_MS }, undoneSchema);
    return undone;
  } catch (error) {
    if (error instanceof NoSuchRouteError) return false;
    throw error;
  }
}

/** The service refuses to take the only ad account away, but for `undo`: a choice that was made just now goes back to none. */
export async function removeCompanyAdAccount(platform: MadisonPlatform, { undo = false } = {}): Promise<SavedAdAccount> {
  const path = `${companyAccountPath(platform)}${undo ? '?undo=1' : ''}`;
  return callJson({ path, method: 'DELETE', timeoutMs: COMPANY_SAVE_TIMEOUT_MS }, savedSchema);
}

const workspaceNameSchema = z.object({ ok: z.literal(true), workspace: z.object({ id: z.string(), name: z.string().nullable() }) });

/** Has madison-agentd write the company's name in its `madison.yaml`. Only a self-hosted agent service has this route. The id is not sent: it never changes. */
export async function saveCompanyWorkspaceName(name: string): Promise<z.infer<typeof workspaceNameSchema>['workspace']> {
  return (
    await callJson({ path: '/company/workspace', method: 'PUT', body: { name }, timeoutMs: COMPANY_SAVE_TIMEOUT_MS }, workspaceNameSchema)
  ).workspace;
}

// The service can be in the middle of a question of its own; each takes at most 10 seconds.
const KEY_TAKE_TIMEOUT_MS = 25_000;
const takenSchema = z.object({ taken: z.boolean() });

/** Has madison-agentd ask this app for the Zernio key that a person typed. The key is not in this request. False when it did not take it. */
export async function tellAgentZernioKeyChanged(): Promise<boolean> {
  return (await callJson({ path: '/zernio-key/changed', method: 'POST', timeoutMs: KEY_TAKE_TIMEOUT_MS }, takenSchema)).taken;
}

/**
 * Has madison-agentd ask this app for the Anthropic API key that a person typed, or learn that it is gone. The key is not in this
 * request. False when it did not take it.
 */
export async function tellAgentAnthropicKeyChanged(): Promise<boolean> {
  return (await callJson({ path: '/anthropic-key/changed', method: 'POST', timeoutMs: KEY_TAKE_TIMEOUT_MS }, takenSchema)).taken;
}

/** Has madison-agentd ask this app for the person's own MCP servers again. False when it did not take them. */
export async function tellAgentMcpServersChanged(): Promise<boolean> {
  return (await callJson({ path: '/mcp-servers/changed', method: 'POST', timeoutMs: KEY_TAKE_TIMEOUT_MS }, takenSchema)).taken;
}

const mcpTestSchema = z.union([
  z.object({
    ok: z.literal(true),
    tools: z.array(
      z.object({ name: z.string(), remote: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()) }),
    ),
  }),
  z.object({ ok: z.literal(false), problem: z.enum(CUSTOM_PROBLEMS) }),
]);

/** The tools of a person's own MCP server, or a fixed word for what is wrong. madison-agentd makes the connection, and keeps nothing of this. */
export async function testAgentMcpServer(server: {
  url: string;
  headers: Record<string, string>;
  ownNetwork: boolean;
}): Promise<z.infer<typeof mcpTestSchema>> {
  // The service ends the test itself after CUSTOM_LIMITS.testMs.
  return callJson(
    { path: '/mcp-servers/test', method: 'POST', body: server, timeoutMs: CUSTOM_LIMITS.testMs + REQUEST_TIMEOUT_MS / 2 },
    mcpTestSchema,
  );
}

/**
 * What madison-agentd says of its model provider and of the Codex sign-in (`GET /health`). Each is null from a service that does
 * not say.
 */
export async function readAgentProvider(): Promise<{ provider: AgentProvider | null } & AgentCodexState> {
  const answer = await callJson({ path: '/health', method: 'GET', timeoutMs: LOGIN_READ_TIMEOUT_MS }, agentProviderAnswerSchema);
  const { provider, defaultModels, codexLogin, codexLoginRefused, codexKeyRefused, codexEndpoint, codexKey, geminiKey, lastCall } = answer;
  const { openrouterKey, openrouterTest } = answer;
  return {
    provider: provider ?? null,
    defaultModels: defaultModels ?? {},
    codexLogin: codexLogin ?? null,
    codexLoginRefused: codexLogin === 'refused' ? (codexLoginRefused ?? null) : null,
    codexKeyRefused: codexKeyRefused === true,
    // Sent (true) only while Codex is started and goes to an endpoint; an agent from before never sends it, so no field says nothing.
    codexEndpoint: codexEndpoint === true ? true : null,
    codexSendsNoKey: codexKey === null ? true : codexKey === undefined ? null : false,
    geminiSendsNoKey: geminiKey === null ? true : geminiKey === undefined ? null : false,
    openRouterSendsNoKey: openrouterKey === null ? true : openrouterKey === undefined ? null : false,
    openRouterTest: openrouterTest ?? null,
    lastCall: lastCall ?? {},
  };
}

/**
 * The tool test of a model of OpenRouter: starts it again, or lets a model that did not pass it work with reads only. The state comes with
 * `readAgentProvider`. False when the service has no such model to test.
 */
export async function tellAgentOpenRouterModel(input: { action: 'test' | 'read-only'; model: string }): Promise<boolean> {
  return (await callJson({ path: '/openrouter/model', method: 'POST', body: input, timeoutMs: KEY_TAKE_TIMEOUT_MS }, takenSchema)).taken;
}

/**
 * Has madison-agentd ask this app again for the model choice and the keys of the providers. No key is in this request. False when
 * it did not take them (a service from before the route says no such route: the caller catches that).
 */
export async function tellAgentModelChoiceChanged(): Promise<boolean> {
  return (await callJson({ path: '/model-choice/changed', method: 'POST', timeoutMs: KEY_TAKE_TIMEOUT_MS }, takenSchema)).taken;
}

/** One line that a person copies in a terminal: visible characters and spaces only, so it cannot hide a second command. */
const codexAnswerSchema = z.object({
  // A value of a newer service that this app does not know is "not checked", not a failed answer.
  codexLogin: codexLoginSchema.catch('unknown'),
  signInCommand: z
    .string()
    .regex(/^[\x20-\x7e]{1,600}$/)
    .nullable()
    .catch(null),
});
type CodexSignIn = z.infer<typeof codexAnswerSchema>;

/** The last Codex sign-in that madison-agentd saw, and the command that signs Codex in there. It runs nothing. */
export async function readAgentCodexSignIn(): Promise<CodexSignIn> {
  return callJson({ path: '/codex-login', method: 'GET', timeoutMs: LOGIN_READ_TIMEOUT_MS }, codexAnswerSchema);
}

/** Has madison-agentd run `codex login status` now. Only the kind of sign-in comes back. */
export async function checkAgentCodexLogin(): Promise<CodexLogin> {
  return (await callJson({ path: '/codex-login/check', method: 'POST', timeoutMs: KEY_TAKE_TIMEOUT_MS }, codexAnswerSchema)).codexLogin;
}

const deviceAnswerSchema = z.object({ signIn: codexDeviceSignInSchema });
/** Codex prints its link and code within 30 seconds (codex-login.ts), or the service gives up. */
const DEVICE_START_TIMEOUT_MS = 40_000;

/** The device sign-in of Codex that runs in madison-agentd, if any: the link and the code while it waits, or how it ended. */
export async function readAgentCodexDeviceSignIn(): Promise<CodexDeviceSignIn> {
  return (await callJson({ path: '/codex-login/device', method: 'GET', timeoutMs: LOGIN_READ_TIMEOUT_MS }, deviceAnswerSchema)).signIn;
}

/** Has madison-agentd start Codex's device sign-in (`codex login --device-auth`), or give the one that runs. */
export async function startAgentCodexDeviceSignIn(): Promise<CodexDeviceSignIn> {
  return (await callJson({ path: '/codex-login/device', method: 'POST', timeoutMs: DEVICE_START_TIMEOUT_MS }, deviceAnswerSchema)).signIn;
}

/** Has madison-agentd stop the device sign-in that runs. */
export async function cancelAgentCodexDeviceSignIn(): Promise<CodexDeviceSignIn> {
  return (await callJson({ path: '/codex-login/device/cancel', method: 'POST', timeoutMs: LOGIN_READ_TIMEOUT_MS }, deviceAnswerSchema))
    .signIn;
}

/** Has madison-agentd check its Claude login now. */
export async function checkAgentLogin(): Promise<AgentLogin | null> {
  return (
    (await callJson({ path: '/login/check', method: 'POST', timeoutMs: LOGIN_CHECK_TIMEOUT_MS }, agentLoginAnswerSchema)).login ?? null
  );
}

/** The same right after a person logged in: Claude must also answer one short message with that login. */
export async function proveAgentLogin(): Promise<{ login: AgentLogin | null; proof: AgentLoginProof }> {
  const { login, proof } = await callJson(
    { path: '/login/check?prove=1', method: 'POST', timeoutMs: LOGIN_CHECK_TIMEOUT_MS },
    agentLoginProofSchema,
  );
  return { login: login ?? null, proof };
}

const brainTextSchema: z.ZodType<CompanyFile> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), path: z.string(), size: z.number(), markdown: z.boolean(), content: z.string() }),
  z.object({ kind: z.literal('binary'), path: z.string(), size: z.number() }),
  z.object({ kind: z.literal('too_big'), path: z.string(), size: z.number() }),
]);

/** The text of one file of the Brain map. The service reads only the files of its map. */
export async function readAgentBrainText({ path }: { path: string }): Promise<CompanyFile> {
  return callJson({ path: `/brain/text?path=${encodeURIComponent(path)}`, method: 'GET' }, brainTextSchema);
}

/** One file of the agent's assets folder, not read yet. Only the connect is timed out: how fast the rest goes is up to who reads it. */
export async function openAgentAsset({ path }: { path: string }): Promise<Response> {
  return callStream({ path: `/brain/asset?path=${encodeURIComponent(path)}` });
}

/**
 * The zip of the company brain, not read yet (`GET /company/brain/export`). A 404 where this install cannot export one. An export
 * that stops half way fails the download: a cut zip must not look like a whole one.
 */
export async function openAgentBrainExport(): Promise<Response> {
  return callStream({ path: '/company/brain/export' });
}

// An import reads and compares every file of the zip, and the apply writes, commits and may push them.
const BRAIN_IMPORT_TIMEOUT_MS = 180_000;
const importPlanAnswerSchema = z.object({ plan: importPlanSchema });
const importResultAnswerSchema = z.object({ result: importResultSchema });
const undoResultAnswerSchema = z.object({ result: undoResultSchema });

/** Takes back the import `commit` (`mode=undo`): only while it is the last commit of the company folder, else a 409. */
export async function undoAgentBrainImport(commit: string): Promise<UndoResult> {
  const query = new URLSearchParams({ mode: 'undo', commit });
  return (
    await callJson({ path: `/company/brain/import?${query}`, method: 'POST', timeoutMs: BRAIN_IMPORT_TIMEOUT_MS }, undoResultAnswerSchema)
  ).result;
}

/** What an import of `zip` would do; madison-agentd checks the zip and changes nothing. */
export async function previewAgentBrainImport(zip: Uint8Array<ArrayBuffer>): Promise<ImportPlan> {
  return (
    await callJson(
      { path: '/company/brain/import?mode=preview', method: 'POST', zip, timeoutMs: BRAIN_IMPORT_TIMEOUT_MS },
      importPlanAnswerSchema,
    )
  ).plan;
}

/** The import of `zip`, as the preview with this `token` showed it. A 409 when the zip or the brain changed since. */
export async function applyAgentBrainImport(zip: Uint8Array<ArrayBuffer>, mode: BrainImportMode, token: string): Promise<ImportResult> {
  const query = new URLSearchParams({ mode, token });
  return (
    await callJson(
      { path: `/company/brain/import?${query}`, method: 'POST', zip, timeoutMs: BRAIN_IMPORT_TIMEOUT_MS },
      importResultAnswerSchema,
    )
  ).result;
}

/**
 * One image of a chat message (`GET /sessions/:id/images/:messageId/:index`), kept by madison-agentd on this computer
 * (self-hosted). The caller passes ids it has checked; the 404 of an image that is not kept is relayed.
 */
export async function openAgentChatImage({
  sessionId,
  messageId,
  index,
}: {
  sessionId: string;
  messageId: string;
  index: number;
}): Promise<Response> {
  return callStream({ path: `${sessionPath(sessionId)}/images/${encodeURIComponent(messageId)}/${index}` });
}

export async function getAgentJob({ jobId }: { jobId: string }): Promise<AgentJob> {
  return callJson({ path: `/jobs/${jobId}`, method: 'GET' }, jobAnswerSchema);
}
