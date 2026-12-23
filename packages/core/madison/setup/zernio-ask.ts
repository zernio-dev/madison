import { relayedText } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { type ZernioApi, ZernioApiError, type ZernioApiRequest, zernioApiKey, zernioV2 } from '../../zernio-api';
import { needsZernio } from './zernio-billing';

/** Zernio asks the ad platform before it answers. */
const TIMEOUT_MS = 45_000;
/** The end of all calls of a connect together, with a second try: before the 60 s of its route (`maxDuration`), whose end has no words. */
export const CONNECT_MS = 50_000;
/** A second try waits as long as Zernio says, else this long. Longer than `LONGEST_PAUSE_S`, the person decides. */
const PAUSE_S = 1;
const LONGEST_PAUSE_S = 5;

function client(allMs?: number): ZernioApi {
  const key = zernioApiKey(process.env);
  if (!key)
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'Madison has no access to Zernio now. Check Zernio in Settings',
    });
  return patient(zernioV2(key, process.env, { timeoutMs: TIMEOUT_MS }), allMs);
}

/** The call that each error of Zernio came from, and how long it took. */
const failedCalls = new WeakMap<ZernioApiError, { route: string; ms: number }>();

/**
 * Whether the same call can work a moment later. A read: when Zernio was busy, had an error of its own, or was not reached. A write only
 * when Zernio was busy: it then did nothing. A clear no, a login that Zernio does not know and a call that took its whole time are final.
 */
function passes(method: ZernioApiRequest<unknown>['method'], { reason, details: { status = 0 } }: ZernioApiError): boolean {
  return reason === 'rate-limited' || (method === 'GET' && (reason === 'network' || (reason === 'http' && status >= 500)));
}

/**
 * Zernio's client, with one second try for a failure that passes. `allMs` is an end for all its calls together. When Zernio was busy and
 * says how long, no call of this client goes out before then: a longer wait than a person has ends each of them with that same answer.
 */
function patient(zernio: ZernioApi, allMs?: number): ZernioApi {
  const end = allMs === undefined ? undefined : AbortSignal.timeout(allMs);
  let busy: { until: number; error: ZernioApiError } | null = null;
  const quiet = async (): Promise<void> => {
    while (busy && busy.until > Date.now()) {
      const pause = busy.until - Date.now();
      if (pause > LONGEST_PAUSE_S * 1000) throw busy.error;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  };
  const once = async <T>(call: ZernioApiRequest<T>): Promise<T> => {
    await quiet();
    const started = Date.now();
    try {
      return await zernio.request({ ...call, stop: end });
    } catch (error) {
      if (error instanceof ZernioApiError && error.reason === 'rate-limited')
        busy = { until: Math.max(busy?.until ?? 0, Date.now() + (error.details.retryAfterSeconds ?? PAUSE_S) * 1000), error };
      if (error instanceof ZernioApiError)
        failedCalls.set(error, { route: `${call.method} ${call.path.replace(/\/[^/]*\d[^/]*/g, '/{id}')}`, ms: Date.now() - started });
      throw error;
    }
  };
  const request = async <T>(call: ZernioApiRequest<T>): Promise<T> => {
    try {
      return await once(call);
    } catch (error) {
      if (!(error instanceof ZernioApiError) || !passes(call.method, error)) throw error;
      const pause = error.details.retryAfterSeconds ?? PAUSE_S;
      if (pause > LONGEST_PAUSE_S) throw error;
      await new Promise((resolve) => setTimeout(resolve, pause * 1000));
      return once(call);
    }
  };
  return {
    request,
    get: (path, query, schema) => request({ method: 'GET', path, query, schema }),
    post: (path, body, schema) => request({ method: 'POST', path, body, schema }),
  };
}

/** One line for each refusal that a person gets. It has no id, no name and no text of Zernio. */
export function logRefusal(refusal: { route?: string; ms?: number; status?: number; code?: string; reason?: string }): void {
  const code = refusal.code && /^[a-z0-9_]{1,64}$/i.test(refusal.code) ? refusal.code : undefined;
  logger.warn('[madison/setup] Zernio did not do what a person asked', { ...refusal, code });
}

/** Zernio's refusal in its own words when they are a plain sentence (`relayedText`), for the signed-in owner, who made the request. */
function relayed(error: unknown): unknown {
  if (!(error instanceof ZernioApiError)) return error;
  const { status, code, said } = error.details;
  logRefusal({ ...failedCalls.get(error), status, code, reason: error.reason });
  if (status === 401)
    return new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Zernio does not accept this Madison. Check Zernio in Settings',
    });
  if (status === 429)
    return new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'Zernio is busy. Try again in a minute.' });
  if (status && status >= 400 && status < 500 && said) {
    const needs = needsZernio(error.details);
    return new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: status === 404 ? 404 : 409,
      message:
        needs?.text ??
        relayedText({
          where: `Zernio set-up, answer ${status}`,
          said,
          text: 'Zernio did not accept this. Reload the page and try again.',
          log: (line) => logger.error(line),
        }),
      ...(needs?.page ? { details: { zernioPage: needs.page } } : {}),
    });
  }
  return new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 502, message: 'Zernio did not answer as expected. Try again.' });
}

/**
 * One run of calls to Zernio with the key of this install; a refusal becomes an error that a person can read. With `allMs` the run ends
 * after it: a list gives what it has read by then.
 */
export async function ask<T>(call: (zernio: ZernioApi) => Promise<T>, { allMs }: { allMs?: number } = {}): Promise<T> {
  try {
    return await call(client(allMs));
  } catch (error) {
    throw relayed(error);
  }
}
