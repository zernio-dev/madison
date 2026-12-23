import { isValidObjectId } from '@madison/core/api/database-id';

const PARAM = 'conversation';

export function readConversationId(params: URLSearchParams): string | null {
  const id = params.get(PARAM);
  return id && isValidObjectId(id) ? id : null;
}

/** Rewrites the address in place, so a reload or a pasted link opens the same conversation; Next keeps `useSearchParams` in step. */
export function writeConversationId(id: string | null): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(PARAM, id);
  else url.searchParams.delete(PARAM);
  if (url.href !== window.location.href) window.history.replaceState(null, '', url);
}
