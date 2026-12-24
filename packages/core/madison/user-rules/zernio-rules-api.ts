import type { ZodType } from 'zod';
import { z } from 'zod';
import { relayedText, reportError } from '@madison/errors';
import { ErrorCodes } from '../../api/error-codes';
import { ApiError } from '../../api/errors';
import { currentWorkspaceId, getDb } from '../../db/client';
import { logger } from '../../logger';
import {
  envZernioKey,
  retryAfterOf,
  tryAgainText,
  type ZernioApi,
  zernioApiFromEnv,
  zernioApiKey,
  zernioV2,
  zernioV2Url,
} from '../../zernio-api/client';
import { cloudMode } from '../install-mode';
import { ZERNIO_BOTH_WRITE } from '../setup/cloud-keys-contract';
import { requireActiveWorkspace } from '../workspace-active';
import { workspaceContext } from '../workspace-context';
import { refuseDeleted } from '../workspace-exit/refuse-deleted';

/** The few calls of Zernio's API v2 that the Rules page makes. v2 has its own origin and its own error shape. */

const TIMEOUT_MS = 30_000;
/** All reads of one list together: a page of the app waits for them. */
export const LIST_MS = 50_000;
/** The time for one more read of a list that must end at `until`. */
export const timeLeft = (until: number) => Math.max(0, Math.min(TIMEOUT_MS, until - Date.now()));

const errorSchema = z.object({
  error: z.object({
    message: z.string(),
    code: z.string().optional(),
    param: z.string().nullish(),
    issues: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .nullish()
      .catch(null),
  }),
});

interface Call<T> {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  /** A POST that changes nothing in Zernio, such as a preview. */
  changesNothing?: boolean;
  timeoutMs?: number;
  /** What a 404 means, for a person. */
  gone?: string;
  /** Told, after a 2xx answer, whether Zernio replayed its earlier answer to the same Idempotency-Key (`Idempotent-Replayed`). */
  replayed?: (yes: boolean) => void;
  schema: ZodType<T>;
}

export type ZernioRulesApi = <T>(call: Call<T>) => Promise<T>;

/** After a write with no clear answer the change may be there: a second try could make a second rule. */
const noAnswer = (isRead: boolean) =>
  isRead ? 'Zernio did not answer. Try again.' : 'Zernio did not answer. Look at the list before you try again: the change may be there.';
const unreachable = (message: string) => new ApiError({ code: ErrorCodes.PROVIDER_UNAVAILABLE, message });

/** Zernio's refusal in Madison's shape, with the field at fault, so that the form can show the reason there. */
function refusalOf({ response, body, isRead, gone }: { response: Response; body: unknown; isRead: boolean; gone: string }): ApiError {
  const { status } = response;
  const parsed = errorSchema.safeParse(body);
  const error = parsed.success ? parsed.data.error : null;
  const issues = error?.issues ?? [];
  const [problem] = issues;
  // Zernio names every problem at once: the person sees all of them, and the form marks the field of the first.
  const said = issues.length ? [...new Set(issues.map((issue) => issue.message))].join(' ') : error?.message;
  const words = (text: string) => relayedText({ where: `Zernio rules, answer ${status}`, said, text, log: (line) => logger.error(line) });
  const param = problem?.path ?? error?.param ?? undefined;
  if (status === 400 || status === 422)
    return new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      message: words('Zernio did not accept this change of the rule. Check the rule, and try again.'),
      param,
    });
  if (status === 403)
    return new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      message: `Zernio refused this: ${words('Madison may not do it there.')}`,
    });
  if (status === 401)
    return new ApiError({
      code: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      message: 'Zernio does not let Madison in now. Check Zernio in Settings.',
    });
  if (status === 404) return new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, message: gone });
  if (status === 409) {
    const stale = error?.code === ErrorCodes.AUTOMATION_STALE;
    return new ApiError({
      code: stale ? ErrorCodes.AUTOMATION_STALE : ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: stale
        ? 'Someone changed this rule in Zernio at the same time. Close it, look at the list and try again.'
        : words('Zernio cannot do this now. Look at the list and try again.'),
    });
  }
  if (status === 429) {
    const retryAfterSeconds = retryAfterOf(response);
    return new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: `Zernio is busy. ${tryAgainText(retryAfterSeconds)}`,
      retryAfterSeconds,
    });
  }
  // The ad platform said no, and Zernio passes its reason on.
  if (error?.code === 'platform_api_error')
    return unreachable(
      words(
        `The ad platform did not accept this. ${isRead ? 'Try again.' : 'Look at the list before you try again: a part of it may be done.'}`,
      ),
    );
  return unreachable(noAnswer(isRead));
}

function createZernioRulesApi({
  apiKey,
  baseUrl,
  fetchImpl = fetch,
}: {
  apiKey: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
}): ZernioRulesApi {
  return async ({
    method,
    path,
    query = {},
    headers,
    body,
    changesNothing = method === 'GET',
    timeoutMs = TIMEOUT_MS,
    gone = 'This rule is no longer in Zernio',
    replayed,
    schema,
  }) => {
    const url = new URL(`${baseUrl.replace(/\/$/, '')}${path}`);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, value);
    let response: Response;
    let answer: unknown;
    try {
      // A redirect is not followed: fetch would drop the key on another origin and turn a POST into a GET.
      response = await fetchImpl(url.toString(), {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
      });
      answer = await response.json().catch(() => null);
    } catch {
      throw unreachable(noAnswer(changesNothing));
    }
    // The key's rights may have changed: forget what Madison kept of them, so the next read asks Zernio again.
    if (response.status === 403) {
      keyAccess.delete(accessKeyOf(baseUrl, apiKey));
      dropped += 1;
    }
    if (!response.ok) throw refusalOf({ response, body: answer, isRead: changesNothing, gone });
    const parsed = schema.safeParse(answer);
    if (!parsed.success) {
      const { text } = reportError({
        where: `Zernio rules, ${method} ${path}`,
        error: parsed.error,
        text: changesNothing
          ? "Madison could not read Zernio's answer. Try again."
          : "Madison could not read Zernio's answer. Look at the list before you try again: the change may be there.",
        log: (line) => logger.error(line),
      });
      throw unreachable(text);
    }
    replayed?.(response.headers.get('Idempotent-Replayed') === 'true');
    return parsed.data;
  };
}

type Env = Record<string, string | undefined>;

/**
 * A key for the rules alone wins. Without it the page uses the web app's own Zernio key. In cloud mode only the
 * workspace's own key: a key of the settings would make rules in every workspace's Zernio.
 */
function rulesKey(env: Env): string {
  const apiKey = (cloudMode(env) || cloudMode() ? undefined : env.ZERNIO_RULES_API_KEY) || zernioApiKey(env);
  if (apiKey) return apiKey;
  throw new ApiError({
    code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
    status: 503,
    message: 'Madison is not connected to Zernio. Connect it in Settings, or set ZERNIO_API_KEY on the web app.',
  });
}

/** The same key for Madison's own rules: v1, where they are made, and v2, where a connection says what it is. */
export const ownRulesApis = (env: Env = process.env): { api: ZernioApi; v2: ZernioApi } => {
  const key = rulesKey(env);
  return { api: zernioApiFromEnv({ ZERNIO_API_KEY: key, ZERNIO_URL: env.ZERNIO_URL }), v2: zernioV2(key, env) };
};

/** A write asks first whether the workspace of the request is being deleted: its owner can delete it while a click is under way. */
export function zernioRulesApi(env: Env = process.env): ZernioRulesApi {
  const api = createZernioRulesApi({ apiKey: rulesKey(env), baseUrl: zernioV2Url(env) });
  return async (call) => {
    const workspaceId = call.method === 'GET' || call.changesNothing ? null : currentWorkspaceId();
    if (workspaceId) await refuseDeleted(getDb(), workspaceId);
    return api(call);
  };
}

/**
 * `login`: a hosted workspace with a Zernio login. `key`: one with an API key, or a key in the settings. `own`: a self-hosted install
 * that can also use the Zernio login of its owner.
 */
const READ_ONLY = {
  login:
    'Madison can only read in Zernio. To make rules here, an owner presses “Allow changes” beside Zernio, in Settings or in the set-up.',
  key: 'This Zernio key can only read. Use a read-write key to make rules here.',
  own: `Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again in Settings and ${ZERNIO_BOTH_WRITE} there.`,
};
const LIMITED = {
  login:
    'Madison may not change ad rules in Zernio. To make rules here, an owner presses “Allow changes” beside Zernio, in Settings or in the set-up.',
  key: 'This Zernio key may not change ad rules. Use a read-write key with access to Accounts and Ads to make rules here.',
  own: `Madison may not change ad rules in Zernio. Use a read-write key with access to Accounts and Ads, or connect Zernio again in Settings and ${ZERNIO_BOTH_WRITE} there.`,
};
/** The resource groups Zernio holds a change of an ad rule to: the automation operations and the rules themselves. */
const RULES_GROUPS = ['accounts', 'ads'];
const ACCESS_FRESH_MS = 60 * 1000;
/** Short, so that a slow answer does not hold back a list that is ready. */
const ACCESS_TIMEOUT_MS = 5_000;
const accessSchema = z.object({
  access: z.object({ readOnly: z.boolean(), readOnlyResourceGroups: z.array(z.string()), disabledResourceGroups: z.array(z.string()) }),
  // Null for a login: Zernio does not say which profiles it sees.
  key: z.object({ scope: z.string() }).nullish().catch(undefined),
});
interface KeyAccess {
  /** Why the key may not change rules, in words; null when it may. */
  readOnlyBecause: string | null;
  /** The profiles that the key sees: Zernio's list leaves out the rules of the others. `unclear`: Zernio did not say it in a form that Madison knows. */
  profiles: 'all' | 'some' | 'login' | 'unclear';
}
const keyAccess = new Map<string, KeyAccess & { readAt: number }>();
const accessKeyOf = (baseUrl: string, apiKey: string) => `${baseUrl.replace(/\/$/, '')} ${apiKey}`;
/** Counts the 403 answers. A read that was in flight during one does not keep its answer: it may come from before the change. */
let dropped = 0;

/** Memory stays small: an entry that is too old to use is removed when any key is read. No timer. */
function forgetStaleAccess(now: number): void {
  for (const [key, entry] of keyAccess) if (now - entry.readAt >= ACCESS_FRESH_MS) keyAccess.delete(key);
}

/** What Zernio says of the key. Kept for 1 minute, and dropped when Zernio answers 403 to this key: the page reads its list every minute. A failed read throws and is not kept. */
export async function readKeyAccess(env: Env = process.env): Promise<KeyAccess> {
  const key = accessKeyOf(zernioV2Url(env), rulesKey(env));
  forgetStaleAccess(Date.now());
  const known = keyAccess.get(key);
  if (known) return known;
  const droppedBefore = dropped;
  const { access, key: about } = await zernioRulesApi(env)({
    method: 'GET',
    path: '/auth/verify',
    timeoutMs: ACCESS_TIMEOUT_MS,
    schema: accessSchema,
  });
  const closed = [...access.readOnlyResourceGroups, ...access.disabledResourceGroups];
  const cloud = cloudMode(env) || cloudMode();
  const withLogin = cloud && workspaceContext()?.zernioLogin === 'connected';
  const uses = withLogin ? 'login' : cloud || env.ZERNIO_RULES_API_KEY || envZernioKey(env) ? 'key' : 'own';
  const limited = RULES_GROUPS.some((group) => closed.includes(group));
  const readOnlyBecause = access.readOnly ? READ_ONLY[uses] : limited ? LIMITED[uses] : null;
  const profiles = about === null ? 'login' : about?.scope === 'full' ? 'all' : about?.scope === 'profiles' ? 'some' : 'unclear';
  const said: KeyAccess = { readOnlyBecause, profiles };
  if (dropped === droppedBefore) keyAccess.set(key, { ...said, readAt: Date.now() });
  return said;
}

/** Why the key may not change rules, in words; null when it may. */
export const whyReadOnly = async (env: Env = process.env): Promise<string | null> => (await readKeyAccess(env)).readOnlyBecause;

/** For a list whose rows have a button that writes: no button while Zernio does not say what the key may do. */
export const canWriteRules = (env: Env = process.env): Promise<boolean> =>
  whyReadOnly(env).then(
    (why) => why === null,
    () => false,
  );

/**
 * The API for a write, from a click of a person. Refuses a suspended workspace, and a key that may not change rules, before anything
 * is sent. A pause does not use it.
 */
export async function writingRulesApi(env: Env = process.env): Promise<ZernioRulesApi> {
  await requireActiveWorkspace(env);
  return rulesApiOfWriter(env);
}

/** The API with a key that may change rules, for the look that comes before a write (the review): it does not ask for the workspace's status. */
export async function rulesApiOfWriter(env: Env = process.env): Promise<ZernioRulesApi> {
  const message = await whyReadOnly(env);
  if (message) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, message });
  return zernioRulesApi(env);
}
