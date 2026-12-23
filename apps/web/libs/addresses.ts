/**
 * The addresses of the app's pages: the one list for the return after a login. An address that a person or another
 * site gives is only compared with it, so nothing here can lead to another host. libs/__tests__/addresses.test.ts compares it with the
 * app folder: a new page goes in here too.
 */
const APP_PAGES: ReadonlySet<string> = new Set([
  '/',
  '/ad-accounts',
  '/brain',
  '/chat',
  '/reports',
  '/rules',
  '/settings',
  '/setup',
  '/setup/your-data',
]);
/** A chat report's own page, by the id of the report (libs/reports/params.ts). */
const REPORT = /^\/reports\/[0-9a-f]{24}$/;

export const isAppPage = (path: string): boolean => APP_PAGES.has(path) || REPORT.test(path);

/** Where the pages were until December 2026: links in chats, mails and bookmarks still have it. */
const OLD = '/app';
const withoutOld = (path: string): string => (path === OLD ? '/' : path.startsWith(`${OLD}/`) ? path.slice(OLD.length) : path);

/**
 * Where an old address (`/app/chat`) is now, or null for an address that is not an old one. The target is `/` or a page of the list above,
 * never a part of what was asked, so an old link cannot lead to another host. The caller keeps the query.
 */
export function newAddressOf(path: string): string | null {
  const page = withoutOld(path);
  if (page === path) return null;
  const known = page.replace(/\/$/, '');
  return isAppPage(known) ? known : '/';
}

/** Longer than any address of the app: a longer one is dropped, not cut. */
const MAX_LENGTH = 2000;
/** What the router adds to the address of a page's data (Next, and vinext). No page reads it. */
const ROUTER_PARAM = '_rsc';

/**
 * The address where a person goes on after a login (`/?next=<address>`), or null: a page of the app, with its query. Anybody can write a link with
 * a `next`, so it is read again wherever it comes in. The path must be on the list as it is, or be an old address of a page on it (a login that
 * began before the addresses changed), and the query is written anew.
 */
export function returnAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return null;
  const at = value.indexOf('?');
  const path = withoutOld(at < 0 ? value : value.slice(0, at));
  if (!isAppPage(path)) return null;
  // A fragment has no meaning here: in a query it is data of the last value.
  const query = new URLSearchParams(at < 0 ? '' : value.slice(at + 1));
  query.delete(ROUTER_PARAM);
  return query.size > 0 ? `${path}?${query}` : path;
}

/** The login page: with why the person is there (`error`), the invite they bring, and where they go on after the login. */
export function loginAddress({
  error,
  invite,
  next,
}: { error?: string | null; invite?: string | null; next?: string | null } = {}): string {
  const query = new URLSearchParams();
  if (error) query.set('error', error);
  if (invite) query.set('invite', invite);
  const back = returnAddress(next);
  // The first page is where a login leads anyway.
  if (back && back !== '/') query.set('next', back);
  return query.size > 0 ? `/?${query}` : '/';
}

/** Where every login of a hosted Madison lands (app/join): it opens the app, unless an invite asks for an answer. */
export function joinAddress({ invite, next }: { invite?: string | null; next?: string | null } = {}): string {
  const query = new URLSearchParams();
  if (invite) query.set('invite', invite);
  const back = returnAddress(next);
  if (back && back !== '/') query.set('next', back);
  return query.size > 0 ? `/join?${query}` : '/join';
}
