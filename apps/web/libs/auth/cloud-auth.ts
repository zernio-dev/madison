import { errorForLog } from '@madison/errors';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { addOAuthServerContext, APIError, createAuthMiddleware, getOAuthState } from 'better-auth/api';
import { nextCookies } from 'better-auth/next-js';
import { captcha } from 'better-auth/plugins';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import { and, eq, lt, ne } from 'drizzle-orm';
import { z } from 'zod';

import { type Database, getDb, madisonAuthAccounts, madisonAuthSessions, madisonAuthUsers } from '@madison/core/db';
import { mayAddAccount, recordAddedSignIn, type SignInProvider } from '@madison/core/madison/cloud/adopted-users';
import { countGoogleOnly, heldKeyOf, holdJoin, isHeld, joinHeld, zernioAccountOf } from '@madison/core/madison/cloud/zernio-join';
import { isDisposableEmail } from '@madison/core/madison/cloud/disposable';
import { signUpSubjectOf } from '@madison/core/madison/cloud/sign-up-subject';
import { readKillSwitch } from '@madison/core/limits/kill-switch';
import { getStaffDb, PgServiceStopLog, PgSpendLedger } from '@madison/core/limits/pg';
import type { Caps } from '@madison/core/limits/policy';
import { stoppedByDeploy } from '@madison/core/limits/service-stop';
import {
  type Admission,
  admitCloudPerson,
  type AdmitOptions,
  type CloudPerson,
  unfinishedDeleteOf,
} from '@madison/core/madison/cloud/sign-up';
import { joinWithInvite } from '@madison/core/madison/members/join';
import {
  INVITE_ID_PATTERN,
  INVITE_TOKEN_PATTERN,
  inviteIdOf,
  MembersError,
  type MembersProblem,
} from '@madison/core/madison/members/members';
import { ZERNIO_IDENTITY_SCOPES, ZERNIO_LOGIN_SCOPES } from '@madison/core/madison/zernio-login/client';

import { type CloudZernio, cloudZernio, joinTokenOf, ZERNIO_PROVIDER_ID } from './cloud-zernio';
import type { CloudAuthConfig } from './config';
import { isKnownBrowser } from './known-browser';
import { sharedAuthOptions } from './madison-auth';
import {
  ACCOUNT_NOT_LINKED,
  DISPOSABLE_EMAIL,
  GOOGLE_EMAIL_NOT_VERIFIED,
  GOOGLE_MOVED,
  GOOGLE_NOT_KNOWN,
  INVITE_NOT_VALID,
  INVITE_OTHER_EMAIL,
  JOIN_ENDED,
  JOIN_OTHER_GOOGLE,
  noNewWorkspaceCode,
  OTHER_ZERNIO_ACCOUNT,
  signInErrorMessage,
  SIGN_IN_FAILED,
  WAITLISTED,
} from './sign-in-errors';
import type { EmailRule } from './staff';

/** Who the person is, and nothing more: no Drive, no Gmail, no offline access. */
const GOOGLE_SCOPES = ['openid', 'email', 'profile'];
/** The one endpoint that starts a sign-in. Turnstile guards it, so no sign-in or sign-up starts without a human check. */
const SIGN_IN_START = '/sign-in/social';
/**
 * How long a started sign-in waits for the person to come back, in the browser and in the database: a person who makes an account at the
 * provider first confirms an email there. better-auth's own times are 5 and 10 minutes, and only the first is a setting.
 */
const START_SECONDS = 30 * 60;
/** Another end for the row of a started sign-in (`auth-state:`), whose value has the end too. Undefined for every other row. */
function longerStart({ identifier, value }: { identifier: string; value: string }) {
  if (!identifier.startsWith('auth-state:')) return undefined;
  const expiresAt = new Date(Date.now() + START_SECONDS * 1000);
  return { value: JSON.stringify({ ...JSON.parse(value), expiresAt: expiresAt.getTime() }), expiresAt };
}
/** The action that the sign-in page names to Turnstile (`components/shell/CloudSignIn.tsx`). */
const TURNSTILE_ACTION = 'sign-in';
/**
 * What a sign-in start may say besides the provider and where to land. Not `scopes` or `additionalParams` (a wider Google grant,
 * offline access), not `idToken` (a sign-in with a token alone, past the OAuth flow), not `requestSignUp` or `disableRedirect`.
 */
const SIGN_IN_FIELDS = new Set(['provider', 'callbackURL', 'newUserCallbackURL', 'errorCallbackURL', 'loginHint', 'additionalData']);

const startSchema = z.strictObject({ invite: z.string().regex(INVITE_TOKEN_PATTERN).optional(), join: z.literal(true).optional() });

/**
 * What a sign-in start brings in `additionalData`: the token of an invite (`invite`, from `/?invite=<token>`), and `join`, when the
 * person pressed the button that joins the Zernio login of this browser. Nothing else may ride there: it throws for any other shape.
 */
function dataOfStart(additionalData: unknown): z.infer<typeof startSchema> {
  const parsed = startSchema.safeParse(additionalData === undefined ? {} : additionalData);
  if (!parsed.success) throw new APIError('BAD_REQUEST', { code: SIGN_IN_FAILED, message: signInErrorMessage(SIGN_IN_FAILED)! });
  return parsed.data;
}

/**
 * The invite of this sign-in, which the start put in the server's part of the OAuth state: its id (the hash of the token),
 * as the invite table keeps it. Null for none.
 */
async function inviteOfCallback(): Promise<string | null> {
  const inviteId = (await getOAuthState())?.serverContext?.inviteId;
  return typeof inviteId === 'string' && INVITE_ID_PATTERN.test(inviteId) ? inviteId : null;
}

/** The held join that this sign-in with Google is for (`joinHeld`), which the start put in the same place. Null for none. */
async function joinOfCallback(): Promise<string | null> {
  const key = (await getOAuthState())?.serverContext?.joinKey;
  return typeof key === 'string' ? key : null;
}

/**
 * Whether the start of this sign-in asked Zernio only who the person is, because the browser is known: an owner whose workspace was
 * never connected then goes on to the full login. Not with an invite.
 */
const askedLittle = async (): Promise<boolean> => (await getOAuthState())?.serverContext?.askedLittle === true;

/** The sign-in error code of an invite that does not let a person in. */
const INVITE_CODES: Record<MembersProblem, string> = {
  'not-found': INVITE_NOT_VALID,
  used: INVITE_NOT_VALID,
  expired: INVITE_NOT_VALID,
  'other-email': INVITE_OTHER_EMAIL,
  unverified: INVITE_OTHER_EMAIL,
  // Not a refusal at the sign-in: the person opens their own workspace, and /join says what they can do.
  'other-workspace': SIGN_IN_FAILED,
  'own-used': SIGN_IN_FAILED,
  'not-owner': SIGN_IN_FAILED,
  'bad-email': SIGN_IN_FAILED,
  'already-member': SIGN_IN_FAILED,
  'too-many': SIGN_IN_FAILED,
  'last-owner': SIGN_IN_FAILED,
};

type Join = (inviteId: string, person: { id: string; email: string; emailVerified: boolean }) => Promise<{ workspaceId: string }>;

/** What a person must be to use a hosted Madison, before any workspace is looked at: one with an address, not a disposable one. */
export type CloudCandidate = { email?: string | null; emailVerified?: boolean | null };

/**
 * Why a person may not use a hosted Madison at all, as a sign-in error code (`sign-in-errors.ts`), or null. `google`: at a sign-in with
 * Google, which must have the address as verified. Zernio's own check of that is in cloud-zernio.ts.
 */
export function cloudRefusal(user: CloudCandidate | null | undefined, { google = false }: { google?: boolean } = {}): string | null {
  const email = user?.email?.trim().toLowerCase();
  if (!email) return SIGN_IN_FAILED;
  if (google && user?.emailVerified !== true) return GOOGLE_EMAIL_NOT_VERIFIED;
  if (isDisposableEmail(email)) return DISPOSABLE_EMAIL;
  return null;
}

/** better-auth sends a refusal from a hook to `/?error=<code>`; the login page says it, or opens the waitlist page. */
const refuse = (code: string) => new APIError('FORBIDDEN', { code, message: signInErrorMessage(code)! });

/**
 * Whether the person of this Zernio account may take the address that Zernio gives now: not when it is another user's already. That
 * sign-in then changes nothing and opens nothing.
 */
async function mayTakeAddress(db: Database, zernioUserId: string, email: string): Promise<boolean> {
  const [account] = await db
    .select({ userId: madisonAuthAccounts.userId })
    .from(madisonAuthAccounts)
    .where(and(eq(madisonAuthAccounts.providerId, ZERNIO_PROVIDER_ID), eq(madisonAuthAccounts.accountId, zernioUserId)))
    .limit(1);
  // No such account: nobody's address changes.
  if (!account) return true;
  const [other] = await db
    .select({ id: madisonAuthUsers.id })
    .from(madisonAuthUsers)
    .where(and(eq(madisonAuthUsers.email, email), ne(madisonAuthUsers.id, account.userId)))
    .limit(1);
  return other === undefined;
}

type Admit = (db: Database, person: CloudPerson, options: AdmitOptions) => Promise<Admission>;

/**
 * Whether new workspaces are paused for the whole service: staff stopped it (limits/service-stop.ts), or the global kill switch is on
 * (limits/kill-switch.ts: the infra spend of all workspaces today against its ceiling). It reads through the staff login
 * (`MADISON_STAFF_DATABASE_URL`), as /admin does: the app's own login sees one workspace at a time.
 * It throws when that login is missing or wrong, and the sign-up then makes no workspace.
 */
async function newWorkspacesPaused(caps: Caps): Promise<boolean> {
  if (stoppedByDeploy(process.env.MADISON_SERVICE_STOPPED)) return true;
  const staff = await getStaffDb();
  if ((await new PgServiceStopLog(staff).latest())?.action === 'limits.service_stopped') return true;
  return (await readKillSwitch(new PgSpendLedger(staff), caps)).on;
}

/**
 * The database of the memberships and of the new workspaces that a cloud sign-in reads and writes before a workspace is
 * known (`workspacesOfUser`, `admitCloudPerson`, and the gate's `isMemberOf`): the app's own login, which row-level security
 * holds. It reads the memberships through `madison_memberships_of`, and writes a new owner row with the new workspace set.
 */
export async function cloudMembershipDb(): Promise<Database> {
  // async: a pool that cannot be made rejects, and the gate's catch lets nobody in.
  return getDb();
}

/**
 * A workspace of their own for a person who is signed in and saw the invites that wait for them (/join): the same limits, waitlist
 * and one free workspace per person as at a sign-in.
 */
export async function admitWithoutInvite(user: { id: string; email: string; name: string }, caps: Caps): Promise<Admission> {
  const googleSubject = await signUpSubjectOf(getDb(), user.id);
  if (!googleSubject) return { kind: 'used', why: 'still-there' };
  const person = { userId: user.id, googleSubject, email: user.email.trim().toLowerCase(), name: user.name };
  return admitCloudPerson(await cloudMembershipDb(), person, {
    caps,
    killSwitchOn: () => newWorkspacesPaused(caps),
    declinedInvites: true,
  });
}

/** Fakes for tests: how a person is let in, the state of the kill switch, and the membership database. */
export type CloudAuthParts = {
  admit?: Admit;
  killSwitchOn?: () => Promise<boolean>;
  membershipDb?: () => Promise<Database>;
  join?: Join;
  /** What gives a Zernio login to an owner's workspace. */
  connectLogin?: Parameters<typeof cloudZernio>[0]['connect'];
  /** Whether a workspace was never connected to Zernio. */
  isNeverConnected?: Parameters<typeof cloudZernio>[0]['isNeverConnected'];
  /** What keeps a second way to sign in in the audit log. */
  addedSignIn?: typeof recordAddedSignIn;
};

/**
 * Refuses a sign-in start that asks for more than the sign-in page does: a wider Google grant, or a sign-in with an id token
 * alone. The id token that Google answers is kept in the account table, so a token sign-in would let anyone who reads that
 * table sign in as its person for an hour.
 */
const LINK_PATHS = ['/link-social', '/unlink-account', '/oauth2/link'];
/** The name and the picture come from the sign-in alone: no page of Madison changes them. */
const PROFILE_PATH = '/update-user';
/** As much of a name as Madison keeps. A sign-in without a name gives none. */
const shortName = ({ name }: { name?: string }) => (name ? { name: name.slice(0, 80) } : {});

const badStart = () => new APIError('BAD_REQUEST', { code: SIGN_IN_FAILED, message: signInErrorMessage(SIGN_IN_FAILED)! });

const onlyThePagesSignIn = ({
  db,
  providers,
  zernio,
  secure,
}: {
  db: Database;
  providers: readonly SignInProvider[];
  zernio: CloudZernio | null;
  secure: boolean;
}) =>
  createAuthMiddleware(async (ctx) => {
    // No link or unlink by a signed-in person: an account is linked only by the sign-in itself (`mayAddAccount`).
    if (LINK_PATHS.some((path) => ctx.path.startsWith(path)))
      throw new APIError('FORBIDDEN', { code: ACCOUNT_NOT_LINKED, message: signInErrorMessage(ACCOUNT_NOT_LINKED)! });
    if (ctx.path.startsWith(PROFILE_PATH)) throw new APIError('FORBIDDEN', { message: 'Your name and picture come from your sign-in' });
    if (ctx.path !== SIGN_IN_START) return;
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    if (Object.keys(body).some((field) => !SIGN_IN_FIELDS.has(field))) throw badStart();
    const { invite, join } = dataOfStart(body.additionalData);
    if (join) {
      if (!zernio || body.provider !== 'google') throw badStart();
      const key = heldKeyOf(joinTokenOf(ctx.headers?.get('cookie'), secure) ?? '');
      if (!key || !(await isHeld(db, key)))
        throw new APIError('BAD_REQUEST', { code: JOIN_ENDED, message: signInErrorMessage(JOIN_ENDED)! });
      await addOAuthServerContext({ joinKey: key });
    } else if (!providers.some((one) => one === body.provider)) {
      // Where people sign in with Zernio alone, Google is there for the users who have no Zernio login yet, while there is one.
      if (!zernio || body.provider !== 'google' || (await countGoogleOnly(db)) === 0) throw badStart();
    }
    // The invite goes in the server's part of the OAuth state, which the callback reads (`inviteOfCallback`), checked here.
    delete body.additionalData;
    if (invite) {
      // Out of the body (above), or better-auth copies it into the state as data of its own. The stored state still holds the token
      // once, in the error address (CloudSignIn.tsx), so that a refusal (another account) can be tried again; the token lets in
      // only an account of the invited address.
      await addOAuthServerContext({ inviteId: inviteIdOf(invite) });
    }
    // The server says what Zernio is asked for, never the page (`SIGN_IN_FIELDS` has no `scopes`). An invite and a browser that is known
    // ask only who the person is.
    if (zernio && body.provider === ZERNIO_PROVIDER_ID) {
      const known = isKnownBrowser(ctx.headers?.get('cookie'));
      body.scopes = (invite || known ? ZERNIO_IDENTITY_SCOPES : ZERNIO_LOGIN_SCOPES).split(' ');
      if (known && !invite) await addOAuthServerContext({ askedLittle: true });
    }
  });

/**
 * The sign-in of a hosted Madison (`MADISON_MODE=cloud`): with Google (better-auth's provider), with Zernio (cloud-zernio.ts) or
 * with both, as `MADISON_SIGN_IN` says, and the drizzle adapter, on the same tables and sessions as the other sign-ins
 * (`sharedAuthOptions`). A provider that is off is not there at all: no start, and no callback for a start from before. One
 * exception: where people sign in with Zernio alone, a user with a Google login and no Zernio login still comes in with Google, and
 * Google makes no user and no account there. Sessions go on. Before the provider is asked, Turnstile must accept the token of the page (better-auth's captcha plugin). After it answers:
 * - No user record unless `email_verified` of the provider's answer is `true`, or for an address at a disposable domain.
 * - At every sign-in, before the session is made: a member opens their workspace; a person of none, for whom an invite waits,
 *   gets a session that names no workspace, which opens /join and nothing else; anyone else gets their one free workspace
 *   while the limits allow a sign-up (`MADISON_CAP_SIGNUPS_PER_DAY`, the kill switch), or the waitlist (`admitCloudPerson`). The session names the workspace
 *   (`activeOrganizationId`); a person on the waitlist, or whose free workspace went today, gets no session.
 * The provider's account id finds the person first. A Zernio login that finds a user by the address joins them after one sign-in with
 * Google in the same browser (zernio-join.ts). A Google account that finds a user by the address gets there only as `mayAddAccount`
 * allows: any other existing user gets no second account.
 */
export function createCloudAuth(
  config: CloudAuthConfig,
  db: Database,
  {
    admit = admitCloudPerson,
    killSwitchOn = () => newWorkspacesPaused(config.caps),
    membershipDb = cloudMembershipDb,
    // The person of a sign-in came with the link: the start had its token (`dataOfStart`).
    join = (inviteId, person) => joinWithInvite(inviteId, person, { link: true }),
    connectLogin,
    isNeverConnected,
    addedSignIn = recordAddedSignIn,
  }: CloudAuthParts = {},
) {
  const secure = new URL(config.baseUrl).protocol === 'https:';
  const zernio =
    config.signIn !== 'google' && config.zernio
      ? cloudZernio({
          client: config.zernio,
          membershipDb,
          connect: connectLogin,
          isNeverConnected,
          hold: (held) => holdJoin(db, held),
          baseUrl: config.baseUrl,
          secret: config.secret,
        })
      : null;
  const providers: SignInProvider[] = !zernio ? ['google'] : config.signIn === 'both' ? ['google', 'zernio'] : ['zernio'];
  /** Google is there only for the users who have no Zernio login yet. */
  const googleForOldUsers = zernio !== null && !providers.includes('google');
  const withGoogle = () => !zernio?.callback();
  /** After a sign-in with Google: the held Zernio login of this browser joins its user, and a user who has one uses that. */
  const afterGoogle = async (userId: string): Promise<void> => {
    if (!zernio) return;
    const key = await joinOfCallback();
    if (key) {
      const joined = await joinHeld(db, { key, userId });
      if (joined.kind === 'other-user') throw refuse(JOIN_OTHER_GOOGLE);
      if (joined.kind === 'ended') throw refuse(JOIN_ENDED);
      if (joined.kind === 'taken') throw refuse(OTHER_ZERNIO_ACCOUNT);
      await keepInAudit(joined.account);
      console.info('[cloud-auth] a Zernio login joined its user:', { stillGoogleOnly: await countGoogleOnly(db).catch(() => null) });
    } else if (googleForOldUsers && (await zernioAccountOf(db, userId)) !== null) throw refuse(GOOGLE_MOVED);
  };
  /** An error here does not undo the sign-in. */
  const keepInAudit = async (account: { id: string; userId: string; providerId: string }): Promise<void> => {
    try {
      await addedSignIn(await membershipDb(), account);
    } catch (error) {
      console.error('[cloud-auth] a second way to log in is not in the audit log:', errorForLog(error));
    }
  };
  // The allow list of the other sign-ins is not used here: `databaseHooks` below replaces the shared staff gate.
  const nobody: EmailRule = () => false;
  const shared = sharedAuthOptions({ secret: config.secret, db, allowed: nobody });
  const google = {
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    disableDefaultScope: true,
    scope: GOOGLE_SCOPES,
    // No earlier grant of this client rides along, and no sign-in with an id token alone (`onlyThePagesSignIn`).
    includeGrantedScopes: false,
    disableIdTokenSignIn: true,
    // A person with more than one Google account picks which one makes the workspace.
    prompt: 'select_account' as const,
    // A new name or picture in Google shows up at the next sign-in.
    overrideUserInfoOnSignIn: true,
  };
  const auth = betterAuth({
    ...shared,
    baseURL: config.baseUrl,
    // `mayAddAccount` below decides who may link. better-auth links only the same address, and only for a user with
    // the mark `email_verified`.
    account: {
      ...shared.account,
      accountLinking: { enabled: true, trustedProviders: [], allowDifferentEmails: false, requireLocalEmailVerified: true },
    },
    // The column of better-auth's organization plugin (schema/madison-tenancy.ts): the workspace this browser works in. Only
    // the sign-in and the offer of an invite (libs/join.ts) set it; no request names it.
    session: { ...shared.session, additionalFields: { activeOrganizationId: { type: 'string', required: false, input: false } } },
    advanced: { cookies: { state: { attributes: { maxAge: START_SECONDS } } } },
    hooks: { before: onlyThePagesSignIn({ db, providers, zernio, secure }) },
    socialProviders: { google },
    databaseHooks: {
      verification: {
        create: {
          before: async (row) => {
            const longer = longerStart(row);
            return longer && { data: { ...row, ...longer } };
          },
        },
      },
      account: {
        create: {
          // Every new account row, of a sign-up and of a link (better-auth's linkAccount runs this hook too).
          before: async (account) => {
            const provider = providers.find((one) => one === account.providerId);
            if (!provider || !(await mayAddAccount(db, account.userId, provider, { bothKnown: Boolean(config.zernio) })))
              throw refuse(provider === 'zernio' ? OTHER_ZERNIO_ACCOUNT : ACCOUNT_NOT_LINKED);
            return { data: account };
          },
          after: (account) => keepInAudit(account),
        },
      },
      user: {
        create: {
          before: async (user) => {
            const google = withGoogle();
            // A sign-in for a user who is there already makes none.
            if (google && (await joinOfCallback())) throw refuse(JOIN_OTHER_GOOGLE);
            if (google && googleForOldUsers) throw refuse(GOOGLE_NOT_KNOWN);
            const code = cloudRefusal(user, { google });
            if (code) throw refuse(code);
            return { data: { ...user, ...shortName(user), email: user.email.trim().toLowerCase() } };
          },
        },
        update: {
          // A new address at Zernio comes along at the next sign-in with Zernio. A sign-in with Google is as it always was.
          before: async (change) => {
            const identity = zernio?.callback()?.identity;
            const email = change.email?.trim().toLowerCase();
            const cut = { data: shortName(change) };
            if (!identity || !email) return cut;
            const code = cloudRefusal({ email });
            if (code) throw refuse(code);
            if (!(await mayTakeAddress(db, identity.userId, email))) throw refuse(OTHER_ZERNIO_ACCOUNT);
            return cut;
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            const user = await context?.context.internalAdapter.findUserById(session.userId);
            const google = withGoogle();
            const code = cloudRefusal(user, { google });
            if (code || !user) throw refuse(code ?? SIGN_IN_FAILED);
            if (google) await afterGoogle(user.id);
            const googleSubject = await signUpSubjectOf(db, user.id);
            if (!googleSubject) throw refuse(SIGN_IN_FAILED);
            const person = { userId: user.id, googleSubject, email: user.email.trim().toLowerCase(), name: user.name };
            // An invite link joins its workspace first, with no sign-up cap: a person invited to a workspace needs no free one.
            // Not before the person finished the delete of their own: in another workspace, nothing would lead them back to it.
            const inviteId = await inviteOfCallback();
            if (inviteId && !(await unfinishedDeleteOf(db, user.id))) {
              const joined = await join(inviteId, { id: user.id, email: person.email, emailVerified: user.emailVerified === true }).catch(
                (error: unknown) => {
                  // A person with a workspace of their own signs in to it: the page after the sign-in (/join) says what they can do.
                  if (error instanceof MembersError && error.problem === 'other-workspace') return null;
                  if (error instanceof MembersError) throw refuse(INVITE_CODES[error.problem]);
                  console.error('[cloud-auth] the invite failed:', errorForLog(error));
                  throw refuse(SIGN_IN_FAILED);
                },
              );
              if (joined) {
                zernio?.signedIn({ userId: user.id, workspaceId: joined.workspaceId, isNew: false, askedLittle: false });
                await db.delete(madisonAuthSessions).where(lt(madisonAuthSessions.expiresAt, new Date()));
                return { data: { ...session, activeOrganizationId: joined.workspaceId } };
              }
            }
            const admitted = async () => admit(await membershipDb(), person, { caps: config.caps, killSwitchOn });
            const admission = await admitted().catch((error: unknown) => {
              // A membership database or a kill switch that cannot be read lets nobody in. The reason goes to the log, not the page.
              console.error('[cloud-auth] the sign-up check failed:', errorForLog(error));
              throw refuse(SIGN_IN_FAILED);
            });
            if (admission.kind === 'waitlist') throw refuse(WAITLISTED);
            if (admission.kind === 'used') throw refuse(noNewWorkspaceCode(admission.why));
            // `deleting`: the session names the workspace whose delete stopped halfway, and every page opens the one that finishes it.
            const workspaceId = admission.kind === 'invited' ? null : admission.workspaceId;
            // Such a workspace takes no Zernio login any more: the one of this sign-in ends.
            const connects = admission.kind === 'deleting' ? null : workspaceId;
            zernio?.signedIn({
              userId: user.id,
              workspaceId: connects,
              isNew: admission.kind === 'created',
              askedLittle: await askedLittle(),
            });
            // better-auth deletes an expired session only when its cookie comes back, and the cookie expires with it.
            await db.delete(madisonAuthSessions).where(lt(madisonAuthSessions.expiresAt, new Date()));
            return { data: { ...session, activeOrganizationId: workspaceId } };
          },
        },
      },
    },
    plugins: [
      ...(zernio ? [genericOAuth({ config: [zernio.provider] })] : []),
      captcha({
        provider: 'cloudflare-turnstile',
        secretKey: config.turnstileSecretKey,
        endpoints: [SIGN_IN_START],
        // A token of this page's widget only: not one of another site's widget, nor of another action.
        expectedAction: TURNSTILE_ACTION,
        allowedHostnames: [new URL(config.baseUrl).hostname],
      }),
      // Last, as better-auth asks: lets server actions set the session cookie.
      nextCookies(),
    ],
  } satisfies BetterAuthOptions);
  return zernio ? { ...auth, handler: zernio.handler(auth.handler) } : auth;
}
