import { AsyncLocalStorage } from 'node:async_hooks';

import { errorForLog } from '@madison/errors';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';

import type { Database } from '@madison/core/db';
import { workspacesOfPerson } from '@madison/core/madison/cloud/sign-up';
import { ZERNIO_CONNECT_PATHS, type ZernioConnectResult } from '@madison/core/madison/setup/cloud-keys-contract';
import { logRefusal } from '@madison/core/madison/setup/zernio-ask';
import { exchangeZernioCode, type ZernioOAuthClient, type ZernioTokens } from '@madison/core/madison/zernio-login/client';
import { connectHostedLogin, endZernioTokens, neverConnected } from '@madison/core/madison/zernio-login/hosted-login';
import { HELD_SECONDS } from '@madison/core/madison/cloud/zernio-join';
import { readZernioIdentity, type ZernioIdentity } from '@madison/core/madison/zernio-login/identity';
import { tryFailedRulesAgain } from '@madison/core/madison/setup/connect-ads';
import { withMadisonRequest } from '@madison/core/madison/workspaces';
import { mayRead, mayWrite } from '@madison/core/madison/zernio-login/login';

import { landingAddress, setupAfterLogin } from '@/libs/addresses';
import { firstConnection } from '@/libs/ads-tracking/report';
import { landingOf, startZernioConnect } from '@/libs/setup/zernio-connect';

import { knownBrowserCookie } from './known-browser';
import {
  ACCOUNT_NOT_LINKED,
  ADDRESS_IN_USE,
  codeOfRefusal,
  LOGIN_REFUSED,
  SIGN_IN_FAILED,
  ZERNIO_CANCELLED,
  ZERNIO_EMAIL_NOT_SHARED,
  ZERNIO_EMAIL_NOT_VERIFIED,
  ZERNIO_NOT_FINISHED,
} from './sign-in-errors';

export const ZERNIO_PROVIDER_ID = 'zernio';
/** Where Zernio sends the person back to, under the app's address: better-auth's own callback. */
const ZERNIO_SIGN_IN_CALLBACK = `/api/auth/callback/${ZERNIO_PROVIDER_ID}`;
const SIGN_OUT = '/api/auth/sign-out';
/**
 * The cookie with the token of a held join (`holdJoin`): this browser came back from Zernio with the address of a user who is there
 * already. On https its name says `__Host-`: the browser then takes it from this very host only.
 */
const joinCookie = (secure: boolean) => `${secure ? '__Host-' : ''}madison_zernio_join`;

/** The token of the join that this browser holds, or null. `secure`: Madison is on https. */
export const joinTokenOf = (cookie: string | null | undefined, secure: boolean): string | null =>
  (cookie ?? '')
    .split(/;\s*/)
    .find((one) => one.startsWith(`${joinCookie(secure)}=`))
    ?.slice(joinCookie(secure).length + 1) || null;

/** A cookie that only the server reads. */
const cookie = (name: string, value: string, { path, seconds, secure }: { path: string; seconds: number; secure: boolean }) =>
  `${name}=${value}; Path=${path}; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

/** What one callback of Zernio learns on its way: nothing of it is stored, but the login of a workspace's owner at its end. */
interface Callback {
  tokens: ZernioTokens | null;
  identity: ZernioIdentity | null;
  /** Why the person is not let in, where better-auth has no code of its own for it. */
  refusal: string | null;
  /** `askedLittle`: the start asked only who the person is, because this browser is known (known-browser.ts). */
  signedIn: { userId: string; workspaceId: string | null; isNew: boolean; askedLittle: boolean } | null;
}

/**
 * What the login did for the workspace. `settled`: nothing is open, also for a member and for a workspace that was disconnected on
 * purpose. `go-on`: its owner never connected it, and was asked only who they are. `no-ads` and `not-saved`, for the set-up: it is not
 * connected, and why. `kept-may-write` and `kept-read-only`, for the page where they land: they gave another right than Madison keeps.
 */
type HandedOver = 'settled' | 'go-on' | Extract<ZernioConnectResult, 'no-ads' | 'not-saved'> | (typeof KEPT_RIGHT)[number];
const KEPT_RIGHT = ['kept-may-write', 'kept-read-only'] as const satisfies readonly ZernioConnectResult[];
const keptRight = (outcome: string) => KEPT_RIGHT.find((one) => one === outcome);

/**
 * "Log in with Zernio" of a hosted Madison, around better-auth: it makes the user, the account row and the session, and never
 * sees a token. This module swaps the code, asks Zernio who the person is, and holds the tokens for the one request of the callback:
 * - An owner's workspace gets the login (`connectHostedLogin`), sealed.
 * - An owner whose workspace was never connected, and who was asked only who they are, goes on to Zernio for the full login by the way of
 *   "Connect Zernio" (setup/zernio-connect.ts), once: that way never leads back here, and the browser is not known any more.
 * - In every other case the login ends at Zernio before the answer goes out: a refusal, an error, a member, a person of no workspace
 *   yet. So an abandoned sign-up leaves no live token behind.
 * A Zernio login that meets the address of a user joins nobody by itself: `hold` keeps it for this browser, and the page asks for one
 * sign-in with Google (zernio-join.ts).
 */
export function cloudZernio({
  client,
  membershipDb,
  hold,
  baseUrl,
  secret,
  settings = process.env,
  connect = connectHostedLogin,
  isNeverConnected = neverConnected,
}: {
  client: ZernioOAuthClient & { clientSecret: string };
  membershipDb: () => Promise<Database>;
  /** Keeps the join of this Zernio account for the browser, and gives its token (`holdJoin`). */
  hold: (held: { zernioUserId: string; email: string }) => Promise<string | null>;
  /** Madison's own address, and the app's secret, which signs the way of a login that goes on. */
  baseUrl: string;
  secret: string;
  settings?: Record<string, string | undefined>;
  /** What gives the login to an owner's workspace; a test brings its own. */
  connect?: typeof connectHostedLogin;
  isNeverConnected?: typeof neverConnected;
}) {
  const secure = new URL(baseUrl).protocol === 'https:';
  const callbacks = new AsyncLocalStorage<Callback>();

  const provider: GenericOAuthConfig = {
    providerId: ZERNIO_PROVIDER_ID,
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    authorizationUrl: new URL('/oauth/authorize', client.zernioUrl).toString(),
    pkce: true,
    // Every sign-in reads the profile again, so a new name, picture or address at Zernio shows up here.
    overrideUserInfo: true,
    getToken: async ({ code, redirectURI, codeVerifier }) => {
      const callback = callbacks.getStore();
      if (!callback || !codeVerifier) throw new Error('A Zernio code outside its callback');
      const answer = await exchangeZernioCode(client, { code, redirectUri: redirectURI, codeVerifier });
      if (!answer.ok) {
        // `client`: Zernio does not know this Madison. That is not the person's login, and not Zernio's fault.
        callback.refusal = answer.why === 'client' ? LOGIN_REFUSED : ZERNIO_NOT_FINISHED;
        throw new Error(`Zernio did not take the code: ${answer.why}`);
      }
      callback.tokens = answer.tokens;
      // better-auth stores what it gets here in the account row: nothing.
      return {};
    },
    getUserInfo: async () => {
      const callback = callbacks.getStore();
      if (!callback?.tokens) return null;
      const identity = await readZernioIdentity(client.zernioUrl, callback.tokens.accessToken);
      if (!identity) {
        callback.refusal = ZERNIO_NOT_FINISHED;
        return null;
      }
      callback.refusal = !identity.email ? ZERNIO_EMAIL_NOT_SHARED : !identity.emailVerified ? ZERNIO_EMAIL_NOT_VERIFIED : null;
      if (callback.refusal || !identity.email) return null;
      callback.identity = identity;
      return {
        id: identity.userId,
        sub: identity.userId,
        email: identity.email,
        // Only a sign-in with Google sets the mark of a user (schema/madison-auth.ts); better-auth keeps the one that is there.
        emailVerified: false,
        name: identity.name?.trim() || identity.email,
        image: identity.picture ?? undefined,
      };
    },
    accountSubject: ({ profile }) => (typeof profile.sub === 'string' ? profile.sub : ''),
  };

  const end = async ({ tokens }: Callback) => {
    if (tokens) await endZernioTokens(tokens, settings);
  };

  /** The login goes to the workspace of its owner, or ends. An error here does not undo the sign-in: Settings shows how it is. */
  async function handOver(callback: Callback, headers: Headers): Promise<HandedOver> {
    const { tokens, identity, signedIn } = callback;
    if (!tokens) return 'settled';
    if (!identity || !signedIn?.workspaceId) return end(callback).then(() => 'settled');
    const { userId, workspaceId, askedLittle } = signedIn;
    try {
      const mine = await workspacesOfPerson(await membershipDb(), userId);
      if (!mine.some((one) => one.workspaceId === workspaceId && one.role === 'owner')) return await end(callback).then(() => 'settled');
    } catch (error) {
      console.error('[cloud-zernio] the role was not read:', errorForLog(error));
      return end(callback).then(() => 'settled');
    }
    // In doubt nothing connects by itself.
    const isOpen = () =>
      isNeverConnected(workspaceId, settings).catch((error: unknown) => {
        console.error('[cloud-zernio] whether the workspace was ever connected was not read:', errorForLog(error));
        return false;
      });
    if (askedLittle && !mayRead(tokens) && (await isOpen())) return end(callback).then(() => 'go-on');
    const connectedFirst = await firstConnection(headers, workspaceId, { settings, isNeverConnected });
    try {
      const outcome = await connect({ workspaceId, userId, tokens, identity, intent: 'sign-in', settings });
      if (outcome === 'stored') connectedFirst();
      console.info('[cloud-zernio] a login of an owner:', { workspaceId, login: outcome });
      // As after "Allow changes" (the callback of setup/zernio-connect.ts): the alerts that waited for the right are made now.
      if (outcome === 'stored' && mayWrite(tokens))
        await withMadisonRequest(workspaceId, tryFailedRulesAgain, settings, userId).catch((error: unknown) =>
          console.error('[cloud-zernio] the rules are not tried again now:', errorForLog(error)),
        );
      return outcome === 'no-ads' && (await isOpen()) ? 'no-ads' : (keptRight(outcome) ?? 'settled');
    } catch (error) {
      console.error('[cloud-zernio] the login was not stored:', errorForLog(error));
      return 'not-saved';
    }
  }

  /** The answer of the callback again, with another address or one more cookie. */
  function changed(response: Response, change: (location: URL, headers: Headers) => void, base: string): Response {
    const headers = new Headers(response.headers);
    const location = new URL(headers.get('location')!, base);
    change(location, headers);
    headers.set('location', location.origin === new URL(base).origin ? landingAddress(location.href, base) : location.toString());
    return new Response(null, { status: response.status, headers });
  }

  return {
    provider,
    /** The sign-in of this request, for better-auth's hooks; undefined for one that is not Zernio's. */
    callback: () => callbacks.getStore(),
    /** Who signed in, and where: the session hook says it before the session is made, and the handler reads it after. */
    signedIn: (who: NonNullable<Callback['signedIn']>) => {
      const callback = callbacks.getStore();
      if (callback) callback.signedIn = who;
    },
    /** better-auth's handler, with the way of the tokens around the callback of Zernio. A logout makes the browser unknown again. */
    handler:
      (inner: (request: Request) => Promise<Response>) =>
      async (request: Request): Promise<Response> => {
        const { pathname } = new URL(request.url);
        if (pathname === SIGN_OUT) {
          const answer = await inner(request);
          if (!answer.ok) return answer;
          const headers = new Headers(answer.headers);
          headers.append('set-cookie', knownBrowserCookie(false, { secure }));
          return new Response(answer.body, { status: answer.status, headers });
        }
        if (pathname !== ZERNIO_SIGN_IN_CALLBACK) return inner(request);
        const callback: Callback = { tokens: null, identity: null, refusal: null, signedIn: null };
        let response: Response;
        try {
          response = await callbacks.run(callback, () => inner(request));
        } catch (error) {
          await end(callback);
          throw error;
        }
        const location = response.headers.get('location');
        const error = location === null ? SIGN_IN_FAILED : new URL(location, request.url).searchParams.get('error');
        if (error !== null || !callback.signedIn) {
          await end(callback);
          const { refusal, identity } = callback;
          if (location === null) return response;
          if (refusal) return changed(response, (to) => to.searchParams.set('error', refusal), request.url);
          // Zernio's own code of a failure, which is no "no" of the person. Most of them mean that Madison asked in a wrong way.
          if (error !== null && error !== ZERNIO_CANCELLED && error === new URL(request.url).searchParams.get('error')) {
            logRefusal({ route: 'login', code: error });
            return changed(response, (to) => to.searchParams.set('error', codeOfRefusal(error)), request.url);
          }
          // better-auth found a user by the address only.
          if (error !== ACCOUNT_NOT_LINKED || !identity?.email) return response;
          const token = await hold({ zernioUserId: identity.userId, email: identity.email });
          return changed(
            response,
            (to, headers) => {
              to.searchParams.set('error', ADDRESS_IN_USE);
              if (token) headers.append('set-cookie', cookie(joinCookie(secure), token, { path: '/', seconds: HELD_SECONDS, secure }));
            },
            request.url,
          );
        }
        const done = await handOver(callback, request.headers);
        const { isNew, workspaceId, userId } = callback.signedIn;
        return changed(
          response,
          (to, headers) => {
            // The set-up of a new workspace looks whether the team of this person has one already (setup/TeamIsHere.tsx).
            if (isNew) to.searchParams.set('welcome', 'new');
            const kept = keptRight(done);
            if (workspaceId) headers.append('set-cookie', knownBrowserCookie(done === 'settled' || kept !== undefined, { secure }));
            // A page of the app says it (ZernioConnectNotice); an invite goes on as it is.
            if (kept && to.pathname !== '/join') to.searchParams.set('zernio', kept);
            if (done === 'go-on' && workspaceId && callback.identity) {
              const login = { zernioUserId: callback.identity.userId, to: landingOf(`${to.pathname}${to.search}`) };
              const next = startZernioConnect({ client, baseUrl, secret }, { workspaceId, userId, from: 'setup', login });
              headers.append('set-cookie', next.cookie);
              to.href = next.url;
            } else if (done === 'no-ads' || (done === 'not-saved' && to.pathname === ZERNIO_CONNECT_PATHS.setup))
              // `no-ads` is of a workspace that was never connected, so also an owner of before goes to the set-up, which says it.
              to.href = new URL(setupAfterLogin(`${to.pathname}${to.search}`, done), to).href;
          },
          request.url,
        );
      },
  };
}
export type CloudZernio = ReturnType<typeof cloudZernio>;
