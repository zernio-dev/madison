import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { ZERNIO_LOGIN_SCOPES, ZERNIO_READ_SCOPES, type ZernioOAuthClient } from '@madison/core/madison/zernio-login/client';
import { ZERNIO_CONNECT_PATHS, ZERNIO_CONNECT_WISHES, type ZernioConnectFrom } from '@madison/core/madison/setup/cloud-keys-contract';

import { shortAddress } from '@/libs/addresses';

/**
 * "Connect Zernio" in Settings and in the set-up of a hosted workspace: its owner gives the workspace a login, apart from the sign-in.
 * The start waits in a cookie of the owner's browser, signed with the app's secret, that names the workspace, the person, the state
 * of the way back and the PKCE verifier. So the way back works on any instance of the app, for that person in that workspace only,
 * and for `MAX_AGE_S`. A login that has to connect the workspace too goes on by the same way (`login`).
 */
export const ZERNIO_CONNECT_COOKIE = 'madison_zernio_connect';
const COOKIE_PATH = '/api/settings/zernio-login';
/** Under the app's address: the second address that Madison's client is registered with at Zernio. */
const ZERNIO_CONNECT_CALLBACK = `${COOKIE_PATH}/callback`;
const MAX_AGE_S = 15 * 60;

/** A page of this app, and not `//host`, which a browser reads as another site. */
const OWN_PAGE = /^\/(?![/\\])/;
/** It goes with the person to Zernio and back in the cookie, where a longer one would not fit. */
const LONGEST_PAGE = 1500;
/** Where a login that goes on leads: `address` when it is a page of this app (`shortAddress`), else the first page. */
export const landingOf = (address: string): string => {
  const page = shortAddress(address, LONGEST_PAGE);
  return OWN_PAGE.test(page) && page.length <= LONGEST_PAGE ? page : '/';
};

const pendingSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  state: z.string().min(1),
  verifier: z.string().min(1),
  from: z.enum(Object.keys(ZERNIO_CONNECT_PATHS) as [ZernioConnectFrom, ...ZernioConnectFrom[]]),
  /**
   * Set when no button started this: a login goes on, to connect the workspace too (cloud-zernio.ts). Only the Zernio account that just
   * logged in may connect it, and the person then lands at `to`, where the login leads.
   */
  login: z.object({ zernioUserId: z.string().min(1), to: z.string().regex(OWN_PAGE) }).optional(),
  /** What the person pressed. Sealed here, so no address can make Madison store less than it has. */
  wish: z.enum(ZERNIO_CONNECT_WISHES).default('connect'),
  until: z.number(),
});
type Pending = z.infer<typeof pendingSchema>;

/** A key of its own for this cookie, from the app's secret: a signature here never signs anything else. */
const macOf = (secret: string, payload: string): Buffer =>
  createHmac('sha256', createHmac('sha256', secret).update('madison-zernio-connect-cookie').digest()).update(payload).digest();

const cookieOf = (baseUrl: string, value: string, maxAge: number) =>
  // Lax: Zernio's page sends the browser back here from another site.
  `${ZERNIO_CONNECT_COOKIE}=${value}; Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${new URL(baseUrl).protocol === 'https:' ? '; Secure' : ''}`;

export const zernioConnectRedirect = (baseUrl: string) => new URL(ZERNIO_CONNECT_CALLBACK, new URL(baseUrl).origin).toString();

/**
 * The address of Zernio's page for this owner, and the cookie that the way back needs. `readsOnly`: Madison asks only for reading, and
 * Zernio's page then offers no more.
 */
export function startZernioConnect(
  { client, baseUrl, secret }: { client: ZernioOAuthClient; baseUrl: string; secret: string },
  {
    readsOnly = false,
    ...who
  }: Pick<Pending, 'workspaceId' | 'userId' | 'from' | 'login'> & { wish?: Pending['wish']; readsOnly?: boolean },
  now = Date.now(),
): { url: string; cookie: string } {
  const pending: Pending = {
    wish: 'connect',
    ...who,
    state: randomBytes(24).toString('base64url'),
    verifier: randomBytes(48).toString('base64url'),
    until: now + MAX_AGE_S * 1000,
  };
  const url = new URL('/oauth/authorize', client.zernioUrl);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: zernioConnectRedirect(baseUrl),
    scope: readsOnly ? ZERNIO_READ_SCOPES : ZERNIO_LOGIN_SCOPES,
    state: pending.state,
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  const payload = Buffer.from(JSON.stringify(pending)).toString('base64url');
  return { url: url.toString(), cookie: cookieOf(baseUrl, `${payload}.${macOf(secret, payload).toString('base64url')}`, MAX_AGE_S) };
}

export const endZernioConnect = (baseUrl: string): string => cookieOf(baseUrl, '', 0);

/** The start of this way back, when the cookie is ours, not over, and of this person, workspace and state; else null. */
export function openZernioConnect(
  secret: string,
  cookie: string | undefined,
  { workspaceId, userId, state }: { workspaceId: string; userId: string; state: string | null },
  now = Date.now(),
): Pick<Pending, 'verifier' | 'from' | 'login' | 'wish'> | null {
  const [payload, mac, ...rest] = (cookie ?? '').split('.');
  if (!payload || !mac || rest.length > 0) return null;
  const expected = macOf(secret, payload);
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const parsed = pendingSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
  if (!parsed.success) return null;
  const { data } = parsed;
  if (data.workspaceId !== workspaceId || data.userId !== userId || data.state !== state || data.until <= now) return null;
  return { verifier: data.verifier, from: data.from, login: data.login, wish: data.wish };
}
