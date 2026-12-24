import type { ZernioApiError } from '@madison/core/zernio-api/client';

/** Zernio, or the ad platform behind it, had no answer at that moment. */
const PASSING_STATUS: ReadonlySet<number> = new Set([500, 502, 503, 504]);
/** Meta could not finish a big query. The same query works at another time of the day. */
const TOO_LARGE = 'query_too_large';
/** A limit that ends within this time is over before a second try. A longer one, or one that names no time, can be the limit of a day. */
const SHORT_LIMIT_S = 3_600;

/** Why the same read can work some hours later, in a few words for the log; null when it cannot: a login, a right, a plan or a wrong request. */
export function passingReason({ reason, details }: Pick<ZernioApiError, 'reason' | 'details'>): string | null {
  if (reason === 'timeout' || reason === 'network') return reason;
  if (reason === 'rate-limited') return (details.retryAfterSeconds ?? Infinity) <= SHORT_LIMIT_S ? 'rate limit' : null;
  if (reason !== 'http') return null;
  if (details.code === TOO_LARGE) return 'query too large';
  return PASSING_STATUS.has(details.status ?? 0) ? `answer ${details.status}` : null;
}

/** The first reason when every answer of Zernio is one that can pass, and there is one; else null. A source that failed only because another one did says nothing. */
export function allPassing(sources: ReadonlyArray<{ status: string; passing?: string | null }>): string | null {
  const reasons = sources.flatMap(({ passing }) => (passing === undefined ? [] : [passing]));
  return reasons.every((reason) => reason !== null) ? (reasons[0] ?? null) : null;
}
