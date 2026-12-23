import { isCloudMode } from '@/libs/auth/cloud-staff';
import { TURNS_WORKSPACE_ID } from '@/libs/cloud-smoke';

/** The pages that were a `?view=` of Zernio's single Madison page, and are their own page here. A Map, so `?view=constructor` finds nothing. */
const VIEW_PAGES = new Map([
  ['chat', '/chat'],
  ['brain', '/brain'],
]);
/** Where a view moved to; nothing for a page this app does not have (`?view=proposals` is then Monitoring, as an unknown view is). */
const pageOf = (view: string): string | undefined => VIEW_PAGES.get(view);

export type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Where an old `/?view=...` link now lives, with the rest of its query kept (`conversation`, `ask`, `demo`);
 * null when the link is Monitoring's own. An unknown view is Monitoring, as it was in Zernio.
 */
export function legacyViewHref(searchParams: SearchParams): string | null {
  const view = searchParams.view;
  const page = typeof view === 'string' ? pageOf(view) : undefined;
  if (!page) return null;
  return hrefWithQuery(page, searchParams, 'view');
}

/** `page` with the query of `searchParams`, but for `drop`. */
function hrefWithQuery(page: string, searchParams: SearchParams, drop?: string): string {
  const rest = new URLSearchParams();
  for (const [name, value] of Object.entries(searchParams)) {
    if (name === drop || value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) rest.append(name, one);
  }
  const query = rest.toString();
  return query ? `${page}?${query}` : page;
}

/**
 * `?demo=1`: the made-up pages (an alert and a report, a chat with staged ad changes, a brain). Self-hosted, for anyone signed
 * in; in a hosted Madison only for one workspace of the smoke test, read from the session on the server, so no customer opens fake
 * ad changes and numbers that look like their account's.
 */
export const isDemo = (searchParams: SearchParams, staff: { workspaceId?: string | null }, cloud = isCloudMode()): boolean =>
  searchParams.demo === '1' && (!cloud || staff.workspaceId === TURNS_WORKSPACE_ID);
