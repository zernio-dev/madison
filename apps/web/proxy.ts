import { getSessionCookie } from 'better-auth/cookies';
import { type NextRequest, NextResponse } from 'next/server';

import { loginAddress, newAddressOf } from '@/libs/addresses';
import { opensWithoutSession } from '@/libs/auth/gate';
import { PAGE_ADDRESS, SHOWS_LOGIN } from '@/libs/auth/page-address';
import { SIGNED_OUT } from '@/libs/auth/sign-in-errors';

/** What a page of the app shows is of one person: no cache keeps it, and the browser's Back asks again after a logout. */
const NO_STORE = 'private, no-store';

/** The folder of the login page. A person never sees this address: the login page is what `/` shows to a visitor. */
const LOGIN = '/login';
/** What only the login page reads in the address of the first page: a login that failed, an invite, a button of the landing, the way back. */
const FOR_THE_LOGIN = ['error', 'invite', 'start', 'next'];
/** On the way back from the login at an ad platform (`?connect=`), an `error` is for the page of the app. */
const asksForLogin = (query: URLSearchParams): boolean => !query.has('connect') && FOR_THE_LOGIN.some((name) => query.has(name));

/**
 * The gate of the app, closed by default: without a session only the short list of libs/auth/gate.ts opens, and every other address
 * leads to the login page, which says that the person is logged out and comes back to a page of the app after the login (`next`): the
 * cookie ends with the session, so this is also where an expired session ends up.
 *
 * It looks only for the session cookie, with no database or network call, so a logged-in person is never sent away here. The page's
 * own check (`requireStaff`) stays the real gate for a cookie that is expired, forged, or of somebody who may not use this Madison.
 *
 * `/` is Monitoring with a session and the login page without one, with no redirect. An address from before the pages lost their `/app`
 * goes to the new one, with its query.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname, search, searchParams } = request.nextUrl;
  const moved = pathname === LOGIN ? '/' : newAddressOf(pathname);
  if (moved) return noStore(NextResponse.redirect(new URL(`${moved}${search}`, request.nextUrl), 307));
  const signedIn = Boolean(getSessionCookie(request));
  const forLogin = asksForLogin(searchParams);
  // For the page: always written or dropped here, so what the browser sends under these names never counts.
  const headers = new Headers(request.headers);
  headers.set(PAGE_ADDRESS, `${pathname}${search}`);
  headers.delete(SHOWS_LOGIN);
  if (pathname === '/' && (forLogin || !signedIn)) {
    headers.set(SHOWS_LOGIN, '1');
    // The query of an old link (`/?view=chat`) is of a page of the app, and the login goes on there. The login's own query is not.
    if (forLogin) headers.delete(PAGE_ADDRESS);
    return noStore(NextResponse.next({ request: { headers } }));
  }
  if (opensWithoutSession(pathname)) return NextResponse.next();
  // The page's own check does not know its address: the header says it.
  if (signedIn) return noStore(NextResponse.next({ request: { headers } }));
  // The choice about an invite is no page to come back to: every login leads there, with the invite of the link.
  const back =
    pathname === '/join' ? { invite: searchParams.get('invite'), next: searchParams.get('next') } : { next: `${pathname}${search}` };
  const login = new URL(loginAddress({ error: SIGNED_OUT, ...back }), request.nextUrl);
  // A form of a page that is open since before the logout: the browser opens the login page, and does not send the form to it.
  const reads = request.method === 'GET' || request.method === 'HEAD';
  return noStore(NextResponse.redirect(login, reads ? 307 : 303));
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', NO_STORE);
  return response;
}

/**
 * Everything but /api. Its routes answer 401 themselves (`requireStaffApi`), never with a redirect, and Next keeps only the first 10 MB
 * of a body that passes a proxy, which would cut the import of a brain. No page can be below /api: it has only routes (__tests__/without-session.test.ts).
 */
export const config = {
  matcher: ['/((?!api/).*)'],
};
