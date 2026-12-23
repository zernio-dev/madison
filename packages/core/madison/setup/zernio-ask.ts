import { relayedText } from '@madison/errors';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { logger } from '@madison/core/logger';
import { type ZernioApi, ZernioApiError, zernioApiKey, zernioV2 } from '../../zernio-api';

/** Zernio asks the ad platform before it answers. */
const TIMEOUT_MS = 45_000;

function client(): ZernioApi {
  const key = zernioApiKey(process.env);
  if (!key)
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'Madison has no access to Zernio now. Check Zernio in Settings',
    });
  return zernioV2(key, process.env, { timeoutMs: TIMEOUT_MS });
}

/** Zernio's refusal in its own words when they are a plain sentence (`relayedText`), for the signed-in owner, who made the request. */
function relayed(error: unknown): unknown {
  if (!(error instanceof ZernioApiError)) return error;
  const { status, said } = error.details;
  if (status === 401)
    return new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Zernio does not accept this Madison. Check Zernio in Settings',
    });
  if (status && status >= 400 && status < 500 && said)
    return new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: status === 404 ? 404 : 409,
      message: relayedText({
        where: `Zernio set-up, answer ${status}`,
        said,
        text: 'Zernio did not accept this. Reload the page and try again.',
        log: (line) => logger.error(line),
      }),
    });
  return new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 502, message: 'Zernio did not answer as expected. Try again.' });
}

/** One run of calls to Zernio with the key of this install; a refusal becomes an error that a person can read. */
export async function ask<T>(call: (zernio: ZernioApi) => Promise<T>): Promise<T> {
  try {
    return await call(client());
  } catch (error) {
    throw relayed(error);
  }
}
