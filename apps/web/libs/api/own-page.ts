import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

import { isLocalAuth } from '@/libs/auth/config';

/**
 * The origin of the page that a request comes from when it is a page of this app, else null: the host of its `Origin` is exactly the
 * host that it asks. A browser sends an `Origin` with every request that is not a GET or a HEAD.
 */
export function ownPageOrigin(headers: Headers): string | null {
  const origin = headers.get('origin');
  return origin && URL.canParse(origin) && new URL(origin).host === headers.get('host') ? origin : null;
}

export const notOwnPage = (message = 'Make this change from a page of Madison') =>
  new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message });

/**
 * A 403 for a read that another site started, for one that costs a lot (the export): a link there opens it with the session of the person.
 * An address that the person types, and a browser that does not say where a request comes from, go on.
 */
export function refuseOtherSite(request: Request, message: string): void {
  if (['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site') ?? '')) throw notOwnPage(message);
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isChange = (request: Request): boolean => !READS.has(request.method);

/**
 * A 403 for a change that does not come from a page of this app. The session cookie alone does not say so: the browser also sends it
 * with a request from a page at another address of the same domain. Not on a computer of one's own (`MADISON_AUTH=local`), which has its
 * own rule for the address (auth/local-request.ts).
 */
export function requireOwnPage(request: Request): void {
  if (!isChange(request) || isLocalAuth() || ownPageOrigin(request.headers)) return;
  throw notOwnPage();
}
