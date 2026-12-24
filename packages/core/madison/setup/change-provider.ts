import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { z } from 'zod';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import {
  ENDPOINT_URL_MAX,
  KEY_FORM_HELP,
  KEY_PATTERNS,
  MODEL_ID_PATTERN,
  MODEL_PROVIDERS,
  PROVIDER_KEY_SETTINGS,
  PROVIDER_LABELS,
  type ProviderKeyName,
} from '../providers/providers';
import { readModelChoice, removeProviderKey, storeModelChoice, storeProviderKey, type ModelChoice } from '../secrets/provider-key';
import { readAgentProvider, tellAgentModelChoiceChanged } from '../services/agent-client';
import type { MadisonDb } from '../types';

/**
 * The model provider, the model and the keys for them, as a signed-in owner sets them in the page. No error and no log
 * of this file holds a key: a refusal names the field, never what was in it.
 */

type Env = Record<string, string | undefined>;
type Lookup = (hostname: string) => Promise<{ address: string }[]>;
type Check = 'works' | 'refused' | 'unclear';

const CHECK_TIMEOUT_MS = 10_000;
const LOOKUP_TIMEOUT_MS = 5_000;

const refuse = (status: number, message: string, code: (typeof ErrorCodes)[keyof typeof ErrorCodes] = ErrorCodes.INVALID_RESOURCE_STATE) =>
  new ApiError({ code, status, message });
const fieldError = (message: string, param: string) => new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message, param });
const NO_SECRET = () =>
  refuse(
    503,
    'Madison can store nothing here: MADISON_SECRET_KEY is not set, or is not 64 characters 0-9 and a-f.',
    ErrorCodes.TEMPORARILY_UNAVAILABLE,
  );
const NO_DATABASE = () => refuse(503, 'Madison’s database did not take the change. Try again.', ErrorCodes.TEMPORARILY_UNAVAILABLE);

// ---- the custom endpoint's address

/** A domain name of 2 or more labels with a top-level domain of letters (or punycode): the rule of the web app's website-url.ts. */
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]{2,})$/i;
export const ENDPOINT_URL_ERROR =
  'Enter the https address of an OpenAI-compatible endpoint on a public domain name, like https://gateway.example.com/v1.';

/**
 * The address of a custom endpoint, as it is stored: https on a public domain name, with no user, password, query or fragment, and
 * no / at the end. No IP address and no localhost (the rule of every outgoing URL of the set-up). Null when it cannot be one.
 */
export function normalizeEndpointUrl(input: string): string | null {
  const typed = input.trim();
  if (!typed || typed.length > ENDPOINT_URL_MAX || /[\s\\]|[\p{Cc}\p{Cf}]/u.test(typed)) return null;
  if (!/^https:\/\//i.test(typed)) return null;
  // The host as typed: the parser makes "https://12345" an IPv4 address, and drops a user that it reads.
  const authority = typed.slice('https://'.length).split(/[/?#]/)[0] ?? '';
  if (!authority || authority.includes('@')) return null;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || typed.includes('?') || typed.includes('#')) return null;
  if (!HOSTNAME.test(url.hostname) || isIP(url.hostname) !== 0 || url.hostname.toLowerCase() === 'localhost') return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Addresses that no endpoint of the internet has: this computer, its networks, and the ones of no one. */
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  PRIVATE.addSubnet(network, prefix, 'ipv4');
// ::/96 (IPv4-compatible, with :: and ::1 in it) holds an IPv4 address: none is a public endpoint. The IPv4-mapped ::ffff:0:0/96
// is not in the list (BlockList would then match every IPv4 address), but refused in isPrivateAddress.
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  PRIVATE.addSubnet(network, prefix, 'ipv6');

/** Whether an address is one of this computer or of a private network. An IPv4 address in IPv6 (::ffff:10.0.0.1) is its IPv4 one. */
export function isPrivateAddress(address: string): boolean {
  // ::ffff:10.0.0.1 (mapped) and ::10.0.0.1 (compatible): both are the IPv4 address in them.
  const mapped = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1];
  if (mapped) return isIP(mapped) !== 4 || PRIVATE.check(mapped, 'ipv4');
  const kind = isIP(address);
  if (kind === 4) return PRIVATE.check(address, 'ipv4');
  if (kind === 6) return /^::ffff:/i.test(address) || PRIVATE.check(address, 'ipv6');
  return true;
}

const systemLookup: Lookup = (hostname) => lookup(hostname, { all: true, verbatim: true });

const NOT_FOUND = () => fieldError('Madison could not find this address. Check the name of the endpoint.', 'endpointUrl');
const PRIVATE_HOST = () => fieldError('This address points to this computer or a private network. Use a public endpoint.', 'endpointUrl');

/** The addresses of a name, in at most LOOKUP_TIMEOUT_MS. */
const lookupInTime = (lookupImpl: Lookup, hostname: string): Promise<{ address: string; family?: number }[]> =>
  Promise.race([
    lookupImpl(hostname),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), LOOKUP_TIMEOUT_MS).unref?.()),
  ]);

/**
 * Refuses a name that points to this computer or a private network, so that the key check cannot reach a service of the
 * network that Madison runs in. A name that does not resolve is refused too: there is nothing to check the key with. This gives
 * the person a clear error early; the request itself connects only to an address that its own lookup checked (`pinnedGet`).
 */
async function requirePublicHost(url: string, lookupImpl: Lookup): Promise<void> {
  const { hostname } = new URL(url);
  let addresses: { address: string }[];
  try {
    addresses = await lookupInTime(lookupImpl, hostname);
  } catch {
    throw NOT_FOUND();
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) throw PRIVATE_HOST();
}

/** The name of the endpoint points to this computer or a private network now: at the connection, not only at the first check. */
class PrivateHostError extends Error {}

/**
 * The `lookup` of the connection to the endpoint: the name's addresses, refused when one of them is private. The socket
 * connects to an address that this lookup gave, so a name that answers a public address to the first check and a private
 * one later (DNS rebinding) cannot send the key check into the network that Madison runs in.
 */
export function checkedLookup(lookupImpl: Lookup): LookupFunction {
  return (hostname, options, callback) => {
    lookupInTime(lookupImpl, hostname).then(
      (addresses) => {
        const family = options.family === 4 || options.family === 6 ? options.family : 0;
        const known = addresses.map(({ address }) => ({ address, family: isIP(address) }));
        const usable = known.filter((a) => a.family !== 0 && (family === 0 || a.family === family));
        if (known.some(({ address }) => isPrivateAddress(address)))
          return callback(new PrivateHostError('the name points to this computer or a private network'), '', 0);
        if (usable.length === 0) return callback(new Error('the name has no address'), '', 0);
        if (options.all) return (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, usable);
        callback(null, usable[0]!.address, usable[0]!.family);
      },
      (err: Error) => callback(err as NodeJS.ErrnoException, '', 0),
    );
  };
}

/** A GET of the endpoint: its status only. */
export type EndpointGet = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>;

/**
 * A GET over https whose socket connects only to an address that `checkedLookup` gave: a fresh connection (no pooled socket,
 * whose address was looked up before), no redirect followed, and the body never read.
 */
export const pinnedGet =
  (lookupImpl: Lookup, request: typeof httpsRequest = httpsRequest): EndpointGet =>
  (url, { headers, signal }) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      if (target.protocol !== 'https:') return reject(new Error('https only'));
      const req = request(target, { method: 'GET', headers, signal, agent: false, lookup: checkedLookup(lookupImpl) }, (res) => {
        resolve({ status: res.statusCode ?? 0 });
        res.destroy();
      });
      req.on('error', reject);
      req.end();
    });

// ---- key checks

/** The most of an error answer that is read: Google's error body is a few hundred bytes. */
const MAX_ERROR_BODY = 16 * 1024;
/** A reason of Google's error answer: a word in capitals (API_KEY_INVALID). Never a text: a text could repeat the request. */
const REASON = /^[A-Z][A-Z_]{0,59}$/;

/** The start of a body, at most `max` bytes, as text. Empty when it cannot be read. */
async function bodyStart(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    // What came is enough.
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

/**
 * The reason of a Gemini refusal, from Google's error body: `error.details[].reason` (API_KEY_INVALID), else `error.status`
 * (FAILED_PRECONDITION). Only a word in capitals is taken, never Google's message. Null when the body has none.
 */
export function geminiReasonOf(body: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const error = (parsed as { error?: { details?: unknown; status?: unknown } } | null)?.error;
  const details = Array.isArray(error?.details) ? (error.details as unknown[]) : [];
  for (const detail of details) {
    const reason = (detail as { reason?: unknown } | null)?.reason;
    if (typeof reason === 'string' && REASON.test(reason)) return reason;
  }
  return typeof error?.status === 'string' && REASON.test(error.status) ? error.status : null;
}

/** What the page says of a Gemini refusal, with its reason. */
function geminiRefusalText(reason: string | null): string {
  if (reason === null || reason === 'API_KEY_INVALID' || reason === 'INVALID_ARGUMENT')
    return `Gemini does not accept this key${reason ? ` (${reason})` : ''}. Check it, and paste it again.`;
  if (reason === 'FAILED_PRECONDITION' || reason === 'USER_LOCATION_INVALID')
    return `Gemini refused the check (${reason}): Google may not offer the Gemini API where this server is. The key is not saved.`;
  return `Gemini refused the check (${reason}). Check the key and its project, and paste it again.`;
}

/** OpenAI's own words for a key that it does not know, and for a place that it does not serve. */
const OPENAI_REFUSALS = ['invalid_api_key', 'unsupported_country_region_territory'];

/** The `error.code` of an OpenAI answer, when it is one of `OPENAI_REFUSALS`. */
function openaiReasonOf(body: string): string | null {
  try {
    const { error } = JSON.parse(body) as { error?: { code?: unknown } };
    return OPENAI_REFUSALS.find((code) => code === error?.code) ?? null;
  } catch {
    return null;
  }
}

/** What the page says of a key that is not saved, with the provider's reason. */
export function refusalText(name: 'openai' | 'gemini', reason: string | null): string {
  if (name === 'gemini') return geminiRefusalText(reason);
  return reason === 'unsupported_country_region_territory'
    ? 'OpenAI does not offer its API where this server is. The key is not saved.'
    : 'OpenAI does not accept this key. Check it, and paste it again.';
}

/**
 * Asks the provider whether it accepts the key: the list of models, which costs nothing. `refused`: the provider says that the key is
 * wrong. `unclear`: no clear answer (no network, a limit, a fault): the key is kept, and the agent's first use shows whether it works.
 * A 401 or a 403 alone is not clear: a good key with limited rights gets them too, because this list can be what it may not read, and
 * so does a new key of Google for its first minutes. So a body of these is read, and only for its reason, one of our own words or a word
 * in capitals (geminiReasonOf): an error text could repeat a part of the request.
 * `MADISON_OPENAI_URL` and `MADISON_GEMINI_URL` are for the tests (a fake provider). The endpoint's request goes through
 * `pinnedGet`: it connects only to a public address that its own lookup gave, and throws the address error for a private one.
 */
export async function checkProviderKey(
  name: ProviderKeyName,
  key: string,
  {
    env = process.env,
    fetchImpl = fetch,
    endpointUrl = null,
    lookupImpl = systemLookup,
    endpointGet = pinnedGet(lookupImpl),
    refusal,
  }: {
    env?: Env;
    fetchImpl?: typeof fetch;
    endpointUrl?: string | null;
    lookupImpl?: Lookup;
    endpointGet?: EndpointGet;
    /** Gets the reason of a refusal, when its body has one. */
    refusal?: { reason: string | null };
  } = {},
): Promise<Check> {
  const base = (value: string | undefined, fallback: string) => (value?.trim() || fallback).replace(/\/+$/, '');
  let url: string;
  let headers: Record<string, string>;
  if (name === 'openai') {
    url = `${base(env.MADISON_OPENAI_URL, 'https://api.openai.com')}/v1/models`;
    headers = { authorization: `Bearer ${key}` };
  } else if (name === 'gemini') {
    url = `${base(env.MADISON_GEMINI_URL, 'https://generativelanguage.googleapis.com')}/v1beta/models?pageSize=1`;
    headers = { 'x-goog-api-key': key };
  } else {
    if (!endpointUrl) return 'unclear';
    // The endpoint's address is the owner's: its request connects only to an address checked at the connection.
    try {
      const { status } = await endpointGet(`${endpointUrl}/models`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (status >= 200 && status < 300) return 'works';
      return status === 401 || status === 403 ? 'refused' : 'unclear';
    } catch (error) {
      if (error instanceof PrivateHostError) throw PRIVATE_HOST();
      return 'unclear';
    }
  }
  try {
    // A redirect is not followed: a 3xx is no clear answer. Never 'error', which a Cloudflare Worker refuses before it asks anything.
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), redirect: 'manual' });
    // Google answers a key that it does not know with 400 (API_KEY_INVALID), and a place that it does not serve with 400 too: only
    // that answer's reason is read, a word in capitals.
    const { status } = response;
    if (status === 401 || status === 403 || (name === 'gemini' && status === 400)) {
      const body = await bodyStart(response, MAX_ERROR_BODY);
      const reason = name === 'gemini' ? geminiReasonOf(body) : openaiReasonOf(body);
      if (refusal) refusal.reason = reason;
      if (status === 400) return 'refused';
      // Google's 401 for a new key has reasons of its own: only the word for a wrong key is clear.
      if (name === 'gemini' && status === 401) return reason === 'API_KEY_INVALID' ? 'refused' : 'unclear';
      return reason !== null && reason !== 'UNAUTHENTICATED' ? 'refused' : 'unclear';
    }
    await response.body?.cancel().catch(() => {});
    return response.ok ? 'works' : 'unclear';
  } catch {
    return 'unclear';
  }
}

// ---- what the agent says

/**
 * Whether the agent's settings (`.env`) have the key, which wins over a typed one. The agent reports only that, never the value.
 * An agent that does not answer is not a reason to refuse: the stored key waits for it.
 */
export async function providerKeyInSettings(name: ProviderKeyName): Promise<boolean> {
  const { provider } = await readAgentProvider().catch(() => ({ provider: null }));
  return provider?.keysInSettings[name] ?? false;
}

/** Has the agent ask for the choice and the keys again. Whether it took them does not change the answer: it asks by itself later. */
async function tellAgent(): Promise<void> {
  const taken = await tellAgentModelChoiceChanged().catch(() => false);
  if (!taken) logger.warn('[madison/setup] the agent service did not take the changed model choice or provider key');
}

// ---- the changes

const choiceSchema = z.strictObject({
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string().trim().max(100).nullish(),
  endpointUrl: z.string().max(ENDPOINT_URL_MAX).nullish(),
});

/**
 * Stores the provider and the model that the owner chose, and has the agent service learn them. A provider that the agent cannot
 * run yet is stored all the same: the provider that ran before keeps running until it can. An endpoint is only for OpenAI; its
 * address is checked.
 */
export async function changeModelChoice(
  db: () => MadisonDb,
  input: unknown,
  { canStore, env = process.env, lookupImpl = systemLookup }: { canStore: boolean; env?: Env; lookupImpl?: Lookup },
): Promise<ModelChoice> {
  if (!canStore) throw NO_SECRET();
  const parsed = choiceSchema.safeParse(input);
  if (!parsed.success) throw fieldError('Choose Claude, OpenAI or Gemini, and a model id of letters, digits and . _ : / -.', 'provider');
  const { provider } = parsed.data;
  const model = parsed.data.model || null;
  if (model !== null && !MODEL_ID_PATTERN.test(model))
    throw fieldError('A model id has only letters, digits and . _ : / -, and at most 100 characters.', 'model');
  let endpointUrl: string | null = null;
  if (parsed.data.endpointUrl?.trim()) {
    if (provider !== 'codex') throw fieldError(`A custom endpoint is for OpenAI only, not ${PROVIDER_LABELS[provider]}.`, 'endpointUrl');
    endpointUrl = normalizeEndpointUrl(parsed.data.endpointUrl);
    if (!endpointUrl) throw fieldError(ENDPOINT_URL_ERROR, 'endpointUrl');
    await requirePublicHost(endpointUrl, lookupImpl);
  }
  const choice: ModelChoice = { provider, model, endpointUrl };
  try {
    const before = await readModelChoice(db, env);
    await storeModelChoice(db(), choice, env);
    // The endpoint's key is sealed with its address, and counts only for it (provider-key.ts): a new address (or none) also takes the
    // stored key away, so no key of an old address stays in the database.
    if (before.choice.endpointUrl !== endpointUrl) await removeProviderKey(db(), 'endpoint');
  } catch {
    // An error of the database names the values of its query, so it goes no further.
    throw NO_DATABASE();
  }
  await tellAgent();
  return choice;
}

const keySchema = z.strictObject({ key: z.string().trim().max(600) });

/**
 * Checks a key that the owner pasted with its provider, stores it sealed in place of the one before, and has the agent service ask
 * for it. A key of the same provider in the agent's `.env` wins, so then this refuses. The endpoint's key is checked at the endpoint
 * of the stored choice, after its address is checked again.
 */
export async function changeProviderKey(
  db: () => MadisonDb,
  name: ProviderKeyName,
  input: unknown,
  {
    canStore,
    env = process.env,
    fetchImpl = fetch,
    lookupImpl = systemLookup,
    endpointGet,
  }: { canStore: boolean; env?: Env; fetchImpl?: typeof fetch; lookupImpl?: Lookup; endpointGet?: EndpointGet },
): Promise<{ checked: boolean }> {
  if (await providerKeyInSettings(name))
    throw refuse(409, `Madison’s settings have ${PROVIDER_KEY_SETTINGS[name]} (in .env), and it wins over what is typed here.`);
  if (!canStore) throw NO_SECRET();
  const parsed = keySchema.safeParse(input);
  // Not the error of zod, which can repeat what it read.
  if (!parsed.success || !KEY_PATTERNS[name].test(parsed.data.key)) throw fieldError(KEY_FORM_HELP[name], 'key');
  const { key } = parsed.data;
  let endpointUrl: string | null = null;
  if (name === 'endpoint') {
    endpointUrl = (await readModelChoice(db, env).catch(() => null))?.choice.endpointUrl ?? null;
    if (!endpointUrl) throw refuse(409, 'Save the address of the endpoint first, then its key.');
    await requirePublicHost(endpointUrl, lookupImpl);
  }
  const refusal: { reason: string | null } = { reason: null };
  const check = await checkProviderKey(name, key, {
    env,
    fetchImpl,
    endpointUrl,
    lookupImpl,
    refusal,
    ...(endpointGet ? { endpointGet } : {}),
  });
  if (check === 'refused')
    throw fieldError(
      name === 'endpoint' ? 'The endpoint does not accept this key. Check it, and paste it again.' : refusalText(name, refusal.reason),
      'key',
    );
  try {
    await storeProviderKey(db(), name, key, env, endpointUrl);
    // The key is sealed with the address that it was checked at, and counts only for it (provider-key.ts). When the address changed
    // in the meantime the person learns it; nothing is removed, because the row may hold the key of a later request by now.
    if (name === 'endpoint' && (await readModelChoice(db, env)).choice.endpointUrl !== endpointUrl)
      throw refuse(409, 'The address of the endpoint changed. Paste its key again.');
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw NO_DATABASE();
  }
  await tellAgent();
  return { checked: check === 'works' };
}

/** Removes a stored key, and has the agent service learn it. A key in `.env` is not touched. */
export async function deleteProviderKey(db: () => MadisonDb, name: ProviderKeyName): Promise<void> {
  try {
    await removeProviderKey(db(), name);
  } catch {
    throw NO_DATABASE();
  }
  await tellAgent();
}
