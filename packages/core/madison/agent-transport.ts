export interface AgentEndpoint {
  baseUrl: string;
  token: string;
  /** Sent with every request, for a proxy in front of the agent; madison-agentd itself only checks the bearer. */
  headers?: Record<string, string>;
  /**
   * The app madison-agentd writes back to for what this caller starts (chats, jobs), by its
   * name in the agent's config, for example `madison`. Unset, the agent writes back to its default app (`DEFAULT_CALLBACK_APP`).
   */
  callbackApp?: string;
}

export interface AgentEnv {
  MADISON_AGENT_URL?: string;
  MADISON_AGENT_TOKEN?: string;
  /** Extra headers for a proxy in front of the agent, as a JSON object: `{"X-Proxy-Key":"..."}`. */
  MADISON_AGENT_HEADERS?: string;
  /** Set it only once madison-agentd knows that app: the agent refuses a request that names an app it does not have. */
  MADISON_AGENT_CALLBACK_APP?: string;
}

/** Headers the request sets itself, or that belong to the connection: `fetch` drops or refuses them. */
const RESERVED_HEADERS = [
  'Authorization',
  'Content-Type',
  'Content-Length',
  'Transfer-Encoding',
  'Connection',
  'Keep-Alive',
  'Upgrade',
  'Expect',
  'Host',
  'TE',
  'Trailer',
];

/** The headers of `MADISON_AGENT_HEADERS`. A wrong value throws, and the error does not show it: it can hold a secret. */
function extraHeadersFrom(json: string | undefined): Record<string, string> | undefined {
  if (!json?.trim()) return undefined;
  const refuse = (problem: string) => new Error(`MADISON_AGENT_HEADERS ${problem}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw refuse('is not valid JSON');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.values(parsed).some((value) => typeof value !== 'string')
  ) {
    throw refuse('must be a JSON object with text values');
  }
  const headers = parsed as Record<string, string>;
  let checked: Headers;
  try {
    checked = new Headers(headers);
  } catch {
    throw refuse('has a name or a value that an HTTP header cannot have');
  }
  const reserved = RESERVED_HEADERS.find((name) => checked.has(name));
  if (reserved) throw refuse(`cannot set ${reserved}`);
  return headers;
}

/** `fetch` would refuse such a token too, with an error that shows it. */
function checkToken(token: string): void {
  try {
    new Headers({ Authorization: `Bearer ${token}` });
  } catch {
    throw new Error('MADISON_AGENT_TOKEN has a character that an HTTP header cannot have');
  }
}

/**
 * Null when the URL or the token is missing, which keeps the agent off. Throws on a token or a `MADISON_AGENT_HEADERS`
 * that no request can carry; the error names the setting and does not show its value.
 */
export function agentEndpointFrom(env: AgentEnv): AgentEndpoint | null {
  if (!env.MADISON_AGENT_URL || !env.MADISON_AGENT_TOKEN) return null;
  checkToken(env.MADISON_AGENT_TOKEN);
  return {
    baseUrl: env.MADISON_AGENT_URL,
    token: env.MADISON_AGENT_TOKEN,
    headers: extraHeadersFrom(env.MADISON_AGENT_HEADERS),
    callbackApp: env.MADISON_AGENT_CALLBACK_APP || undefined,
  };
}

/** A proxy in front of the agent refused a request that carried no extra headers. */
export class MissingAgentHeadersError extends Error {
  constructor() {
    super('MADISON_AGENT_HEADERS is not set: the agent sits behind a proxy that needs it');
    this.name = 'MissingAgentHeadersError';
  }
}

/** The agent answers every request it refuses in JSON, its 401 too, so a 401 or 403 in another form is a proxy's. */
const isProxyRefusal = ({ status, headers }: Response) =>
  (status === 401 || status === 403) && !headers.get('Content-Type')?.includes('json');

/** Throws `MissingAgentHeadersError` when a proxy refuses the request and `MADISON_AGENT_HEADERS` is not set; every other answer is the caller's to read. */
export async function agentFetch(
  endpoint: AgentEndpoint,
  {
    path,
    method = 'GET',
    body,
    zip,
    signal,
  }: {
    path: string;
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    /** A zip file as the body, in place of JSON. */
    zip?: Uint8Array<ArrayBuffer>;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const headers: Record<string, string> = { ...endpoint.headers, Authorization: `Bearer ${endpoint.token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (zip !== undefined) headers['Content-Type'] = 'application/zip';
  // A proxy that checks who calls can answer a missing or expired key with a redirect to its login page; that is a failure, not a page to follow.
  const response = await fetch(`${endpoint.baseUrl.replace(/\/$/, '')}${path}`, {
    method,
    headers,
    body: zip ?? (body === undefined ? undefined : JSON.stringify(body)),
    signal,
    redirect: 'manual',
  });
  if (!endpoint.headers && isProxyRefusal(response)) {
    await response.body?.cancel();
    throw new MissingAgentHeadersError();
  }
  return response;
}

type AgentRequest = Pick<Parameters<typeof agentFetch>[1], 'path' | 'method' | 'body'>;

/** A short title for a chat, from its first message. madison-agentd writes it on the provider of that chat. */
export function agentTitleRequest({ text, sessionId }: { text: string; sessionId: string }): AgentRequest {
  return { path: '/titles', method: 'POST', body: { text, sessionId } };
}

/**
 * One rule draft from a person's words, with the data the run reads in place of tools (the catalogue of the platform, the figures).
 * madison-agentd saves nothing: the answer is a draft for the person.
 */
export function agentRuleDraftRequest(body: {
  text: string;
  userEmail: string;
  customerId: string;
  context: Record<string, unknown>;
}): AgentRequest {
  return { path: '/rules/draft', method: 'POST', body };
}

/**
 * Opens a session under the id the app minted for its row; the app and the scheduler both start chats this way. `app`
 * names where madison-agentd sends the session's events (`AgentEndpoint.callbackApp`); none is its default app.
 */
export function agentSessionRequest(session: {
  id: string;
  userEmail: string;
  permissionMode: 'default' | 'plan';
  provider?: 'claude' | 'codex' | 'gemini' | 'openrouter';
  model?: string | null;
  app?: string;
}): AgentRequest {
  return { path: '/sessions', method: 'POST', body: session };
}

/** Starts a turn in a session; madison-agentd answers 409 while the session already has a turn running or waiting. */
export function agentMessageRequest({
  sessionId,
  ...message
}: {
  sessionId: string;
  messageId: string;
  text: string;
  /** `data` is base64 with no `data:` prefix. */
  images: Array<{ data: string; mediaType: string }>;
  /** The files that the person added, their list as the agent reads it, and the stills of its videos. */
  files?: object[];
  filesNote?: string;
  stills?: Array<{ data: string; mediaType: string }>;
  /** What the app tells the agent with this message; the chat does not show it. */
  note?: string;
  /** The app that sent it through the MCP address, by the name of its key: the agent then runs with no shell. */
  fromApp?: string;
  userEmail: string;
}): AgentRequest {
  return { path: `/sessions/${sessionId}/messages`, method: 'POST', body: message };
}
