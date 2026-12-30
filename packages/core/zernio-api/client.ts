import type { ZodType } from 'zod';
import { cloudMode } from '../madison/install-mode';
import { workspaceContext } from '../madison/workspace-context';

/**
 * Madison's client for Zernio's public API (`/api/v1/*`), authenticated with a Zernio API key. Madison's database has
 * none of Zernio's tables, so every read of Zernio's data goes through here. Each call names the zod schema of the answer
 * it reads; an answer of another shape is an error, never a guess.
 */

/**
 * Why a call failed: a request the client refuses to send (a bad URL or query), Zernio's rate limit, an HTTP error
 * (a redirect included), an answer of the wrong shape, no answer, or no answer in time.
 */
export type ZernioApiErrorReason = 'request' | 'rate-limited' | 'http' | 'shape' | 'network' | 'timeout';

export class ZernioApiError extends Error {
  constructor(
    message: string,
    public readonly reason: ZernioApiErrorReason,
    public readonly details: {
      status?: number;
      code?: string;
      retryAfterSeconds?: number;
      /** Zernio's own text. */ said?: string;
      /** v2's `error.details`. */ info?: unknown;
    } = {},
  ) {
    super(message);
    this.name = 'ZernioApiError';
  }
}

/**
 * A query value: a list is sent comma-separated (`?adSetId=1,2`), and undefined leaves the parameter out. An empty list,
 * or an item with a comma, is refused: Zernio reads a blank list as no filter, and a comma would split the item.
 */
export type ZernioApiQueryValue = string | number | boolean | readonly string[] | undefined;
export type ZernioApiQuery = Record<string, ZernioApiQueryValue>;

export interface ZernioApiRequest<T> {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** The path from the site root, as Zernio's docs give it with `/api` in front: `/api/v1/changelog`. */
  path: string;
  query?: ZernioApiQuery;
  /** Sent as JSON. */
  body?: unknown;
  /** Zernio answers a second call with the same key as the first one, and does the work once. */
  idempotencyKey?: string;
  schema: ZodType<T>;
  /** Ends the call before its own time limit, with reason `timeout`: the work it is for has no time left. */
  stop?: AbortSignal;
}

export interface ZernioApi {
  request<T>(request: ZernioApiRequest<T>): Promise<T>;
  get<T>(path: string, query: ZernioApiQuery, schema: ZodType<T>): Promise<T>;
  post<T>(path: string, body: unknown, schema: ZodType<T>, idempotencyKey?: string): Promise<T>;
}

export interface ZernioApiOptions {
  /** Zernio's site root, `https://zernio.com`. */
  baseUrl: string;
  /** The Zernio API key of the workspace whose ad accounts Madison reads. */
  apiKey: string;
  /** Per call; a call that takes longer fails with reason `timeout`. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const ERROR_BODY_MAX = 300;

function urlOf(baseUrl: string, path: string, query: ZernioApiQuery = {}): string {
  if (!path.startsWith('/')) throw new Error(`the path must start with /: ${path}`);
  const url = new URL(`${baseUrl.replace(/\/$/, '')}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) throw new Error(`${key} is an empty list, which Zernio reads as no filter`);
      const withComma = value.find((item) => item.includes(','));
      if (withComma !== undefined) throw new Error(`${key} has an item with a comma: ${withComma}`);
    }
    url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  return url.toString();
}

/** Zernio's error envelope is `{ error, type, code }`, in v2 `{ error: { message, code } }`; anything else is quoted as text. */
function readError(text: string): { message: string; code?: string; said?: string; info?: unknown } {
  try {
    const body = JSON.parse(text) as { error?: unknown; code?: unknown };
    if (typeof body.error === 'string') return { message: body.error, code: typeof body.code === 'string' ? body.code : undefined };
    const v2 = body.error as { message?: unknown; code?: unknown; details?: unknown } | null | undefined;
    if (typeof v2?.message === 'string')
      return { message: v2.message, said: v2.message, code: typeof v2.code === 'string' ? v2.code : undefined, info: v2.details };
  } catch {
    // not JSON
  }
  return { message: text.slice(0, ERROR_BODY_MAX) };
}

/** `Retry-After` in seconds or as an HTTP date. */
export function retryAfterOf(response: Response): number | undefined {
  const value = response.headers.get('Retry-After');
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : undefined;
}

/** When a person can try again, for a sentence on the page. Zernio can ask for a longer wait than a minute, up to a day. */
export function tryAgainText(retryAfterSeconds: number | undefined): string {
  if (retryAfterSeconds === undefined) return 'Try again later.';
  const minutes = Math.ceil(retryAfterSeconds / 60);
  if (minutes <= 1) return 'Try again in a minute.';
  if (minutes < 60) return `Try again in ${minutes} minutes.`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? 'Try again in an hour.' : `Try again in ${hours} hours.`;
}

export function createZernioApi({ baseUrl, apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch }: ZernioApiOptions): ZernioApi {
  async function request<T>({ method, path, query, body, idempotencyKey, schema, stop }: ZernioApiRequest<T>): Promise<T> {
    const name = `${method} ${path}`;
    let url: string;
    try {
      url = urlOf(baseUrl, path, query);
    } catch (error) {
      throw new ZernioApiError(`${name}: ${error instanceof Error ? error.message : String(error)}`, 'request');
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const failed = (error: unknown) => {
      if (stop?.aborted) return new ZernioApiError(`${name}: stopped, no time left`, 'timeout');
      return error instanceof Error && error.name === 'TimeoutError'
        ? new ZernioApiError(`${name}: no answer in ${timeoutMs} ms`, 'timeout')
        : new ZernioApiError(`${name}: ${error instanceof Error ? error.message : String(error)}`, 'network');
    };
    let response: Response;
    let text: string;
    try {
      // A redirect is an error, not followed: fetch would drop the key on another origin and turn a POST into a GET.
      response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: stop ? AbortSignal.any([AbortSignal.timeout(timeoutMs), stop]) : AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      throw failed(error);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new ZernioApiError(
        `${name}: ${response.status} redirect to ${response.headers.get('Location') ?? '?'}; check ZERNIO_URL`,
        'http',
        { status: response.status },
      );
    }
    if (!response.ok) {
      const { message, code, said, info } = readError(text);
      const details = {
        status: response.status,
        code,
        retryAfterSeconds: retryAfterOf(response),
        ...(said ? { said } : {}),
        ...(info ? { info } : {}),
      };
      if (response.status === 429) throw new ZernioApiError(`${name}: rate limited ${message}`.trim(), 'rate-limited', details);
      throw new ZernioApiError(`${name}: ${response.status} ${message}`.trim(), 'http', details);
    }
    // An empty answer (204) is `undefined` to the schema.
    let answer: unknown;
    try {
      answer = text === '' ? undefined : JSON.parse(text);
    } catch {
      throw new ZernioApiError(`${name}: the answer is not JSON (${text.slice(0, 80)})`, 'shape', { status: response.status });
    }
    const parsed = schema.safeParse(answer);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ZernioApiError(`${name}: unexpected answer (${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'})`, 'shape', {
        status: response.status,
      });
    }
    return parsed.data;
  }

  return {
    request,
    get: (path, query, schema) => request({ method: 'GET', path, query, schema }),
    post: (path, body, schema, idempotencyKey) => request({ method: 'POST', path, body, idempotencyKey, schema }),
  };
}

type Env = Record<string, string | undefined>;

/**
 * Whether this runs in a hosted Madison with many workspaces (MADISON_MODE=cloud), by the settings passed or the
 * process's. There each workspace reads Zernio with its own key only: no key of the settings or of the process.
 */
const inCloud = (env: Env): boolean => cloudMode(env) || cloudMode();

/** The Zernio API key of the settings: `ZERNIO_API_KEY`, or its older name. None in cloud mode: one key would read every workspace's Zernio. */
export const envZernioKey = (env: Env): string | undefined =>
  inCloud(env) ? undefined : env.ZERNIO_API_KEY || env.ZERNIO_STAFF_API_KEY || undefined;

/** On the process, not in this module: Next can load the module once for the pages and once for the routes. */
const held = globalThis as { __madisonStoredZernioKey?: string; __madisonZernioKeyChanges?: number };

/** Goes up with each change of the stored key in this process, so a read that began before one is not used after it. */
export const zernioKeyChanges = (): number => held.__madisonZernioKeyChanges ?? 0;
export function noteZernioKeyChange(): void {
  held.__madisonZernioKeyChanges = zernioKeyChanges() + 1;
}

/** The key that a person typed in the web app, opened (madison/secrets/zernio-key.ts). It is only in this process's memory. */
export function setStoredZernioKey(key: string | null): void {
  held.__madisonStoredZernioKey = key ?? undefined;
}

/**
 * The Zernio API key: the one of the settings, else the stored one. In cloud mode the stored key of the workspace the code
 * runs for (madison/workspace-context.ts), and outside a workspace none.
 */
export const zernioApiKey = (env: Env): string | undefined =>
  inCloud(env) ? (workspaceContext()?.zernioKey ?? undefined) : (envZernioKey(env) ?? held.__madisonStoredZernioKey);

const ZERNIO_V2 = 'https://api.zernio.com/v2';

/** Where v2 is. Another `ZERNIO_URL` than Zernio's own (a test server) serves v2 under `/v2`. */
export function zernioV2Url(env: Env = process.env): string {
  const site = env.ZERNIO_URL?.replace(/\/$/, '');
  return !site || site === 'https://zernio.com' ? ZERNIO_V2 : `${site}/v2`;
}

/** The client for v2, whose paths start after `/v2`: `/account-health`. */
export function zernioV2(
  apiKey: string,
  env: Env = process.env,
  options: Pick<ZernioApiOptions, 'timeoutMs' | 'fetchImpl'> = {},
): ZernioApi {
  return createZernioApi({ baseUrl: zernioV2Url(env), apiKey, ...options });
}

/**
 * The client from the environment: `ZERNIO_API_KEY` (required; `ZERNIO_STAFF_API_KEY` is its older name) and `ZERNIO_URL`
 * (default `https://zernio.com`). A runtime with no `process.env` passes its own settings.
 */
export function zernioApiFromEnv(env: Record<string, string | undefined> = process.env): ZernioApi {
  const apiKey = zernioApiKey(env);
  if (!apiKey)
    throw new Error('ZERNIO_API_KEY (or ZERNIO_STAFF_API_KEY, its older name) is not set: Madison reads Zernio only through its API');
  const baseUrl = env.ZERNIO_URL || 'https://zernio.com';
  if (!URL.canParse(baseUrl) || !/^https?:$/.test(new URL(baseUrl).protocol))
    throw new Error(`ZERNIO_URL is not an http(s) URL: ${baseUrl}`);
  return createZernioApi({ baseUrl, apiKey });
}
