import { withLocalMoments } from '@madison/core/limits/retry-time';

const AWAY = 'Madison does not answer right now.';

/** What a person reads when an answer has no words of Madison's: the page of a proxy or of the host, or an empty answer. */
function plainStatus(status: number, writes: boolean): string {
  if (status === 401) return 'You are logged out. Log in again.';
  if (status === 403) return 'You have no access to this. Ask the owner of the workspace.';
  if (status === 404) return 'This is not here any more. Reload the page.';
  if (status === 413) return 'This is too large for Madison.';
  if (status === 429) return 'Madison gets too many requests. Wait a minute, and try again.';
  if (status >= 400 && status < 500) return 'Madison could not do this. Reload the page, and try again.';
  // A page of a proxy, or an answer that nobody can read, says nothing about the work behind it.
  return writes ? `${AWAY} It may still be done: look before you try again.` : `${AWAY} Try again in a minute.`;
}

export interface FailedRequest {
  message: string;
  /** The field that a refusal names, so a form can show the problem there. */
  param: string | null;
  details?: unknown;
}

const wordsOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/**
 * Why a request to one of Madison's routes failed, for the person: the route's own words (`{ error }`), else `fallback`, else a plain
 * sentence for the status. Never the bare status or the body. A moment in the words is in the person's own time. `writes`: the request changes something.
 */
export async function failedRequest(
  response: Response,
  { fallback, writes = false }: { fallback?: string; writes?: boolean } = {},
): Promise<FailedRequest> {
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
    message?: unknown;
    param?: unknown;
    details?: unknown;
  } | null;
  return {
    message: withLocalMoments(wordsOf(body?.message) ?? wordsOf(body?.error) ?? fallback ?? plainStatus(response.status, writes)),
    param: wordsOf(body?.param),
    ...(body?.details === undefined ? {} : { details: body.details }),
  };
}
