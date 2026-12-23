import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import { and, eq, inArray, lt, notInArray, or, type SQL } from 'drizzle-orm';

import { type Database, madisonAuthAccounts, madisonAuthSessions, madisonAuthUsers, madisonAuthVerifications } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { errorForLog } from '@madison/errors';

import type { ZernioAuthConfig } from './config';
import { EMAIL_NOT_VERIFIED, NOT_STAFF } from './sign-in-errors';
import { type EmailRule, type StaffCandidate, staffVerdict, zernioSignInRule } from './staff';

const ZERNIO_PROVIDER_ID = 'zernio';
// `email` puts `email` and `email_verified` in Zernio's userinfo answer. `accounts:read` is the scope Madison's client
// was first registered with (Zernio's register-madison-client.ts); the client must be registered for both.
const ZERNIO_SCOPES = ['accounts:read', 'email'];
// Under /api/auth. The redirect address Madison's client is registered with, which Zernio matches exactly, and the one
// where better-auth 1.7 answers.
const REGISTERED_CALLBACK = `/oauth2/callback/${ZERNIO_PROVIDER_ID}`;
const BETTER_AUTH_CALLBACK = `/callback/${ZERNIO_PROVIDER_ID}`;
// Counted from the sign-in; use does not extend it. Every app page re-checks the allow list when it renders
// (`requireStaff`); the layout alone would not, because a client-side move between app pages does not re-render it.
const SESSION_SECONDS = 15 * 24 * 60 * 60;

/** Why a user may not use Madison, as a sign-in error code (`sign-in-errors.ts`), or null for staff. */
function refusalCode(user: StaffCandidate | null | undefined, allowed: EmailRule): string | null {
  const verdict = staffVerdict(user, allowed);
  if (verdict === 'staff') return null;
  return verdict === 'email_not_verified' ? EMAIL_NOT_VERIFIED : NOT_STAFF;
}

const REFUSAL_MESSAGES: Record<string, string> = {
  [EMAIL_NOT_VERIFIED]: 'Verify your email in Zernio first',
  [NOT_STAFF]: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
};

/**
 * Before better-auth creates a user, and before it creates a session. It redirects a refusal to `/?error=<code>`, and the
 * login page turns the code into a clear text (`sign-in-errors.ts`).
 */
function refuseNonStaff(user: StaffCandidate | null | undefined, allowed: EmailRule): void {
  const code = refusalCode(user, allowed);
  if (code) throw new APIError('FORBIDDEN', { code, message: REFUSAL_MESSAGES[code] });
}

/**
 * Zernio's OpenID Connect userinfo answer (`GET /api/oauth/userinfo`): `sub`, `name`, `picture`, and with the `email`
 * scope `email` and `email_verified`. Only a literal `true` counts as verified.
 */
export function mapZernioProfile(profile: Record<string, unknown>) {
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const name = typeof profile.name === 'string' ? profile.name.trim() : '';
  return {
    // Empty when the token lacks the `email` scope; better-auth then stops the sign-in with `email_not_found`.
    email: email || undefined,
    emailVerified: profile.email_verified === true,
    name: name || email || 'Zernio user',
    image: typeof profile.picture === 'string' ? profile.picture : undefined,
  };
}

/**
 * Takes the verified mark off the stored user when Zernio no longer gives it, before better-auth reads that row. Needed
 * because better-auth, even with `overrideUserInfo`, keeps a stored `true` for the same email when the fresh profile says
 * `false`. The staff check reads this row, so the person also loses the sessions they already have.
 *
 * Only the user linked to this Zernio account (`sub`) loses the mark, so a different account that claims a staff email
 * cannot sign that person out. The email counts only for a user with no linked account at all: better-auth creates the
 * user and the account in two writes, and the second can fail.
 *
 * The other direction is better-auth's: it sets `true` itself for an account it has linked to the user. Setting it here,
 * by email, would let a different Zernio account with that email link to the user.
 */
async function clearEmailVerified(db: Database, { accountId, email }: { accountId: string; email: string }): Promise<void> {
  const usersWith = (accounts: SQL | undefined) =>
    db.select({ userId: madisonAuthAccounts.userId }).from(madisonAuthAccounts).where(accounts);
  const fromZernio = eq(madisonAuthAccounts.providerId, ZERNIO_PROVIDER_ID);
  await db
    .update(madisonAuthUsers)
    .set({ emailVerified: false })
    .where(
      or(
        inArray(madisonAuthUsers.id, usersWith(and(fromZernio, eq(madisonAuthAccounts.accountId, accountId)))),
        and(eq(madisonAuthUsers.email, email), notInArray(madisonAuthUsers.id, usersWith(fromZernio))),
      ),
    );
}

/**
 * Keeps the registered redirect address: names it to Zernio, and passes a request to it on to better-auth's own callback.
 * After `genericOAuth`, which makes the provider. The path has no origin, because a preview and a local server have no
 * BETTER_AUTH_URL and take it from the request.
 */
function registeredCallback() {
  return {
    id: 'madison-registered-callback',
    init: async (ctx) => {
      const socialProviders = ctx.socialProviders.map((provider) =>
        provider.id === ZERNIO_PROVIDER_ID ? { ...provider, callbackPath: REGISTERED_CALLBACK } : provider,
      );
      return { context: { socialProviders } };
    },
    onRequest: async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== `/api/auth${REGISTERED_CALLBACK}`) return;
      url.pathname = `/api/auth${BETTER_AUTH_CALLBACK}`;
      return { request: new Request(url, request) };
    },
  } satisfies BetterAuthPlugin;
}

/** Zernio's id of the person: the `sub` claim. Empty when it is missing, and better-auth then stops the sign-in. */
const zernioSubject = (profile: Record<string, unknown>) => (typeof profile.sub === 'string' ? profile.sub : '');

/**
 * What both sign-ins share: the tables, the sessions and the allow list.
 *
 * Sessions are rows in Madison's database. There is no cookie cache, so every request reads the session and the user
 * again: a deleted session row or a changed user counts at the next request.
 */
export function sharedAuthOptions({ secret, db, allowed }: { secret: string; db: Database; allowed: EmailRule }) {
  return {
    appName: 'Madison',
    secret,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: madisonAuthUsers,
        session: madisonAuthSessions,
        account: madisonAuthAccounts,
        verification: madisonAuthVerifications,
      },
    }),
    session: {
      expiresIn: SESSION_SECONDS,
      disableSessionRefresh: true,
      // better-auth then clears a `session_data` cookie that a browser still holds from when sessions lived in the cookie.
      cookieCache: { enabled: false },
    },
    // Madison's agent can read this database, and a token opens the person's Zernio account.
    account: { encryptOAuthTokens: true },
    // `throw`: an error that is no refusal goes to the route (app/api/auth), which logs it masked. Else better-auth's router prints it raw.
    onAPIError: { errorURL: '/', throw: true },
    // better-auth logs an error as it is: the values of a failed query are an email or a session's token.
    logger: {
      log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, ...details: unknown[]) =>
        logger[level](`[better-auth] ${[message, ...details].map((one) => errorForLog(one)).join(' ')}`),
    },
    databaseHooks: {
      // No user record for anyone who is not staff.
      user: {
        create: {
          before: async (user) => {
            refuseNonStaff(user, allowed);
            return { data: user };
          },
        },
      },
      // The staff gate. Runs on every sign-in, whether or not better-auth has seen this user before.
      session: {
        create: {
          before: async (session, context) => {
            const user = await context?.context.internalAdapter.findUserById(session.userId);
            refuseNonStaff(user, allowed);
            // better-auth deletes an expired session only when its cookie comes back, and the cookie expires with it.
            await db.delete(madisonAuthSessions).where(lt(madisonAuthSessions.expiresAt, new Date()));
            return { data: session };
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}

/** Log in with Zernio: OAuth code flow with PKCE against Zernio's OAuth server, as a confidential client. */
export function createMadisonAuth(config: ZernioAuthConfig, db: Database) {
  return betterAuth({
    ...sharedAuthOptions({ secret: config.secret, db, allowed: zernioSignInRule() }),
    baseURL: config.baseUrl,
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: ZERNIO_PROVIDER_ID,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            authorizationUrl: new URL('/oauth/authorize', config.zernioUrl).toString(),
            tokenUrl: new URL('/api/oauth/token', config.zernioUrl).toString(),
            userInfoUrl: new URL('/api/oauth/userinfo', config.zernioUrl).toString(),
            scopes: ZERNIO_SCOPES,
            pkce: true,
            authentication: 'basic',
            // Every sign-in reads the profile again, so a renamed or re-pictured Zernio user shows up as they are now.
            overrideUserInfo: true,
            // The account id better-auth stores. For a provider without OpenID discovery its default is `id`, which Zernio
            // does not send.
            accountSubject: ({ profile }) => zernioSubject(profile),
            mapProfileToUser: async (profile) => {
              const user = mapZernioProfile(profile);
              if (user.email && !user.emailVerified) await clearEmailVerified(db, { accountId: zernioSubject(profile), email: user.email });
              return user;
            },
          },
        ],
      }),
      registeredCallback(),
      // Last, as better-auth asks: lets server actions set the session cookie.
      nextCookies(),
    ],
  });
}

export type MadisonAuth = ReturnType<typeof createMadisonAuth>;
