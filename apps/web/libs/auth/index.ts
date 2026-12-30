import { errorForLog } from '@madison/errors';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { and, eq, gt, ne } from 'drizzle-orm';
import { cache } from 'react';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb, liveDatabase, madisonAuthSessions } from '@madison/core/db';
import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { takesZernioLogin } from '@madison/core/madison/zernio-login/install-switch';
import { zernioApiKey } from '@madison/core/zernio-api';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { endAppKeys } from '@madison/core/madison/app-keys/app-keys';
import { withMadisonRequest } from '@madison/core/madison/workspaces';

import { joinAddress, loginAddress, setupAddress } from '@/libs/addresses';
import { waitsForSetup } from '@/libs/setup/setup-gate';
import { takeAccountChanges } from '@/libs/setup/take-account-changes';

import { isMemberOf, unfinishedDeleteOf, type UnfinishedDelete } from '@madison/core/madison/cloud/sign-up';

import { cloudMembershipDb, cloudRefusal, createCloudAuth } from './cloud-auth';
import { readAuthConfig } from './config';
import { createLocalAuth, signInKeyOfSettings } from './local-auth';
import { localRefusal } from './local-request';
import { createMadisonAuth, type MadisonAuth } from './madison-auth';
import { readOwnerEmail } from './owner-email';
import { PAGE_ADDRESS } from './page-address';
import { EMAIL_NOT_VERIFIED, NO_WORKSPACE, NOT_OWNER, NOT_STAFF, SIGNED_OUT, signInErrorMessage } from './sign-in-errors';
import { type EmailRule, ownerOnly, staffVerdict, zernioSignInRule } from './staff';

export { refreshOwnerName } from './local-auth';

/** The email of the person of the owner's Zernio key, for the account area of a self-hosted Madison; null when Zernio gives none. */
export const ownerEmail = (): Promise<string | null> => readOwnerEmail(signInKeyOfSettings() ?? zernioApiKey(process.env));

/**
 * Whether the first page of a self-hosted Madison offers "Log in with Zernio". Not with a key in the settings (.env): that key is
 * the one that Madison uses and that signs in, as before the login.
 */
export const offersZernioLogin = (): boolean => takesZernioLogin(process.env);

type Instance = { auth: MadisonAuth; local: boolean; cloud: boolean; allowed: EmailRule };

let instance: Instance | undefined;

/**
 * Built on first use, so a build without the auth env still compiles. It is kept for the
 * process, so its database is `liveDatabase`: on Workers each request has a pool of its own (request-database.ts).
 */
function getInstance(): Instance {
  if (instance) return instance;
  const config = readAuthConfig();
  // The local and the cloud sign-ins differ; the handler and the session calls, all that is used outside libs/auth, are the same.
  instance =
    config.mode === 'local'
      ? { auth: createLocalAuth(config, liveDatabase(getDb)) as unknown as MadisonAuth, local: true, cloud: false, allowed: ownerOnly }
      : config.mode === 'cloud'
        ? // The cloud gate is membership of a workspace (`cloudMember`), not an allow list.
          { auth: createCloudAuth(config, liveDatabase(getDb)) as unknown as MadisonAuth, local: false, cloud: true, allowed: () => false }
        : { auth: createMadisonAuth(config, liveDatabase(getDb)), local: false, cloud: false, allowed: zernioSignInRule() };
  return instance;
}

export function getAuth(): MadisonAuth {
  return getInstance().auth;
}

/** A person signed in to the app. `workspaceId` only on a hosted Madison with many workspaces (`MADISON_MODE=cloud`). */
export type StaffSession = { userId: string; email: string; name: string; image: string | null; workspaceId?: string };

/**
 * The workspace a person's reads and writes belong to. On a hosted Madison with many workspaces (`MADISON_MODE=cloud`): the
 * one of their session, which the gate checked (`cloudMember`). Else the install's one (`@madison/core/madison/active-workspace`).
 */
export function staffWorkspaceId(staff: StaffSession): string {
  return staff.workspaceId ?? activeWorkspaceId();
}

type SessionOf = NonNullable<Awaited<ReturnType<MadisonAuth['api']['getSession']>>>;

/** The memberships cannot be read: nobody is let in, and nobody is told something false about their workspace. The reason goes to the log. */
function membershipsAway(what: string, error: unknown): never {
  console.error(`[auth] ${what} failed:`, errorForLog(error));
  throw new ApiError({
    code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
    status: 503,
    message: 'Madison does not answer right now. Try again in a minute.',
  });
}

/**
 * The cloud gate: an address that may use Madison (`cloudRefusal`), and a member of the workspace that the session names.
 * Read at every request, so a person removed from the workspace, or a workspace that is being deleted, is out at once.
 * Null when the session does not count; an ApiError (503) when the memberships cannot be read.
 */
async function cloudMember({ session, user }: SessionOf): Promise<{ workspaceId: string } | null> {
  if (cloudRefusal(user)) return null;
  const workspaceId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
  if (!workspaceId) return null;
  const member = await cloudMembershipDb()
    .then((db) => isMemberOf(db, user.id, workspaceId))
    .catch((error: unknown) => {
      if (!isWorkspaceDeleted(error)) return membershipsAway('the membership check', error);
      // Its delete began in this second: from then on nobody is a member of it.
      console.info('[auth] the workspace is being deleted: nobody is let in');
      return false;
    });
  return member ? { workspaceId } : null;
}

/** The page for the owner of a workspace whose delete stopped halfway: it says so, and runs the delete again. Not a page of the app. */
const UNFINISHED_DELETE_PAGE = '/delete-workspace';

/**
 * The workspace of the session, when this person owns it and its delete stopped halfway. The gate (`cloudMember`) is closed for
 * it: this opens the page that finishes the delete and the delete's own route, and nothing else. Null for everyone else;
 * an ApiError (503) when the memberships cannot be read.
 */
async function unfinishedDeleteIn({ session, user }: SessionOf): Promise<UnfinishedDelete | null> {
  if (cloudRefusal(user)) return null;
  const workspaceId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
  if (!workspaceId) return null;
  return cloudMembershipDb()
    .then((db) => unfinishedDeleteOf(db, user.id, workspaceId))
    .catch((error: unknown) => membershipsAway('the check of an unfinished delete', error));
}

/** The unfinished delete of the person of this request (`unfinishedDeleteIn`), for its page. Null on every other install. */
export async function unfinishedDeleteOfRequest(): Promise<UnfinishedDelete | null> {
  const { auth, cloud } = getInstance();
  if (!cloud) return null;
  const session = await auth.api.getSession({ headers: await headers() });
  return session ? unfinishedDeleteIn(session) : null;
}

/**
 * The gate of the delete's route in place of `requireStaffApi`: a member of an open workspace (the delete itself checks that
 * they own it), or the owner of one whose delete stopped halfway, who runs it again. Only on a hosted Madison.
 */
export async function requireDeleteCaller(): Promise<{ workspaceId: string; userId: string }> {
  const { auth, cloud } = getInstance();
  const session = cloud ? await auth.api.getSession({ headers: await headers() }) : null;
  const unfinished = session ? await unfinishedDeleteIn(session) : null;
  return session && unfinished ? { workspaceId: unfinished.workspaceId, userId: session.user.id } : requireStaffApi();
}

/**
 * The workspace of this request on a hosted Madison (`MADISON_MODE=cloud`): the signed-in member's, from their session,
 * checked by the cloud gate (`cloudMember`: an address that may use Madison, a member of that workspace, a workspace that is not
 * being deleted). Null with no session, for a person who is not, or no longer, a member, and when the membership database
 * cannot be read. Null on every other install too: it has its one workspace. For the one shared step that opens the
 * workspace of each request (`withMadisonWorkspace`). `cache`: one read per request of a page.
 */
export const workspaceOfRequest = cache(async (): Promise<string | null> => {
  const { auth, cloud } = getInstance();
  if (!cloud) return null;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  return (await cloudMember(session).catch(() => null))?.workspaceId ?? null;
});

/** A person signed in to a hosted Madison, whether or not they have a workspace yet: for the offer of an invite (/join). */
export type SignedInPerson = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  /** The workspace that the session names, or null: not yet chosen. Not checked here. */
  sessionWorkspace: string | null;
  /** They signed in less than a day ago. An invite asks for that: a session lives for weeks, an address can change hands. */
  recent: boolean;
};

const RECENT_MS = 24 * 60 * 60 * 1000;

/** The signed-in person of this request on a hosted Madison, or null. It opens no workspace and says nothing of one. */
export const personOfRequest = cache(async (): Promise<SignedInPerson | null> => {
  const { auth, cloud } = getInstance();
  if (!cloud) return null;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || cloudRefusal(session.user)) return null;
  const { id, email, name, emailVerified } = session.user;
  const { activeOrganizationId, createdAt } = session.session as { activeOrganizationId?: string | null; createdAt: Date | string };
  const recent = Date.now() - new Date(createdAt).getTime() < RECENT_MS;
  return { id, email, name, emailVerified: emailVerified === true, sessionWorkspace: activeOrganizationId ?? null, recent };
});

/** Every session of a person names this workspace from now on. For after a join or a new workspace, which the server just made. */
export async function moveSessionsTo(userId: string, workspaceId: string): Promise<void> {
  await getDb().update(madisonAuthSessions).set({ activeOrganizationId: workspaceId }).where(eq(madisonAuthSessions.userId, userId));
}

/** A staff member calling an API route, with the workspace their reads and writes belong to. */
export type StaffCaller = StaffSession & { workspaceId: string };

/**
 * For every route handler and server action: the staff caller, or an `ApiError` (401 signed out, 403 not staff, 503 when nobody can tell) that
 * `withApiErrors` answers as JSON. A route must not redirect: the browser's `fetch` would follow it to the login page.
 */
export async function requireStaffApi(): Promise<StaffCaller> {
  const { auth, local, cloud, allowed } = getInstance();
  // The set-up's account changes are of the one workspace of an install; a hosted workspace has its own.
  if (!cloud) await takeAccountChanges();
  const requestHeaders = await headers();
  const refusal = local ? await localRefusal(requestHeaders) : null;
  if (refusal) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: signInErrorMessage(refusal)! });
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session)
    throw new ApiError({
      code: ErrorCodes.MISSING_CREDENTIALS,
      status: 401,
      message: local || cloud ? 'Log in first' : 'Log in with Zernio first',
    });
  if (cloud) {
    const member = await cloudMember(session);
    if (!member) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: signInErrorMessage(NO_WORKSPACE)! });
    const { id, email, name, image } = session.user;
    return { userId: id, email, name, image: image ?? null, workspaceId: member.workspaceId };
  }
  const verdict = staffVerdict(session.user, allowed);
  if (verdict !== 'staff') {
    const message = local
      ? signInErrorMessage(NOT_OWNER)!
      : verdict === 'email_not_verified'
        ? 'Verify your email in Zernio first'
        : 'This account is not on this Madison’s list. Log in with another account, or ask its admin.';
    throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message });
  }
  const { id, email, name, image } = session.user;
  const staff = { userId: id, email, name, image: image ?? null };
  return { ...staff, workspaceId: staffWorkspaceId(staff) };
}

/**
 * A look whether the session of these headers is still open, for what outlives its own request (a stream) or ends the session (the log
 * out). Null without a session. The look reads the row by its id, so it needs no request, and it throws when the database does not answer.
 */
export async function openSessionLook(requestHeaders: Headers): Promise<(() => Promise<boolean>) | null> {
  const found = await getAuth().api.getSession({ headers: requestHeaders });
  if (!found) return null;
  const { id } = found.session;
  return async () => {
    const rows = await getDb()
      .select({ id: madisonAuthSessions.id })
      .from(madisonAuthSessions)
      .where(and(eq(madisonAuthSessions.id, id), gt(madisonAuthSessions.expiresAt, new Date())));
    return rows.length > 0;
  };
}

/**
 * Signs every other browser out: deletes every session but the one of this request. Called after the key that signs people in
 * is replaced, so a session that was made with the old key does not outlive it. Without a session it ends them all. On a self-hosted
 * Madison the keys of the apps end too: a page that the old key opened could have made one.
 */
export async function endOtherSessions(): Promise<void> {
  const { auth, cloud } = getInstance();
  const session = await auth.api.getSession({ headers: await headers() });
  const db = getDb();
  // A hosted Madison's sessions are of many people: only the caller's own other browsers end.
  if (cloud) {
    if (session)
      await db
        .delete(madisonAuthSessions)
        .where(and(eq(madisonAuthSessions.userId, session.user.id), ne(madisonAuthSessions.id, session.session.id)));
    return;
  }
  await (session ? db.delete(madisonAuthSessions).where(ne(madisonAuthSessions.id, session.session.id)) : db.delete(madisonAuthSessions));
  await endAppKeys(db);
}

/**
 * For every app page: a staff member's session, or a redirect to the login page.
 * `cache` makes the layout and the page share one session read per request.
 */
export const requireStaff = cache(async (): Promise<StaffSession> => {
  const { auth, local, cloud, allowed } = getInstance();
  if (!cloud) await takeAccountChanges();
  const requestHeaders = await headers();
  const refusal = local ? await localRefusal(requestHeaders) : null;
  if (refusal) redirect(`/?error=${refusal}`);
  const session = await auth.api.getSession({ headers: requestHeaders });
  const next = requestHeaders.get(PAGE_ADDRESS);
  if (!session) redirect(loginAddress({ error: SIGNED_OUT, next }));
  const { id, email, name, image } = session.user;
  if (cloud) {
    // Signed in with no workspace yet: an invite waits for the person's answer.
    if (!cloudRefusal(session.user) && !(session.session as { activeOrganizationId?: string | null }).activeOrganizationId)
      redirect(joinAddress({ next }));
    const member = await cloudMember(session);
    if (!member) redirect((await unfinishedDeleteIn(session)) ? UNFINISHED_DELETE_PAGE : `/?error=${NO_WORKSPACE}`);
    return { userId: id, email, name, image: image ?? null, workspaceId: member.workspaceId };
  }
  // Checked again here, not only at sign-in: a session outlives a change to the allow list.
  const verdict = staffVerdict(session.user, allowed);
  if (local && verdict !== 'staff') redirect(`/?error=${NOT_OWNER}`);
  if (verdict === 'email_not_verified') redirect(`/?error=${EMAIL_NOT_VERIFIED}`);
  if (verdict !== 'staff') redirect(`/?error=${NOT_STAFF}`);
  return { userId: id, email, name, image: image ?? null };
});

/**
 * For every page and layout of the app: the staff gate (`requireStaff`, which redirects anyone else), then `run` in the
 * workspace of the signed-in member in a hosted Madison (`withMadisonRequest`), so the page's own reads reach that
 * workspace's rows only. Read the data in `run` itself: a server component that React renders later is outside it.
 * A self-hosted install only runs the gate, as before.
 *
 * Until the set-up of the workspace is finished every page leads to the set-up, and that page back to the one asked for. Only what the
 * set-up itself shows says `duringSetup` (request-workspace.test.ts names each).
 */
export async function withStaffWorkspace<T>(
  run: (staff: StaffSession) => Promise<T>,
  { duringSetup = false }: { duringSetup?: boolean | ((staff: StaffSession) => Promise<boolean>) } = {},
): Promise<T> {
  const staff = await requireStaff();
  const open = async (): Promise<T> => {
    if (duringSetup !== true && (await waitsForSetup()) && !(duringSetup && (await duringSetup(staff))))
      redirect(setupAddress((await headers()).get(PAGE_ADDRESS)));
    return run(staff);
  };
  if (!getInstance().cloud) return open();
  return withMadisonRequest(staffWorkspaceId(staff), open, process.env, staff.userId).catch((error: unknown) => {
    // Its delete began while the page was read. That page says so to the owner, and sends anyone else to the sign-in.
    if (isWorkspaceDeleted(error)) redirect(UNFINISHED_DELETE_PAGE);
    throw error;
  });
}
