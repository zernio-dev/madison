import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import type { GenericEndpointContext } from 'better-auth';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { z } from 'zod';

import type { Database } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { loadZernioKey, zernioKeyOfOtherWorkspace } from '@madison/core/madison';
import { logRefusal } from '@madison/core/madison/setup/zernio-ask';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import {
  exchangeZernioCode,
  ZERNIO_IDENTITY_SCOPES,
  ZERNIO_LOGIN_SCOPES,
  type ZernioTokens,
} from '@madison/core/madison/zernio-login/client';
import { readZernioIdentity, type ZernioIdentity } from '@madison/core/madison/zernio-login/identity';
import { knownInstallClientId, LOGIN_CALLBACK_PATH, RegistrationError } from '@madison/core/madison/zernio-login/install-client';
import { type InstallLook, lookAtInstall } from '@madison/core/madison/zernio-login/install-owner';
import { type InstallRow, openRow, sealRow } from '@madison/core/madison/zernio-login/install-rows';
import {
  claimSeenInstall,
  endToken,
  newCredential,
  readInstallState,
  switchToLogin,
  takesZernioLogin,
  wouldLoseWrites,
} from '@madison/core/madison/zernio-login/install-switch';
import { installClientOf, zernioSite } from '@madison/core/madison/zernio-login/install-token';
import { mayRead } from '@madison/core/madison/zernio-login/login';
import { type ConnectVerdict, mayConnect, maySignIn } from '@madison/core/madison/zernio-login/may-connect';

import { loginAddress, returnAddress } from '@/libs/addresses';

import { isOwnAddress } from './local-request';
import {
  codeOfRefusal,
  KEY_NOT_CHECKED,
  LOCAL_SIGN_IN_FAILED,
  LOGIN_KEPT,
  LOGIN_NO_ADS,
  LOGIN_NOT_STORED,
  LOGIN_TIMED_OUT,
  NOT_OWNER_ACCOUNT,
  OTHER_COMPANY_FOLDER,
  OTHER_LOCAL_ADDRESS,
  OTHER_ZERNIO_WORKSPACE,
  OWNER_NOT_KNOWN,
  SIGNED_OUT,
  signInErrorMessage,
  STORED_KEY_REFUSED,
  ZERNIO_CANCELLED,
  ZERNIO_KEY_IN_SETTINGS,
  ZERNIO_NOT_FINISHED,
} from './sign-in-errors';

/**
 * "Log in with Zernio" of a self-hosted Madison (`MADISON_AUTH=local`): two routes of the local sign-in (`local-auth.ts`), which
 * refuses every request from another machine before they run.
 *
 * `POST /zernio/start` answers the address of Zernio's page, and seals what the way back needs in a cookie of this browser.
 * `GET /zernio/callback` is where Zernio sends the browser. It swaps the code (PKCE, no client secret), asks Zernio who that is, and lets
 * only the owner in (`may-connect.ts`). A login that is not kept ends at Zernio at once.
 *
 * A login connects the install when nothing else does, or when the owner asked for the switch in Settings. In any other case it only
 * signs the person in: it asks Zernio for no access to ads, and what the install uses stays.
 */
const COOKIE = 'madison.zernio-login';
const COOKIE_PATH = LOGIN_CALLBACK_PATH;
/** Zernio's code lives 10 minutes; a person who signs up at Zernio first needs some of them. */
const START_SECONDS = 15 * 60;

const PAGES = ['sign-in', 'settings', 'setup'] as const;
/** The page with the button, where the person comes back to. The last two are of somebody who is signed in. */
export type LoginPage = (typeof PAGES)[number];

const START = {
  name: 'zernio-login-start',
  schema: z.object({
    state: z.string().min(20),
    verifier: z.string().min(43),
    clientId: z.string().min(1),
    redirectUri: z.string().min(1),
    from: z.enum(PAGES),
    /** The page of the app that the person asked for before the login. A login that began in an older Madison has none. */
    next: z.string().nullish(),
    connects: z.boolean(),
    /** The run of scripts/new-owner that the install waited for a new owner of, when the person pressed the button. */
    takeover: z.string(),
    until: z.number(),
  }),
} satisfies InstallRow<unknown>;
type Start = z.infer<typeof START.schema>;

const secretText = () => randomBytes(32).toString('base64url');
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
function sameText(a: string, b: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

const refuse = (status: ConstructorParameters<typeof APIError>[0], code: string) =>
  new APIError(status, { code, message: signInErrorMessage(code)! });

const CODE_OF: Record<Exclude<ConnectVerdict, 'allowed'>, string> = {
  not_owner: NOT_OWNER_ACCOUNT,
  other_workspace: OTHER_ZERNIO_WORKSPACE,
  key_not_checked: KEY_NOT_CHECKED,
  key_refused: STORED_KEY_REFUSED,
  owner_not_known: OWNER_NOT_KNOWN,
  start_again: LOGIN_TIMED_OUT,
};

/** What the button sends: its page, and where a login goes on. */
const STARTED_FROM = z.object({ from: z.enum(PAGES), next: z.string().nullish() });
/** The page of each place with the button, but for the login page. */
const PLACES = { settings: '/settings', setup: '/setup' } as const;
type Way = { from: LoginPage; next?: string | null };
/** Where the person lands: the page that they started from, with the code of what went wrong. */
const failed = ({ from, next }: Way, code: string) =>
  from === 'sign-in' ? loginAddress({ error: code, next }) : `${PLACES[from]}?zernio=${code}`;
const done = ({ from, next }: Way) => (from === 'sign-in' ? (returnAddress(next) ?? '/') : `${PLACES[from]}?zernio=connected`);
/** The login page, when nothing is known of the way that the person came. */
const LOGIN_PAGE: Way = { from: 'sign-in' };

export interface ZernioLoginDeps {
  db: Database;
  /** The queue of the local sign-in: a first login and a first key at the same moment do not both make an owner. */
  alone: <T>(work: () => Promise<T>) => Promise<T>;
  /** Whether somebody used this install before: a user, or a stored key of any kind. */
  usedBefore: () => Promise<boolean>;
  /** The one owner, made when there is none, with the name and the picture that Zernio gives. */
  ownerOf: (ctx: GenericEndpointContext, person: ZernioIdentity) => Promise<{ id: string }>;
  /** A session for the owner, in the cookie of this browser. `seen`: the install after the check of the person. */
  openSession: (ctx: GenericEndpointContext, userId: string, seen: InstallLook) => Promise<void>;
  /** Ends every session but this one, or every session: what signed those in is not in use any more. */
  endOtherSessions: (sessionId: string | null) => Promise<void>;
}

export function zernioLoginEndpoints({ db, alone, usedBefore, ownerOf, openSession, endOtherSessions }: ZernioLoginDeps) {
  const settings = process.env;

  /**
   * The answer of the callback after Zernio gave the tokens: null when the person is in, else why not. `session`: of a person who is
   * signed in, with the install before it was read.
   */
  async function finish(
    ctx: GenericEndpointContext,
    start: Start,
    tokens: ZernioTokens,
    session: { id: string; seen: InstallLook } | null,
  ): Promise<string | null> {
    const sessionId = session?.id ?? null;
    const given = { clientId: start.clientId, tokens };
    const identity = await readZernioIdentity(zernioSite(settings), tokens.accessToken);
    if (!identity) {
      await endToken(db, { ...given, zernioUserId: null }, settings);
      return KEY_NOT_CHECKED;
    }
    // From then on `switchToLogin` keeps the login or ends it.
    let handedOver = false;
    const refused = await alone(async (): Promise<string | null> => {
      const seen = await lookAtInstall(db);
      // They began before the command, and can be the old owner: the next press of the button counts.
      if (seen.takeover && seen.takeover !== start.takeover) return LOGIN_TIMED_OUT;
      // A new owner, or another key, came since the session was read: it can be over.
      if (session && session.seen.mark !== seen.mark) return LOGIN_TIMED_OUT;
      const state = await readInstallState(db, settings, { signedIn: sessionId !== null, used: await usedBefore() });
      const person = { zernioUserId: identity.userId, zernioWorkspaceId: identity.workspace?.id ?? null };
      const credential = start.connects
        ? await newCredential(state, { ...person, token: tokens.accessToken }, settings).catch(() => null)
        : null;
      if (start.connects && !credential) return KEY_NOT_CHECKED;
      const verdict = credential ? mayConnect(state, credential) : maySignIn(state, person);
      if (verdict === 'owner_not_known' && (await zernioKeyOfOtherWorkspace(() => db))) return OTHER_COMPANY_FOLDER;
      if (verdict !== 'allowed') return CODE_OF[verdict];
      if (start.connects && !mayRead(tokens)) return LOGIN_NO_ADS;
      if (start.connects && (await wouldLoseWrites(db, tokens, settings))) return LOGIN_KEPT;
      // The database lets one person through when two get here at the same moment, also in two processes. Who only signs in at an
      // install of a key is not written down as its owner: the key still says who that is, and can be replaced as before.
      const claimed = start.connects ? await claimSeenInstall(db, { zernioUserId: identity.userId, seen }, settings) : null;
      // Also when scripts/new-owner ran since the look above.
      if (start.connects && !claimed) return LOGIN_TIMED_OUT;
      const owner = await ownerOf(ctx, identity);
      if (claimed && credential) {
        handedOver = true;
        const checked = { known: state.known, everConnected: state.everConnected, credential };
        const outcome = await switchToLogin(db, { ...given, identity, connectedBy: owner.id, seen: claimed, checked }, settings);
        if (outcome === 'other-workspace') return OTHER_ZERNIO_WORKSPACE;
        if (outcome !== 'stored') return LOGIN_KEPT;
        // The old owner has no session after scripts/new-owner, also not one of a sign-in that was on its way then.
        if (sessionId || seen.takeover) await endOtherSessions(sessionId);
      }
      if (!sessionId) await openSession(ctx, owner.id, claimed ? await lookAtInstall(db) : seen);
      return null;
    }).finally(async () => {
      // Also when the work above failed: nobody could end this access from here later.
      if (!handedOver) await endToken(db, { ...given, zernioUserId: identity.userId }, settings);
    });
    return refused;
  }

  return {
    startZernioLogin: createAuthEndpoint('/zernio/start', { method: 'POST', body: STARTED_FROM }, async (ctx) => {
      const { from } = ctx.body;
      // First: who began before scripts/new-owner ran, also in the middle of this, does not take the install over.
      const { takeover } = await lookAtInstall(db);
      const host = ctx.headers?.get('host');
      // The address of the page that is open: `localRefusal` let only a name of this computer through.
      const origin = ctx.headers?.get('origin');
      if (!host || origin !== `http://${host}`) throw refuse('FORBIDDEN', LOCAL_SIGN_IN_FAILED);
      if (!isOwnAddress(host)) throw refuse('FORBIDDEN', OTHER_LOCAL_ADDRESS);
      if (!takesZernioLogin(settings)) throw refuse('CONFLICT', ZERNIO_KEY_IN_SETTINGS);
      if (from !== 'sign-in' && !(await getSessionFromCtx(ctx))) throw refuse('UNAUTHORIZED', SIGNED_OUT);
      const { source, canStore } = await loadZernioKey(() => db, settings);
      if (!canStore) throw refuse('SERVICE_UNAVAILABLE', LOGIN_NOT_STORED);
      const connects = from !== 'sign-in' || source === 'none' || source === 'unreadable' || source === 'reconnect';

      const workspaceId = activeWorkspaceId();
      const zernioUrl = zernioSite(settings);
      const clientId = await knownInstallClientId(db, { workspaceId, zernioUrl, scope: ZERNIO_LOGIN_SCOPES }, { settings }).catch(
        (error: unknown) => {
          // Not another error: one of the database names the values of its query.
          logger.error(
            `login: ${error instanceof RegistrationError ? error.message : 'the registration of this install at Zernio failed'}`,
          );
          throw refuse('SERVICE_UNAVAILABLE', KEY_NOT_CHECKED);
        },
      );
      const start: Start = {
        state: secretText(),
        verifier: secretText(),
        clientId,
        redirectUri: `${origin}${LOGIN_CALLBACK_PATH}`,
        from,
        next: returnAddress(ctx.body.next),
        connects,
        takeover,
        until: Date.now() + START_SECONDS * 1000,
      };
      ctx.setCookie(COOKIE, sealRow(start, { workspaceId, name: START.name }, settings), {
        httpOnly: true,
        sameSite: 'lax',
        path: COOKIE_PATH,
        maxAge: START_SECONDS,
      });
      const url = new URL('/oauth/authorize', zernioUrl);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: start.redirectUri,
        scope: connects ? ZERNIO_LOGIN_SCOPES : ZERNIO_IDENTITY_SCOPES,
        state: start.state,
        code_challenge: challengeOf(start.verifier),
        code_challenge_method: 'S256',
      }).toString();
      return ctx.json({ url: url.toString() });
    }),

    zernioLoginCallback: createAuthEndpoint(
      '/zernio/callback',
      {
        method: 'GET',
        query: z.object({
          code: z.string().max(2000).optional(),
          state: z.string().max(200).optional(),
          error: z.string().max(200).optional(),
        }),
      },
      async (ctx) => {
        const { code, state, error } = ctx.query;
        const sealed = ctx.getCookie(COOKIE);
        ctx.setCookie(COOKIE, '', { httpOnly: true, sameSite: 'lax', path: COOKIE_PATH, maxAge: 0 });
        const start = sealed ? openRow(sealed, START, activeWorkspaceId(), settings) : null;
        // Another browser, a second use of the same address, a page left open too long, or somebody else's link.
        if (!start || !state || !sameText(state, start.state) || Date.now() > start.until)
          throw ctx.redirect(failed(LOGIN_PAGE, LOGIN_TIMED_OUT));
        const { from } = start;
        // Madison started again with a key in its settings while the person was at Zernio.
        if (!takesZernioLogin(settings)) throw ctx.redirect(failed({ ...start, from: 'sign-in' }, ZERNIO_KEY_IN_SETTINGS));
        const seen = from === 'sign-in' ? null : await lookAtInstall(db);
        const session = from === 'sign-in' ? null : await getSessionFromCtx(ctx);
        if (from !== 'sign-in' && !session) throw ctx.redirect(failed({ from: 'sign-in', next: PLACES[from] }, SIGNED_OUT));
        if (!code) {
          if (error === ZERNIO_CANCELLED) throw ctx.redirect(failed(start, ZERNIO_CANCELLED));
          logRefusal({ route: 'login', code: error });
          throw ctx.redirect(failed(start, codeOfRefusal(error)));
        }

        const client = installClientOf(settings)(start.clientId);
        const answer = await exchangeZernioCode(client, { code, redirectUri: start.redirectUri, codeVerifier: start.verifier });
        if (!answer.ok) {
          // The next login registers this Madison at Zernio again (knownInstallClientId), so trying again helps.
          if (answer.why === 'client') logRefusal({ route: 'login', code: 'invalid_client' });
          const why = { unavailable: KEY_NOT_CHECKED, client: ZERNIO_NOT_FINISHED, refused: LOGIN_TIMED_OUT }[answer.why];
          throw ctx.redirect(failed(start, why));
        }
        const problem = await finish(ctx, start, answer.tokens, session && seen && { id: session.session.id, seen }).catch(() => {
          // Not the error: one of the database names the values of its query.
          logger.error('login: the Zernio login could not be finished');
          return LOCAL_SIGN_IN_FAILED;
        });
        throw ctx.redirect(problem ? failed(start, problem) : done(start));
      },
    ),
  };
}
