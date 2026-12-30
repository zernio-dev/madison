// The outbound hook. The sandbox starts with `enableInternet: false`, so a request
// leaves it only through an intercept of its Durable Object, and every intercept ends here:
// - `ai`: the model APIs of Anthropic, OpenAI and Gemini, sent on to AI Gateway. The hook drops whatever key the program
//   sent, and adds the gateway token and the workspace's own key for that provider, which its owner typed in Settings.
//   AI Gateway stores no provider key: a workspace with no key for the provider gets a refusal that says to add one, and
//   nothing goes to the gateway. A request that asks the provider to fetch from the Internet, or names an object stored
//   there, is refused (model-body.ts).
// - `zernio`: the Zernio MCP server. Every JSON-RPC message is rebuilt and checked with the agent service's own code
//   (mcp-message.ts, zernio-guard.ts): a chat gets the Zernio rule (reads, staged ad writes, staff's Allow for the rest), a
//   job only the ads reads. The token is added per request.
// - `tools`: Madison's own tools of a chat (web-mcp.ts), served here in the Worker: web_fetch, whose page the Worker
//   fetches, never the sandbox (web-fetch.ts), and the tools that the thread draws (a chart, a rule card).
// - `deny`: every other host. Refused.
// A model request may declare one provider-side tool, Anthropic's web search, held to the run's budget (web-search.ts).
// A key or token is read per request from `Secrets` and lives only in this request: never in the sandbox, a log or an
// answer. The path names the run (`/t/<token>/`): a request after the run's CLI ended is refused (and the object stops
// the sandbox after every run).

import {
  error,
  isMessage,
  json,
  MAX_BODY,
  methodRule,
  parseMessages,
  refusal,
  toolNameProblem,
} from '../../../apps/server/src/mcp-message.ts';
import {
  ZERNIO_GATEWAY,
  ZERNIO_TOOL_PREFIX,
  ZERNIO_V2_GATEWAY,
  isZernioRead,
  isZernioStagingCall,
  type ZernioDecision,
  zernioDecision,
  zernioJobDecision,
  zernioCallHosts,
  zernioNotRun,
  zernioSiteRefusal,
} from '../../../apps/server/src/zernio-guard.ts';
import { PLAN_MODE_REFUSAL } from '@madison/chat-tools';
import { companyOf, CONTEXT_MANAGEMENT, lastCallOf, type LastCallWord, noKeyText, refusesOnlyContextManagement } from '@madison/errors';
import { strictStagedChangeIdOf } from '../../../apps/server/src/ad-changes.ts';
import { GEMINI_DEFAULT_MODEL } from '../../../apps/server/src/runtime/gemini-base.ts';
import { AI_HOST, ALLOW_NOT_CHECKED, GATEWAY_PROVIDERS, type GatewayProvider, MAX_MODEL_BODY, TOOLS_HOST, ZERNIO_HOST } from './config.ts';
import { modelBodyProblem, TOO_MANY_VALUES } from './model-body.ts';
import { meterBody, reserveFor } from './model-usage.ts';
import type { ProcessRoom } from './process-room.ts';
import type { HookHost, ModelVerdict, Provider, Reservation, Scope, Secrets } from './ports.ts';
import { ALERTS_PER_MINUTE, shareOfLog } from './log-share.ts';
import { type BodyRead, BodyReader } from './request-body.ts';
import type { Resolve } from './web-fetch.ts';
import { serveTools } from './web-mcp.ts';
import { meterSearches, SEARCHES_USED, searchesAsked, webSearchTools } from './web-search.ts';

/** What the Durable Object gives an intercept when it registers it: trusted, never from the sandbox. */
export type HookProps = { workspaceId: string; route: 'ai' | 'zernio' | 'tools' | 'deny' };

export type HookDeps = {
  secrets: Secrets;
  /** The workspace's Durable Object. */
  host: HookHost;
  /** AI Gateway: account id and gateway name (not secret), and its token (a Worker secret; empty when the gateway is open). */
  gateway: { accountId: string; name: string; token: string };
  /** The Zernio MCP server (default https://mcp.zernio.com/v2/mcp, as the self-hosted mcp-servers.json). */
  zernioMcpUrl: string;
  fetch?: typeof fetch;
  /** One line per refusal or failure: hosts, paths and reasons only, never a key, a token or a message's text. */
  log?: (line: string) => void;
  /** One line for staff: something of Madison's own is broken, and no workspace can fix it. */
  alert?: (line: string) => void;
  /** The time that a body has to come (request-body.ts); tests give a short one. */
  bodyReadMs?: number;
  /** The room of the process; tests give their own. */
  processRoom?: ProcessRoom;
  /** Keeps the Worker alive for work after the response (the count of an answer's tokens, the search budget's give-back). */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** web_fetch's name lookup; default DNS over HTTPS (web-fetch.ts). Tests give a fake. */
  resolve?: Resolve;
};

/** Statuses of a failure between the hook and the provider: the model may have written before it, so its tokens stay. */
const GATEWAY_FAILURES = new Set([502, 504, 524]);
/** The path of Gemini's first model: the one of a run for which nobody chose any. */
const GEMINI_FIRST = `/v1beta/models/${GEMINI_DEFAULT_MODEL}`;
/** Faster than any model writes: the bound of a cut answer's unseen output. */
const TOKENS_PER_SECOND = 1_000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A run's address in the sandbox: `/t/<64 hex>/` and the rest. */
const RUN_PATH = /^\/t\/([0-9a-f]{64})(\/.*)?$/;

/** The calls each provider's CLI makes, and nothing else: the model, token counts and the model list. */
const MODEL_CALLS: Record<GatewayProvider, { method: string; path: RegExp }[]> = {
  anthropic: [
    { method: 'POST', path: /^\/v1\/messages(?:\/count_tokens)?$/ },
    { method: 'GET', path: /^\/v1\/models(?:\/[A-Za-z0-9._-]+)?$/ },
  ],
  openai: [
    { method: 'POST', path: /^\/v1\/(?:responses|chat\/completions)$/ },
    { method: 'GET', path: /^\/v1\/models(?:\/[A-Za-z0-9._-]+)?$/ },
  ],
  'google-ai-studio': [
    { method: 'POST', path: /^\/v1beta\/models\/[A-Za-z0-9._-]+:(?:generateContent|streamGenerateContent|countTokens)$/ },
    { method: 'GET', path: /^\/v1beta\/models(?:\/[A-Za-z0-9._-]+)?$/ },
  ],
};
/** The query fields passed on: Gemini's stream format only. A `key` (Gemini's API key in the query) never passes. */
const MODEL_QUERY: Record<GatewayProvider, Record<string, RegExp>> = {
  anthropic: {},
  openai: {},
  'google-ai-studio': { alt: /^sse$/ },
};
/** Request headers passed on to AI Gateway. Authorization and the providers' key headers are not among them. */
const MODEL_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'anthropic-version',
  'anthropic-beta',
  'openai-beta',
  'user-agent',
  'x-goog-api-client',
];
/** Anthropic betas of provider-side features: MCP connector, web fetch and search, files, code execution, skills, computer use. */
const REFUSED_BETA = /mcp|web-fetch|web-search|files-api|code-execution|skills|computer-use|container/i;
/** Response headers passed back. */
const MODEL_RESPONSE_HEADERS = ['content-type', 'cache-control', 'request-id', 'x-request-id', 'retry-after', 'x-should-retry'];
/** The CLI of each gateway provider, for the workspace's own key. */
const KEY_OF: Record<GatewayProvider, Provider> = { anthropic: 'claude', openai: 'codex', 'google-ai-studio': 'gemini' };

/** MCP request headers passed on; the program's Authorization is not one of them. As the agent service's MCP proxy. */
const MCP_REQUEST_HEADERS = ['accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const MCP_RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control'];
/** The Zernio tools a rule names exactly (as RULED_TOOLS of the agent service, for Zernio). */
const ZERNIO_RULED = [ZERNIO_GATEWAY, ZERNIO_V2_GATEWAY];

const forbidden = (message: string, status = 403): Response =>
  new Response(`${message}\n`, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

/** A key or token goes in a header as it is: visible ASCII only, so no stored value can break or inject a header. */
const HEADER_VALUE = /^[\x21-\x7e]{1,4096}$/;

/**
 * A key or token, read for this request. `none`: the workspace has none, or one that cannot be a header value. `failed`:
 * the read threw (the database, the workspace check); only the error's name is kept, never its message.
 */
async function readSecret(read: () => Promise<string | null>): Promise<{ value: string } | { none: string } | { failed: string }> {
  try {
    const value = await read();
    if (value === null) return { none: 'none stored' };
    return HEADER_VALUE.test(value) ? { value } : { none: 'not a header value' };
  } catch (error) {
    return { failed: error instanceof Error ? error.name : 'unknown' };
  }
}

/** One request from the sandbox. */
export async function handleOutbound(request: Request, props: HookProps, allDeps: HookDeps): Promise<Response> {
  const log = shareOfLog(props.workspaceId, allDeps.log ?? (() => {}));
  const alert = allDeps.alert && shareOfLog(props.workspaceId, allDeps.alert, { most: ALERTS_PER_MINUTE });
  const deps = { ...allDeps, log, alert };
  const url = new URL(request.url);
  // The run's address is left out of the log: the path after it is enough to see what was refused.
  const where = `${request.method} ${url.hostname}${url.pathname.replace(/^\/t\/[^/]*/, '/t/…').slice(0, 120)}`;
  const refuse = (why: string, message = why): Response => {
    log(`outbound ${props.workspaceId} ${props.route}: refused ${where}: ${why}`);
    return forbidden(message);
  };
  /** An address that is not this run's: 421, not 403, which the CLI and the chat take for a key that the provider refused. */
  const misdirected = (why: string, message: string): Response => {
    refuse(why);
    return forbidden(message, 421);
  };
  const unavailable = (why: string, message?: string): Response => {
    log(`outbound ${props.workspaceId} ${props.route}: failed ${where}: ${why}`);
    return new Response(`${message ?? why}\n`, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  };
  if (
    props.route === 'deny' ||
    (props.route === 'ai' && url.hostname !== AI_HOST) ||
    (props.route === 'zernio' && url.hostname !== ZERNIO_HOST) ||
    (props.route === 'tools' && url.hostname !== TOOLS_HOST)
  )
    return misdirected('not an allowed host', "Madison's sandbox reaches only the model gateway, Zernio and Madison's tools.");
  const run = RUN_PATH.exec(url.pathname);
  if (!run) return misdirected('no run in the path', 'This address is not one Madison gave this run.');
  const token = run[1]!;
  const rest = run[2] ?? '/';
  const scope = await deps.host.scopeOf(token);
  if (!scope) return misdirected('no run holds this address', 'This run of Madison has ended: its addresses no longer work.');
  // Before any read of a key or a cap. The object logs it once per run: a line for each would only move the flood to the log.
  if (scope === 'too many')
    return new Response('This run sends too many requests. Wait a few seconds, then try again.\n', {
      status: 429,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '5' },
    });
  if (props.route === 'tools' && rest !== '/mcp') return refuse('not the MCP path');
  // A body needs room of the process, and a large one of the run too (request-body.ts), from before it is read until the answer starts.
  const reader = new BodyReader(deps.host, token, props.workspaceId, deps.bodyReadMs, deps.processRoom);
  const tools = () =>
    serveTools(request, token, props.workspaceId, scope, {
      read: (r, max) => reader.read(r, max, true),
      room: (bytes) => reader.room(bytes),
      webFetch: (t) =>
        deps.host.webFetch ? deps.host.webFetch(t) : Promise.resolve({ ok: false as const, message: 'web_fetch is not set up here.' }),
      siteRefusal: (t, host, from) => deps.host.siteRefusal(t, host, from),
      askPerson: (t, questions) =>
        deps.host.askPerson
          ? deps.host.askPerson(t, questions)
          : Promise.resolve({ ok: false as const, message: 'This tool is not set up here.' }),
      proposePlan: (t, plan) =>
        deps.host.proposePlan
          ? deps.host.proposePlan(t, plan)
          : Promise.resolve({ ok: false as const, message: 'This tool is not set up here.' }),
      noteCall: async (t) => void (await deps.host.noteCall?.(t)),
      runAction: (t, call) =>
        deps.host.runAction ? deps.host.runAction(t, call) : Promise.resolve({ ok: false, text: 'This tool is not set up here.' }),
      publishReport: (t, report) =>
        deps.host.publishReport
          ? deps.host.publishReport(t, report)
          : Promise.resolve({ ok: false as const, message: 'This tool is not set up here.' }),
      showTool: (t, call) =>
        deps.host.showTool
          ? deps.host.showTool(t, call)
          : Promise.resolve({ ok: false as const, message: 'This tool is not set up here.' }),
      fetch: deps.fetch ?? fetch,
      ...(deps.resolve ? { resolve: deps.resolve } : {}),
      log,
      logOpened: allDeps.log,
    });
  const answer = async (): Promise<Response> => {
    try {
      if (props.route === 'tools') return await tools();
      if (props.route === 'ai') return await model(request, url, rest, token, props.workspaceId, scope, deps, reader, refuse, unavailable);
      return await zernio(request, rest, token, props.workspaceId, scope, deps, reader, refuse, unavailable);
    } finally {
      const done = reader
        .done()
        .catch((err: unknown) => log(`outbound ${props.workspaceId}: room not given back (${(err as Error).name})`));
      if (deps.waitUntil) deps.waitUntil(done);
      else await done;
    }
  };
  const answered = answer();
  // Also when the sandbox goes away before its answer: the room is given back all the same.
  deps.waitUntil?.(answered.catch(() => {}));
  return answered;
}

/** Why a body was not read, for the program that sent it. */
const BODY_PROBLEMS: Record<Extract<BodyRead, { problem: string }>['problem'], { status: number; text: string }> = {
  'too large': { status: 413, text: 'The request is too large.' },
  'too many values': { status: 413, text: TOO_MANY_VALUES },
  'no room': { status: 503, text: 'This run sends too many large requests at the same time.' },
  busy: { status: 503, text: 'Madison reads too many large requests at the same time now.' },
  late: { status: 503, text: 'The request did not come in time.' },
  ended: { status: 421, text: 'This run of Madison has ended: its addresses no longer work.' },
};
const notRead = (problem: keyof typeof BODY_PROBLEMS): Response => {
  const { status, text } = BODY_PROBLEMS[problem];
  return forbidden(status === 503 ? `${text} Wait a few seconds, then try again.` : text, status);
};

const LIMITS_NOT_CHECKED = 'Madison could not check this workspace.';

async function model(
  request: Request,
  url: URL,
  rest: string,
  token: string,
  workspaceId: string,
  scope: Scope,
  deps: HookDeps,
  reader: BodyReader,
  forbid: (why: string, message?: string) => Response,
  unavailable: (why: string, message?: string) => Response,
): Promise<Response> {
  /** Tells the run of a refusal of Madison's own: the CLI fails of it as it does of the provider's. `told`: the person's text. */
  const tellRun = async (told: string | null): Promise<void> => {
    await deps.host
      .noteModelRefusal?.(token, told)
      .catch((err: unknown) => deps.log?.(`outbound: refusal not noted (${(err as Error).name})`));
  };
  const refuse = async (why: string, message = why, told: string | null = null): Promise<Response> => {
    await tellRun(told);
    return forbid(why, message);
  };
  /** The same for a check of Madison's own that did not work: the CLI tries it again, and a call that passes ends the note. */
  const notNow = async (why: string, message: string, toCli = `${message} Try again.`): Promise<Response> => {
    await tellRun(`${message} ${scope.kind === 'chat' ? 'Try again in a minute.' : 'Later checks run as planned.'}`);
    return unavailable(why, toCli);
  };
  const segment = /^\/([a-z-]+)(\/.*)$/.exec(rest);
  const provider = GATEWAY_PROVIDERS.find((p) => p === segment?.[1]);
  if (!segment || !provider) return refuse('not a model provider');
  const path = segment[2]!;
  if (!MODEL_CALLS[provider].some((call) => call.method === request.method && call.path.test(path)))
    return refuse('not a model call', `Only the model calls of ${provider} pass here.`);
  const query = new URLSearchParams();
  for (const [name, value] of url.searchParams) if (MODEL_QUERY[provider][name]?.test(value)) query.set(name, value);

  const headers = new Headers();
  for (const name of MODEL_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  // Betas that turn on a provider-side fetch, file store or code run are dropped (the body check refuses their fields too).
  const betas = headers.get('anthropic-beta');
  if (betas !== null) {
    const kept = betas
      .split(',')
      .map((b) => b.trim())
      .filter((b) => b && !REFUSED_BETA.test(b));
    if (kept.length > 0) headers.set('anthropic-beta', kept.join(','));
    else headers.delete('anthropic-beta');
  }
  const { accountId, name, token: gatewayToken } = deps.gateway;
  // The gateway token is Madison's: AI Gateway logs and limits the calls with it, and takes no call without it.
  if (!gatewayToken) return refuse('no gateway token', 'The model gateway is not set up for Madison yet.');
  // A call that makes tokens (not a token count, not the model list) is checked against the workspace's model tokens per
  // day first, and its answer's tokens are counted (model-usage.ts).
  const makesTokens = request.method === 'POST' && !/count_?tokens$/i.test(path);
  // The workspace's own key, read for this request only. With none, the call stops here: AI Gateway holds no key to use.
  let savedAt: number | null = null;
  const read = await readSecret(() => deps.secrets.modelKey(workspaceId, KEY_OF[provider], (at) => void (savedAt = at)));
  if ('failed' in read) return notNow(`key read: ${read.failed}`, "Madison could not read this workspace's key.");
  if ('none' in read) {
    const add = noKeyText(KEY_OF[provider]);
    return refuse(`no workspace key (${read.none})`, add, add);
  }
  const key = read.value;
  headers.set('cf-aig-authorization', `Bearer ${gatewayToken}`);
  // Every answer comes from the provider, which checks this workspace's key: never one that AI Gateway cached for another.
  headers.set('cf-aig-skip-cache', 'true');
  // AI Gateway's log keeps the numbers of a call (model, tokens, cost, status), never its text: the delete of a chat or of a
  // workspace does not reach that log.
  headers.set('cf-aig-collect-log-payload', 'false');
  // AI Gateway logs and limits per workspace with this (tokens per day).
  headers.set('cf-aig-metadata', JSON.stringify({ workspace: workspaceId, kind: scope.kind }));
  if (provider === 'anthropic') headers.set('x-api-key', key);
  else if (provider === 'openai') headers.set('authorization', `Bearer ${key}`);
  else headers.set('x-goog-api-key', key);

  /** The web searches this request holds of the run's budget; `release` gives back what it did not use (null: unknown). */
  let held = 0;
  const release = (used: number | null) => {
    if (held === 0) return;
    const done = deps.host.releaseSearches?.(token, held, used).catch(() => {});
    if (done) deps.waitUntil?.(done);
  };
  /**
   * Reads and checks the body, and writes it again. A function of its own, whose answer no other function here uses: what it holds on the
   * way is gone while the provider is asked, and the body itself when the provider answers.
   */
  // `cut`: how many bytes at its end hold the field that an organization can refuse (below).
  const readBody = async (): Promise<
    Response | { body: Uint8Array<ArrayBuffer>; cut: number; most: ReturnType<typeof reserveFor>; model: string }
  > => {
    const read = await reader.read(request, MAX_MODEL_BODY);
    if ('problem' in read) {
      if (read.problem === 'too large') return refuse('body too large', 'The request is too large.');
      if (read.problem === 'too many values') return refuse('body: too many values', TOO_MANY_VALUES);
      if (read.problem === 'ended') return notRead(read.problem);
      return notNow(`body not read: ${read.problem}`, BODY_PROBLEMS[read.problem].text);
    }
    const { bytes } = read;
    // The body can take time to come. A call that makes tokens is checked again below (modelAllowed); any other one here.
    if (!makesTokens && deps.host.scopeAgain && !(await deps.host.scopeAgain(token))) return notRead('ended');
    const parse = (): unknown => JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    let parsed: unknown;
    try {
      parsed = parse();
    } catch {
      return refuse('body not JSON', 'A model request is one JSON object.');
    }
    const problem = modelBodyProblem(provider, parsed);
    if (problem) return refuse(`body: ${problem}`, problem);
    // A Chat Completions stream sends its usage only when asked: the tokens are counted from it (model-usage.ts).
    if (provider === 'openai' && path === '/v1/chat/completions' && isObject(parsed) && parsed.stream === true)
      parsed.stream_options = { ...(isObject(parsed.stream_options) ? parsed.stream_options : {}), include_usage: true };
    // Anthropic's web search (model-body.ts lets only it through): held to the run's budget, its max_uses set to what it got.
    // A token count runs no search: only a message request holds any.
    const searches = () => (provider === 'anthropic' && path === '/v1/messages' ? webSearchTools(parsed) : []);
    if (searches().length > 1) return refuse('body: two web search tools', 'Declare web search once.');
    if (searches().length === 1) {
      if (scope.kind !== 'chat') return refuse('body: web search in a job', 'A job has no web search.');
      const asked = searchesAsked(searches()[0]!);
      // The objects take no room (request-body.ts): they are gone while this waits, and made again from the same bytes.
      parsed = undefined;
      held = deps.host.holdSearches ? await deps.host.holdSearches(token, asked).catch(() => 0) : 0;
      if (held <= 0)
        return refuse(
          'web search budget used',
          SEARCHES_USED,
          'Madison used all the web searches that one answer has. Send a message to go on.',
        );
      parsed = parse();
      searches()[0]!.max_uses = held;
    }
    // What goes on is what was checked: written again from the parsed object (a key given twice keeps the checked one).
    const cut = provider === 'anthropic' && isObject(parsed) ? putLast(parsed, CONTEXT_MANAGEMENT) : 0;
    const body = new TextEncoder().encode(JSON.stringify(parsed));
    reader.written(body.byteLength);
    const model = isObject(parsed) && typeof parsed.model === 'string' ? parsed.model : '';
    return { body, cut, most: reserveFor(provider, parsed, body.byteLength), model };
  };
  const sent =
    request.method === 'POST' ? await readBody() : { body: undefined, cut: 0, most: reserveFor(provider, undefined, 0), model: '' };
  if (sent instanceof Response) return sent;
  /** The most that the call can use (model-usage.ts). */
  // Not `sent` itself in a function below: it would hold the body until the answer ends.
  const { most, cut } = sent;
  // The check counts the call's most at once (its reservation: model-usage.ts `reserveFor`), so a call cut off before its
  // answer, or calls at the same time, still count; the answer's end puts its real tokens in its place.
  let reserved: Reservation | undefined;
  /** The run goes on with this model in place of Gemini's first one. */
  let other: string | null = null;
  /** The call goes without the field that the organization refused before in this run. */
  let leftOut = false;
  if (makesTokens) {
    let verdict: ModelVerdict;
    try {
      verdict = await deps.host.modelAllowed(token, most.tokens);
    } catch (err) {
      release(0);
      return notNow(`model check: ${(err as Error).name}`, LIMITS_NOT_CHECKED);
    }
    // A limits read that failed is a 503, which the CLIs try again; a refusal is a 403, which they do not. The searches
    // it held go back: the request never leaves.
    if (!verdict.ok) {
      release(0);
      if (!verdict.unchecked) return refuse('model tokens', verdict.message, verdict.message);
      return verdict.wait
        ? notNow('model check: other calls open', 'Madison still works on other answers of this workspace.', verdict.message)
        : notNow('model check: limits not read', LIMITS_NOT_CHECKED, verdict.message);
    }
    reserved = verdict.reserved;
    other = verdict.model ?? null;
    leftOut = cut > 0 && verdict.leaveOut === true;
  }
  /** `word`: what the provider said of the key, null when it took it; left out when its answer says nothing of the key. */
  const settle = (tokens: number, word?: LastCallWord | null) => {
    const call = word === undefined || savedAt === null ? undefined : { provider: KEY_OF[provider], savedAt, word };
    const work = deps.host
      .modelUsed(tokens, reserved, call)
      .catch((err) => deps.log?.(`outbound ${workspaceId} ai: ${tokens} tokens not counted: ${(err as Error).name}`));
    deps.waitUntil?.(work);
  };
  /** The sum decides whether the job may run once more: without this count it is not known. */
  const noteTokens = async (tokens: number) => {
    if (scope.kind === 'job') await deps.host.noteJobTokens?.(token, tokens).catch(() => {});
  };
  const firstModel = provider === 'google-ai-studio' && path.startsWith(`${GEMINI_FIRST}:`);
  const target = () => {
    const to = firstModel && other ? `/v1beta/models/${encodeURIComponent(other)}${path.slice(GEMINI_FIRST.length)}` : path;
    return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(name)}/${provider}${to}${query.size > 0 ? `?${query}` : ''}`;
  };
  let started = Date.now();
  const ask = async (body: Uint8Array<ArrayBuffer> | undefined) =>
    readGatewayError(await pass(deps, target(), { method: request.method, headers, body }, MODEL_RESPONSE_HEADERS, `${provider}${path}`));
  /** The call without that field, and without the beta that belongs to it. */
  const askWithout = (body: Uint8Array<ArrayBuffer>) => {
    const kept = (headers.get('anthropic-beta') ?? '').split(',').filter((beta) => beta && !beta.startsWith('context-management-'));
    if (kept.length > 0) headers.set('anthropic-beta', kept.join(','));
    else headers.delete('anthropic-beta');
    return ask(withoutLast(body, cut));
  };
  let answered = await (leftOut && sent.body ? askWithout(sent.body) : ask(sent.body));
  // An organization can have this feature off, and then refuses each call of Claude Code, which adds it by itself. The same call goes
  // once more without it, and the later calls of the run go without it at once. The refused one made no tokens, so what is held for the
  // call is for the second one.
  const refused = !leftOut && cut > 0 && answered.response.status === 400 && refusesOnlyContextManagement(answered.text);
  // Not for a run that ended meanwhile, or when nobody can say whether it did: it gets the refusal, and what is held goes back below.
  if (refused && sent.body && (!deps.host.scopeAgain || (await deps.host.scopeAgain(token).catch(() => null)))) {
    deps.log?.(`outbound ai: ${CONTEXT_MANAGEMENT} was refused, sent again without it`);
    await answered.response.body?.cancel().catch(() => {});
    // Not noted: the next call is refused once too, as this one.
    await deps.host.noteRefusedField?.(token).catch(() => {});
    started = Date.now();
    answered = await askWithout(sent.body);
  }
  // Google itself is busy with the model, and made no tokens: what is held for the call is for the next one. A web page is no answer of
  // Google: it comes from the network in between.
  // Not for a call that the CLI gave up meanwhile: nobody reads its answer.
  const isPage = /\bhtml\b/i.test(answered.response.headers.get('content-type') ?? '');
  const isBusy = answered.response.status === 503 && answered.gatewayCode === null && !isPage;
  if (firstModel && makesTokens && !other && !request.signal.aborted && isBusy) {
    other = (await deps.host.busyModel?.(token).catch(() => null)) ?? null;
    if (other) {
      deps.log?.(`outbound ai: ${GEMINI_DEFAULT_MODEL} is busy, sent again to ${other}`);
      await answered.response.body?.cancel().catch(() => {});
      started = Date.now();
      answered = await ask(sent.body);
    }
  }
  const { response: res, gatewayCode } = answered;
  // Only a job runs once more later. Not for a call that the CLI gave up meanwhile: that one had no answer.
  if (scope.kind === 'job' && makesTokens && !request.signal.aborted) {
    const asked = provider === 'google-ai-studio' ? (/\/models\/([^/:]+):/.exec(path)?.[1] ?? '') : sent.model;
    const busyStatus = provider === 'anthropic' ? 529 : 503;
    const answer =
      gatewayCode !== null || isPage
        ? 'failed'
        : res.status < 300
          ? 'good'
          : res.status === busyStatus
            ? 'busy'
            : res.status < 500
              ? 'refused'
              : 'down';
    await deps.host.noteJobAnswer?.(token, asked, answer).catch(() => {});
  }
  if (gatewayCode !== null) {
    // Busy or down passes by itself; any other refusal is of Madison's own token or settings.
    const passes = res.status === 429 || res.status >= 500;
    const wait = passes ? ': try again in a few minutes.' : ". Madison's team must repair it.";
    const then = scope.kind === 'chat' ? wait : '. Later checks run as planned.';
    await tellRun(`Madison cannot reach ${companyOf(KEY_OF[provider])} now. The problem is on Madison's side, not with your key${then}`);
    const line = `outbound ${workspaceId} ai: AI Gateway itself refused the call: ${res.status}, code ${gatewayCode}`;
    if (passes) deps.log?.(line);
    else (deps.alert ?? deps.log)?.(`ALERT ${line}. Check the gateway token and the gateway's settings.`);
  }
  // A refused key is refused again: without this word Claude Code asks ten more times, for minutes, and the person waits.
  if (res.status === 401) res.headers.set('x-should-retry', 'false');
  if (!makesTokens) return held === 0 ? res : meterSearches(res, release);
  if (res.status < 200 || res.status >= 300) {
    // The provider's refusal or error is not billed: the reservation goes back. A gateway or network failure (the
    // hook's 502, a 504 or 524) may come after the model wrote: the reservation stays.
    // Settled at the reservation itself: the count stays, and the call is no longer open (model-usage.ts).
    // Of the key only the provider itself can say something, in an answer that somebody still waited for.
    const said = gatewayCode === null && !isPage && !request.signal.aborted;
    const word = said ? lastCallOf({ provider: KEY_OF[provider], status: res.status, body: answered.text }) : null;
    settle(GATEWAY_FAILURES.has(res.status) ? (reserved?.tokens ?? 0) : 0, word ?? undefined);
    if (!GATEWAY_FAILURES.has(res.status)) await noteTokens(0);
    // The same for web searches: a refusal ran none, and a gateway failure may have run some (kept).
    release(GATEWAY_FAILURES.has(res.status) ? null : 0);
    return res;
  }
  // A 2xx answer with no body: the reservation and the searches stay (fail-closed; no provider answers so).
  if (!res.body) {
    settle(reserved?.tokens ?? 0);
    release(null);
    return res;
  }
  // An answer cut before the provider's own count may have been billed for more than was seen (thinking or reasoning
  // that is not streamed): it counts at least its input read and its largest output.
  // Its output is bounded by the time the call ran: no model writes more than about 1,000 tokens a second.
  const counted = meterBody(res.body, { inputTokens: most.input }, (tokens, answer) => {
    if (answer.final) {
      deps.waitUntil?.(noteTokens(tokens));
      return settle(tokens, null);
    }
    const written = Math.min(most.mostOutput, Math.ceil(((Date.now() - started) / 1000) * TOKENS_PER_SECOND));
    // OpenAI says its usage only at the end: with none read, the input counts as the most that it can be.
    const estimate = Math.max(tokens, (answer.read || most.input) + written);
    settle(estimate);
    deps.log?.(
      `outbound ${workspaceId} ai: ${estimate} tokens by an estimate: ${answer.read} read, ${most.input} most input, ${answer.bytes} bytes, ${Date.now() - started} ms`,
    );
  });
  const answer = new Response(counted, { status: res.status, headers: res.headers });
  // Its usage also says how many web searches ran: the rest of what it held goes back (web-search.ts).
  return held === 0 ? answer : meterSearches(answer, release);
}

async function zernio(
  request: Request,
  rest: string,
  token: string,
  workspaceId: string,
  scope: Scope,
  deps: HookDeps,
  reader: BodyReader,
  refuse: (why: string, message?: string) => Response,
  unavailable: (why: string, message?: string) => Response,
): Promise<Response> {
  if (rest !== '/mcp') return refuse('not the MCP path');
  // Streamable HTTP: POST sends messages, GET opens the server's event stream, DELETE ends the session.
  if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE')
    return error(405, 'method_not_allowed', `${request.method} is not used by MCP`);
  const headers = new Headers();
  for (const name of MCP_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  // The token first: a call that cannot go on must not use up a staff Allow in checkMessage.
  const read = await readSecret(() => deps.secrets.zernioToken(workspaceId));
  if ('failed' in read)
    return unavailable(`token read: ${read.failed}`, "Madison could not read this workspace's Zernio connection. Try again.");
  if ('none' in read)
    return refuse(`no Zernio token (${read.none})`, 'Zernio is not connected for this workspace. Connect it in Settings.');
  /** As `readBody` of a model request: what it holds on the way is gone while Zernio answers. */
  const readCall = async (): Promise<Response | { body: string; staging: StagingIds }> => {
    const sent = await reader.read(request, MAX_BODY, true);
    if ('problem' in sent) {
      if (sent.problem === 'too large') return error(413, 'too_large', 'request too large');
      if (sent.problem === 'too many values') return error(413, 'too_large', TOO_MANY_VALUES);
      return notRead(sent.problem);
    }
    // The body can take time to come: what the run may do is asked again, as it is now.
    const now = deps.host.scopeAgain ? await deps.host.scopeAgain(token) : scope;
    if (!now) return notRead('ended');
    const checked = await checkMessage(sent.bytes, token, now, deps);
    // A text takes up to two bytes for each sign.
    if (!(checked instanceof Response)) reader.written(2 * checked.body.length);
    return checked;
  };
  const call = request.method === 'POST' ? await readCall() : { body: undefined, staging: new Map() as StagingIds };
  if (call instanceof Response) return call;
  const { body, staging } = call;
  if (body !== undefined) headers.set('content-type', 'application/json');
  headers.set('authorization', `Bearer ${read.value}`);
  const response = await pass(deps, deps.zernioMcpUrl, { method: request.method, headers, body }, MCP_RESPONSE_HEADERS, 'zernio mcp');
  if (staging.size === 0 || !response.body) return response;
  // A chat's staging write: the change that Zernio's answer names is kept for the chat's Ads tab, from a copy of the answer.
  if (response.ok && deps.host.noteStagedChange) {
    const noted = noteStagedChanges(response.clone(), new Set(staging.keys()), token, deps).catch((err: unknown) =>
      deps.log?.(`outbound zernio ${scope.turnId}: staged change not kept (${(err as Error).name})`),
    );
    if (deps.waitUntil) deps.waitUntil(noted);
  }
  // The sandbox gets its own ids back in place of the hook's.
  return new Response(response.body.pipeThrough(restoreIds(staging)), { status: response.status, headers: response.headers });
}

/**
 * The staging calls of one request: the id the hook sent each with (as JSON), to the id the sandbox gave it (as JSON).
 * The hook's ids are random, so the answer to a staging call is surely that call's: another request of the same MCP
 * session (the sandbox picks its ids) cannot answer under one of them.
 */
type StagingIds = Map<string, string>;

/** Puts the sandbox's ids back in the answer, across chunk ends. */
function restoreIds(staging: StagingIds): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const ours = [...staging.keys()];
  const longest = Math.max(...ours.map((id) => id.length));
  let tail = '';
  const swap = (text: string) => {
    for (const [id, theirs] of staging) text = text.replaceAll(id, () => theirs);
    return text;
  };
  /** How much of the end of the text is the start of one of the hook's ids (ASCII, so never half a character). */
  const heldBack = (text: string) => {
    for (let k = Math.min(longest - 1, text.length); k > 0; k--) {
      const end = text.slice(text.length - k);
      if (ours.some((id) => id.startsWith(end))) return k;
    }
    return 0;
  };
  return new TransformStream({
    transform(chunk, controller) {
      const text = swap(tail + decoder.decode(chunk, { stream: true }));
      // Only the start of one of the hook's ids waits for the next chunk; everything else goes on at once.
      const k = heldBack(text);
      tail = text.slice(text.length - k);
      const out = text.slice(0, text.length - k);
      if (out) controller.enqueue(encoder.encode(out));
    },
    flush(controller) {
      const text = swap(tail + decoder.decode());
      if (text) controller.enqueue(encoder.encode(text));
    },
  });
}

/** The most of an answer read for staged change ids: a staging answer is one change, far below this. */
const MAX_STAGED_ANSWER = 1024 * 1024;

/**
 * Reads the ids of the changes an answer staged and keeps each: only from the answers to the staging calls (by their
 * JSON-RPC id, as the agent service reads them by tool_use id), never from an error, and only from the tool result's
 * text (ad-changes.ts' patterns). Another call of the same batch can name any change of the workspace.
 */
async function noteStagedChanges(answer: Response, staging: ReadonlySet<string>, token: string, deps: HookDeps): Promise<void> {
  const sse = (answer.headers.get('content-type') ?? '').includes('text/event-stream');
  const reader = answer.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < MAX_STAGED_ANSWER) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const ids = new Set<string>();
  for (const payload of sse ? sseData(text) : [text]) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }
    for (const reply of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isMessage(reply) || !staging.has(JSON.stringify(reply.id ?? null)) || !isMessage(reply.result)) continue;
      if (reply.result.isError === true) continue;
      // The structured answer, else the text of the result (its parts joined, as Madison's event log keeps it).
      const structured = isMessage(reply.result.structuredContent) ? JSON.stringify(reply.result.structuredContent) : null;
      const text = (Array.isArray(reply.result.content) ? reply.result.content : [])
        .map((part) => (isMessage(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('');
      const id = (structured === null ? undefined : strictStagedChangeIdOf(structured)) ?? strictStagedChangeIdOf(text);
      if (id) ids.add(id);
    }
  }
  for (const id of ids) await deps.host.noteStagedChange!(token, id);
}

/** The data of each event of an event stream (its `data:` lines joined, as the SSE format says). */
function sseData(text: string): string[] {
  return text
    .replaceAll('\r\n', '\n')
    .split('\n\n')
    .map((event) =>
      event
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(line.startsWith('data: ') ? 6 : 5))
        .join('\n'),
    )
    .filter((data) => data !== '');
}

/**
 * The body to send on (the hook's own serialization of what it checked), or the answer when the message is refused: a tool error for a
 * refused `tools/call`, a JSON-RPC error for another method.
 */
async function checkMessage(
  bytes: Uint8Array,
  token: string,
  scope: Scope,
  deps: HookDeps,
): Promise<{ body: string; staging: StagingIds } | Response> {
  const parsed = parseMessages(bytes);
  if (typeof parsed === 'string') return error(400, 'invalid_request', parsed);
  // As the agent service: one message for each request, so that each one counts (MCP has no batches since 2025-06-18).
  if (parsed.batch) return error(400, 'invalid_request', 'send one JSON-RPC message per request');
  const { message: m, clash } = parsed.items[0]!;
  let denied = clash;
  // A chat's call that can stage an ad change goes on under a random id, whose answer is read for the change's id.
  let staged: string | null = null;
  const rule = methodRule(scope.kind, 'zernio', m);
  if (denied === null && rule.behavior === 'deny') denied = rule.message;
  if (denied === null && rule.behavior === 'tool') {
    if (scope.kind === 'chat' && m.id !== undefined && m.id !== null && isZernioStagingCall(rule.toolName, rule.args))
      staged = `madison-stage-${crypto.randomUUID()}`;
    const d = toolDecision(scope, rule.toolName, rule.args);
    if (d.behavior === 'deny') denied = d.message;
    else if (d.behavior === 'ask') denied = await asked(token, scope, rule.toolName, rule.args, d.message, deps);
    else if (scope.kind === 'chat') {
      // A read or a staged ad change whose address Zernio opens: in a scheduled run, the same sites as web_fetch. A chat with a person in it may open any.
      const hosts = zernioCallHosts(rule.toolName, rule.args);
      const why = hosts.length > 0 ? await deps.host.siteRefusal(token, hosts).catch(() => SITE_NOT_CHECKED) : null;
      if (why !== null) denied = why === SITE_NOT_CHECKED ? zernioNotRun(why) : zernioSiteRefusal(why);
    }
  }
  if (denied === null && rule.behavior === 'tool') await deps.host.noteCall?.(token);
  if (denied === null)
    return staged === null
      ? { body: JSON.stringify(m), staging: new Map() }
      : { body: JSON.stringify({ ...m, id: staged }), staging: new Map([[JSON.stringify(staged), JSON.stringify(m.id)]]) };
  const what =
    m.method === 'tools/call' && isMessage(m.params) ? `tools/call ${String(m.params.name).slice(0, 80)}` : String(m.method ?? 'answer');
  deps.log?.(`outbound zernio ${scope.kind} ${scope.turnId}: refused ${what.slice(0, 300)}`);
  // Only a request (a method and an id) gets an answer; a refused notification or client answer gets 202, like one taken.
  return typeof m.method === 'string' && m.id !== undefined && m.id !== null
    ? json(200, refusal(m, denied))
    : new Response(null, { status: 202 });
}

const SITE_NOT_CHECKED = 'Madison could not check the web address in this call. Try again in a moment.';

/** The rule of one Zernio tool call, as the agent service's proxy decides it for the same kind of process. */
function toolDecision(scope: Scope, toolName: string, args: Record<string, unknown>): ZernioDecision {
  const problem = toolNameProblem(toolName, ZERNIO_RULED);
  if (problem) return { behavior: 'deny', message: problem };
  if (!toolName.startsWith(ZERNIO_TOOL_PREFIX)) return { behavior: 'deny', message: 'Only Zernio tools pass here.' };
  if (scope.kind === 'job') return zernioJobDecision(toolName, args);
  const decision = zernioDecision(toolName, args);
  // Plan mode: only what reads and needs no Allow (a read can publish a page or a link). No card opens, and no ad change is staged.
  if (scope.plan && decision.behavior !== 'deny' && !(decision.behavior === 'allow' && isZernioRead(toolName, args)))
    return { behavior: 'deny', message: PLAN_MODE_REFUSAL };
  return decision;
}

/** A call that needs staff's Allow: null when an Allow of this exact call is used up now, else why it does not run (yet). */
async function asked(
  token: string,
  scope: Scope,
  toolName: string,
  input: Record<string, unknown>,
  message: string,
  deps: HookDeps,
): Promise<string | null> {
  if (scope.kind !== 'chat') return 'Nobody can allow this call here.';
  const used = await deps.host.useApproval(token, toolName, input);
  if (used) return null;
  if (used === null) return ALLOW_NOT_CHECKED;
  const held = await deps.host.hold(token, { toolName, input, message });
  return held.held
    ? 'This call waits for staff on its Allow / Deny card. Stop here: the chat goes on after their answer.'
    : (held.reason ?? 'A staff member must allow this call on its card in the chat first.');
}

/** The field that Claude Code sends has about 100 characters. */
const MAX_LAST_CHARS = 10_000;

/** Puts a field at the end of a request, and says how many bytes of its JSON end with it. 0: it has no such field, or a very long one. */
function putLast(body: Record<string, unknown>, name: string): number {
  if (!(name in body) || Object.keys(body).length < 2) return 0;
  const value = body[name];
  delete body[name];
  body[name] = value;
  const end = `,${JSON.stringify(name)}:${JSON.stringify(value)}}`;
  return end.length > MAX_LAST_CHARS ? 0 : new TextEncoder().encode(end).byteLength;
}

/** The same request without the field that `putLast` put at its end. In place: a request can be many megabytes. */
function withoutLast(body: Uint8Array<ArrayBuffer>, bytes: number): Uint8Array<ArrayBuffer> {
  const end = body.byteLength - bytes;
  body[end] = 0x7d; // }
  return body.subarray(0, end + 1);
}

/** What is read of an error to see whose it is; a longer or slower one is not the gateway's own, which has about 200 bytes. */
const MAX_ERROR_BODY = 64 * 1024;
const ERROR_BODY_MS = 2_000;

/**
 * Whether AI Gateway itself refused the call, in place of the provider: its own errors have `name: "AiGatewayError"` and `success: false`,
 * where a provider's error passes in the provider's shape. The code alone does not say it: 2009 is a refused gateway token, and also a
 * provider's key that was refused ("Credential error"). `gatewayCode` is null for any other answer.
 * `text`: the error as it came, empty when it was too long or too slow. The answer goes on with all its bytes.
 */
async function readGatewayError(answer: Response): Promise<{ response: Response; gatewayCode: string | null; text: string }> {
  const json = (answer.headers.get('content-type') ?? '').toLowerCase().includes('json');
  if (answer.status < 400 || !json || !answer.body) return { response: answer, gatewayCode: null, text: '' };
  const reader = answer.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  let ended = false;
  // A read that is not over when the time is up: the body below goes on with it.
  let open: ReturnType<typeof reader.read> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ERROR_BODY_MS);
  });
  try {
    while (!ended && size <= MAX_ERROR_BODY) {
      open ??= reader.read();
      const got = await Promise.race([open, late]);
      if (got === 'late') break;
      open = null;
      if (got.done) ended = true;
      else {
        parts.push(got.value);
        size += got.value.byteLength;
      }
    }
  } catch {
    // The body broke: `open` keeps the error, and whoever reads the body gets it.
  }
  clearTimeout(timer);
  const text = ended ? await new Blob(parts).text() : '';
  const gatewayCode = gatewayCodeOf(text);
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = parts.shift();
      if (part) return controller.enqueue(part);
      if (ended) return controller.close();
      const got = await (open ?? reader.read());
      open = null;
      if (got.done) controller.close();
      else controller.enqueue(got.value);
    },
    cancel: (reason) => reader.cancel(reason).catch(() => {}),
  });
  return { response: new Response(body, { status: answer.status, headers: answer.headers }), gatewayCode, text };
}

function gatewayCodeOf(text: string): string | null {
  let error: unknown;
  try {
    error = JSON.parse(text);
  } catch {
    return null;
  }
  const { name, success, message, internalCode } = (error ?? {}) as Record<string, unknown>;
  if (name !== 'AiGatewayError' || success !== false || /^credential error/i.test(String(message))) return null;
  return String(internalCode ?? 'none').slice(0, 10);
}

/** Sends a checked request on and passes the answer back with the allowed headers only. */
async function pass(
  deps: HookDeps,
  target: string,
  init: { method: string; headers: Headers; body?: Uint8Array<ArrayBuffer> | string },
  keep: readonly string[],
  what: string,
): Promise<Response> {
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(target, { ...init, redirect: 'manual' });
  } catch (err) {
    deps.log?.(`outbound ${what}: upstream failed: ${(err as Error).name}`);
    return error(502, 'upstream', `${what} could not be reached`);
  }
  // A Response cannot carry a 1xx status; a redirect could lead the key elsewhere: both are a bad upstream.
  if (res.status < 200 || res.status > 599 || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {});
    deps.log?.(`outbound ${what}: upstream answered ${res.status}`);
    return error(502, 'upstream', `${what} gave an invalid answer`);
  }
  const out = new Headers();
  for (const name of keep) {
    const v = res.headers.get(name);
    if (v !== null) out.set(name, v);
  }
  return new Response(res.body, { status: res.status, headers: out });
}
