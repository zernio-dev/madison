import { createHash } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Database,
  madisonAdoptedUsers,
  madisonAudit,
  madisonAuthAccounts,
  madisonAuthSessions,
  madisonAuthUsers,
  madisonAuthVerifications,
  madisonInvites,
  madisonMembers,
  madisonSignups,
  madisonUsage,
  madisonWorkspaceLimits,
  madisonWorkspaces,
} from '@madison/core/db';
import { resumeWorkspace } from '@madison/core/limits/admin';
import { PgLimitsRepository } from '@madison/core/limits/pg';
import { readCaps } from '@madison/core/limits/policy';
import { recordAudit } from '@madison/core/madison/audit-log';
import { admitCloudPerson, isMemberOf, unfinishedDeleteOf } from '@madison/core/madison/cloud/sign-up';
import { deleteWorkspace } from '@madison/core/madison/workspace-exit/delete';
import type { MadisonDb } from '@madison/core/madison/types';
import { acceptInviteById, checkInvite, createInvite, inviteIdOf, type MembersDb } from '@madison/core/madison/members/members';

import { createCloudAuth } from '../cloud-auth';
import { isCloudStaff } from '../cloud-staff';
import type { CloudAuthConfig } from '../config';
import { cookieHeader, createTestDatabase, MADISON } from './sign-in-harness';

const config: CloudAuthConfig = {
  mode: 'cloud',
  signIn: 'google',
  zernio: null,
  secret: 'a-test-secret-that-is-long-enough-for-better-auth-0123456789',
  baseUrl: MADISON,
  googleClientId: 'google-client',
  googleClientSecret: 'google-secret',
  turnstileSecretKey: 'turnstile-secret',
  turnstileSiteKey: 'turnstile-site',
  caps: readCaps({}),
};

/** The test database stands in for the membership database (the app's login: `cloudMembershipDb`). */
const MEMBERSHIPS = { membershipDb: async () => db };
/** The kill switch off: no spend today. */
const SWITCH_OFF = { killSwitchOn: async () => false, ...MEMBERSHIPS };
const withCap = (signUpsPerDay: number) => ({ ...config, caps: { ...config.caps, signUpsPerDay } });

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOD_TOKEN = 'turnstile-ok';
/** A token that Cloudflare accepts, of a widget with another action. */
const OTHER_ACTION_TOKEN = 'turnstile-other-action';
/** A token that Cloudflare accepts, of a widget with the same action on another site. */
const OTHER_SITE_TOKEN = 'turnstile-other-site';

// Made-up people at made-up domains. `example.org` is not on the list of disposable domains; `mailinator.com` is.
type Claims = { sub: string; email: string; email_verified: boolean; name?: string; picture?: string };
const ANA: Claims = { sub: 'g-ana', email: 'Ana@Example.org', email_verified: true, name: 'Ana', picture: 'https://img.example/ana.png' };
const BEN: Claims = { sub: 'g-ben', email: 'ben@example.org', email_verified: true, name: 'Ben' };

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** better-auth's Google provider reads the profile from the id token that Google's token endpoint answers over TLS. */
const idToken = (claims: Claims) =>
  `${base64url({ alg: 'RS256', kid: 'k1' })}.${base64url({ iss: 'https://accounts.google.com', aud: config.googleClientId, ...claims })}.sig`;

/** Cloudflare's siteverify and Google's token endpoint, for one person. Stubs the global `fetch`. */
function fakeServices(claims: Claims) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(request.url);
    if (request.url === SITEVERIFY) {
      const { secret, response } = (await request.json()) as { secret: string; response: string };
      const ok = secret === config.turnstileSecretKey && [GOOD_TOKEN, OTHER_ACTION_TOKEN, OTHER_SITE_TOKEN].includes(response);
      return Response.json({
        success: ok,
        hostname: response === OTHER_SITE_TOKEN ? 'elsewhere.example' : 'localhost',
        action: response === OTHER_ACTION_TOKEN ? 'contact' : 'sign-in',
      });
    }
    if (request.url === GOOGLE_TOKEN) {
      return Response.json({
        access_token: 'g-access',
        id_token: idToken(claims),
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid email profile',
      });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchImpl);
  return calls;
}

type CloudAuth = ReturnType<typeof createCloudAuth>;

const PAGE_BODY = { provider: 'google', callbackURL: '/', newUserCallbackURL: '/setup', errorCallbackURL: '/' };

async function start(auth: CloudAuth, turnstile: string | null = GOOD_TOKEN, body: Record<string, unknown> = PAGE_BODY) {
  return auth.handler(
    new Request(`${MADISON}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: MADISON, ...(turnstile === null ? {} : { 'x-captcha-response': turnstile }) },
      body: JSON.stringify(body),
    }),
  );
}

/** The whole login: Turnstile, the button, Google's answer, the callback. */
async function signIn(auth: CloudAuth, claims: Claims, body: Record<string, unknown> = PAGE_BODY) {
  const calls = fakeServices(claims);
  const started = await start(auth, GOOD_TOKEN, body);
  if (started.status !== 200) throw new Error(`The login did not start: ${started.status}`);
  const authorizeUrl = new URL(((await started.json()) as { url: string }).url);
  const callbackUrl = new URL(authorizeUrl.searchParams.get('redirect_uri')!);
  callbackUrl.search = new URLSearchParams({ code: 'code-1', state: authorizeUrl.searchParams.get('state')! }).toString();
  const callback = await auth.handler(new Request(callbackUrl, { headers: { Cookie: cookieHeader(started) } }));
  const location = new URL(callback.headers.get('location')!, MADISON);
  return {
    authorizeUrl,
    callback,
    calls,
    path: location.pathname,
    error: location.searchParams.get('error'),
    invite: location.searchParams.get('invite'),
  };
}

let db: Database;
let auth: CloudAuth;

beforeAll(async () => {
  db = await createTestDatabase();
});

beforeEach(async () => {
  // People first: their sessions, accounts and memberships go with them, and a sign-up row keeps no person.
  await db.delete(madisonAuthUsers);
  await db.delete(madisonWorkspaces);
  await db.delete(madisonSignups);
  auth = createCloudAuth(config, db, SWITCH_OFF);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const workspaces = () => db.select().from(madisonWorkspaces);
const signups = () => db.select().from(madisonSignups);
const sessions = () => db.select().from(madisonAuthSessions);

/** One workspace's transaction on the test database, as withWorkspace opens it. */
const inWorkspace = <T>(workspaceId: string, run: (tx: MembersDb) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return run(tx as unknown as MembersDb);
  });
/** The login's look at an invite (members/join.ts) on the test database. */
const INVITES = {
  checkInvite: (inviteId: string, person: { id: string; email: string; emailVerified: boolean }) => checkInvite(db, { inviteId, person }),
};

it('keeps what the rule of the staff page reads: the address that Google gave at the last login', async () => {
  const staff = { MADISON_MODE: 'cloud', MADISON_STAFF_EMAILS: 'ana@example.org' };
  const accounts = () => db.select().from(madisonAuthAccounts);
  await signIn(auth, ANA);
  expect(isCloudStaff(await accounts(), staff)).toBe(true);
  // The same Google account with another address now.
  await signIn(auth, { ...ANA, email: 'ana.new@example.org' });
  expect(await accounts()).toHaveLength(1);
  expect(isCloudStaff(await accounts(), staff)).toBe(false);
});

describe('a login with an invite link (/?invite=<token>)', () => {
  const OWNER = 'u-owner';
  /** Workspace `team`, its owner, and an invite for `email`; the answer is the token of its link. */
  async function invited(email: string): Promise<string> {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: OWNER, name: 'Owner', email: 'owner@example.org', emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(madisonWorkspaces).values({ id: 'team', name: 'Team', slug: 'team', createdAt: now, updatedAt: now });
    await db
      .insert(madisonMembers)
      .values({ id: 'm-owner', organizationId: 'team', userId: OWNER, role: 'owner', createdAt: now, updatedAt: now });
    return (await inWorkspace('team', (tx) => createInvite(tx, { workspaceId: 'team', inviterId: OWNER, email, level: 'chat' }, now)))
      .token;
  }
  // As the button sends it (CloudSignIn.tsx): the page /join asks before the person joins.
  const withInvite = (invite: unknown) => ({
    ...PAGE_BODY,
    callbackURL: `/join?invite=${String(invite)}`,
    newUserCallbackURL: `/join?invite=${String(invite)}`,
    errorCallbackURL: `/?invite=${String(invite)}`,
    additionalData: { invite },
  });
  const membersOfTeam = async () =>
    (await db.select().from(madisonMembers).where(eq(madisonMembers.organizationId, 'team'))).map((row) => row.role).sort();

  beforeEach(() => {
    auth = createCloudAuth(config, db, { ...SWITCH_OFF, ...INVITES });
  });

  it('joins nobody by itself: the person lands on /join, in no workspace, past a cap of 0', async () => {
    auth = createCloudAuth(withCap(0), db, { ...SWITCH_OFF, ...INVITES });
    const token = await invited(BEN.email);
    const { path, error, invite } = await signIn(auth, BEN, withInvite(token));
    expect({ path, error, invite }).toEqual({ path: '/join', error: null, invite: token });
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([null]);
    expect(await membersOfTeam()).toEqual(['owner']);
    expect(await workspaces()).toHaveLength(1);
    expect(await signups()).toEqual([]);
    expect((await db.select().from(madisonInvites)).map((invite) => invite.status)).toEqual(['pending']);
    // They said yes on /join. The link is used then: a login with it is refused, and the member logs in as any member.
    const [ben] = await db.select().from(madisonAuthUsers).where(eq(madisonAuthUsers.email, BEN.email));
    const person = { id: ben!.id, email: BEN.email, emailVerified: true };
    await acceptInviteById(db, { inviteId: inviteIdOf(token), person, link: true }, inWorkspace);
    expect(await membersOfTeam()).toEqual(['member', 'owner']);
    expect((await signIn(auth, BEN, withInvite(token))).error).toBe('invite_not_valid');
    expect((await signIn(auth, BEN)).error).toBeNull();
    expect((await sessions()).map((session) => session.activeOrganizationId)).toContain('team');
  });

  it('asks a person whom only the link names: the inviter has no verified address, so no invite waits', async () => {
    const token = await invited(BEN.email);
    await db.update(madisonAuthUsers).set({ emailVerified: false }).where(eq(madisonAuthUsers.id, OWNER));
    expect((await signIn(auth, BEN, withInvite(token))).path).toBe('/join');
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([null]);
    expect(await workspaces()).toHaveLength(1);
  });

  it('refuses an invite for another address, and an unknown one, with no session', async () => {
    const token = await invited('someone.else@example.org');
    const other = await signIn(auth, BEN, withInvite(token));
    // The page keeps the invite for a second try with the right Google account.
    expect({ path: other.path, error: other.error, invite: other.invite }).toEqual({
      path: '/',
      error: 'invite_other_email',
      invite: token,
    });
    expect(await sessions()).toEqual([]);
    expect(await membersOfTeam()).toEqual(['owner']);
    expect((await signIn(auth, BEN, withInvite('x'.repeat(43)))).error).toBe('invite_not_valid');
    expect(await sessions()).toEqual([]);
  });

  it('signs a person with a workspace of their own in to it, and joins nothing: /join says what they can do', async () => {
    // Ben has his own free workspace already when he is invited.
    expect((await signIn(auth, BEN)).error).toBeNull();
    const own = (await signups())[0]!.freeWorkspaceId;
    const token = await invited(BEN.email);
    const { path, error } = await signIn(auth, BEN, { ...withInvite(token), callbackURL: `/join?invite=${token}` });
    expect({ path, error }).toEqual({ path: '/join', error: null });
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([own, own]);
    expect(await membersOfTeam()).toEqual(['owner']);
    // A link that ended says so to him, too.
    await db.update(madisonInvites).set({ expiresAt: new Date(Date.now() - 60_000) });
    expect((await signIn(auth, BEN, withInvite(token))).error).toBe('invite_not_valid');
  });

  it('makes no workspace for an invited person who logs in without the link: the session names none, and it is asked', async () => {
    await invited(BEN.email);
    const { path, error } = await signIn(auth, BEN);
    expect({ path, error }).toEqual({ path: '/setup', error: null });
    expect((await workspaces()).map((row) => row.id)).toEqual(['team']);
    expect(await signups()).toEqual([]);
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([null]);
    // Asked before the caps, also on a day with no room: the person needs no new workspace to join.
    auth = createCloudAuth(withCap(0), db, { ...SWITCH_OFF, ...INVITES });
    expect((await signIn(auth, BEN)).error).toBeNull();
    // They chose their own: the ordinary sign-up, with its limits.
    const [ben] = await db.select().from(madisonAuthUsers).where(eq(madisonAuthUsers.email, BEN.email));
    const person = { userId: ben!.id, googleSubject: BEN.sub, email: BEN.email, name: 'Ben' };
    const options = { killSwitchOn: async () => false, declinedInvites: true };
    expect(await admitCloudPerson(db, person, { ...options, caps: withCap(0).caps })).toMatchObject({ kind: 'waitlist' });
    expect(await admitCloudPerson(db, person, { ...options, caps: config.caps })).toMatchObject({ kind: 'created' });
  });

  it('asks nobody about an invite for another address, or one that was canceled', async () => {
    await invited('someone-else@example.org');
    expect((await signIn(auth, BEN)).error).toBeNull();
    expect(await workspaces()).toHaveLength(2);
    await inWorkspace('team', (tx) => createInvite(tx, { workspaceId: 'team', inviterId: OWNER, email: 'ana@example.org', level: 'chat' }));
    await db.update(madisonInvites).set({ status: 'canceled' });
    expect((await signIn(auth, ANA)).error).toBeNull();
    expect(await workspaces()).toHaveLength(3);
  });

  it('keeps the invite in the stored login state by its hash; the token only in the addresses of the pages after it', async () => {
    const token = await invited(BEN.email);
    fakeServices(BEN);
    await db.delete(madisonAuthVerifications);
    expect((await start(auth, GOOD_TOKEN, withInvite(token))).status).toBe(200);
    const rows = await db.select().from(madisonAuthVerifications);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    const state = JSON.parse(row!.value) as Record<string, unknown>;
    expect(state.serverContext).toEqual({ inviteId: createHash('sha256').update(token).digest('hex') });
    expect(state).not.toHaveProperty('invite');
    expect(state.errorURL).toBe(`/?invite=${token}`);
    expect([state.callbackURL, state.newUserURL]).toEqual([`/join?invite=${token}`, `/join?invite=${token}`]);
    const { errorURL, callbackURL, newUserURL, ...rest } = state;
    expect(JSON.stringify(rest)).not.toContain(token);
  });

  it('leads to /join for a suspended workspace too, whose members still log in', async () => {
    const token = await invited(BEN.email);
    await db.update(madisonWorkspaces).set({ status: 'suspended' }).where(eq(madisonWorkspaces.id, 'team'));
    const { path, error } = await signIn(auth, BEN, withInvite(token));
    expect({ path, error }).toEqual({ path: '/join', error: null });
  });

  it('lets no one join a workspace that is being deleted', async () => {
    const token = await invited(BEN.email);
    await db.update(madisonWorkspaces).set({ status: 'deleting' }).where(eq(madisonWorkspaces.id, 'team'));
    expect((await signIn(auth, BEN, withInvite(token))).error).toBe('invite_not_valid');
    expect(await membersOfTeam()).toEqual(['owner']);
    expect(await sessions()).toEqual([]);
  });

  it('starts no login with anything else in additionalData', async () => {
    fakeServices(BEN);
    for (const additionalData of [{ invite: 'short' }, { invite: 'x'.repeat(43), more: 1 }, { other: 'x' }, 'x'.repeat(43), [], null])
      expect((await start(auth, GOOD_TOKEN, { ...PAGE_BODY, additionalData })).status, JSON.stringify(additionalData)).toBe(400);
  });
});

it('gives an error of the database to the route, and prints none of its values', async () => {
  fakeServices(ANA);
  const printed: unknown[] = [];
  const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void printed.push(...args)),
  );
  await db.execute(sql`alter table madison_auth_verifications rename to madison_auth_verifications_away`);
  try {
    await expect(start(auth)).rejects.toThrow(/Failed query/);
  } finally {
    await db.execute(sql`alter table madison_auth_verifications_away rename to madison_auth_verifications`);
    for (const spy of spies) spy.mockRestore();
  }
  expect(printed.map((one) => (one instanceof Error ? one.message : String(one))).join('\n')).not.toMatch(
    /SERVER_ERROR|codeVerifier|params:/,
  );
});

describe('Turnstile before the login', () => {
  it('starts no login, and asks nothing of Google, without a token that Cloudflare accepts', async () => {
    const calls = fakeServices(ANA);
    expect((await start(auth, null)).status).toBe(400);
    expect((await start(auth, 'turnstile-wrong')).status).toBe(403);
    // Accepted by Cloudflare, but for another action of the site.
    expect((await start(auth, OTHER_ACTION_TOKEN)).status).toBe(403);
    // Accepted by Cloudflare, but made on another site than BETTER_AUTH_URL's.
    expect((await start(auth, OTHER_SITE_TOKEN)).status).toBe(403);
    expect(calls).toEqual([SITEVERIFY, SITEVERIFY, SITEVERIFY]);
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  });

  it('sends the person to Google with openid, email and profile only, and nothing offline', async () => {
    const { authorizeUrl } = await signIn(auth, ANA);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(authorizeUrl.searchParams.get('scope')!.split(' ').sort()).toEqual(['email', 'openid', 'profile']);
    expect(authorizeUrl.searchParams.get('access_type')).toBeNull();
    expect(authorizeUrl.searchParams.get('prompt')).toBe('select_account');
    expect(authorizeUrl.searchParams.get('client_id')).toBe(config.googleClientId);
    expect(authorizeUrl.searchParams.get('include_granted_scopes')).toBeNull();
  });

  it('refuses a start that asks for a wider grant, offline access, or a login with an id token alone', async () => {
    const calls = fakeServices(ANA);
    // A made-up JWT: a header, an empty claim set and no real signature.
    const idToken = { token: [base64url({ alg: 'RS256' }), base64url({}), 'sig'].join('.') };
    for (const extra of [
      { scopes: ['https://www.googleapis.com/auth/drive'] },
      { additionalParams: { access_type: 'offline' } },
      { idToken },
      { requestSignUp: true },
    ])
      expect((await start(auth, GOOD_TOKEN, { ...PAGE_BODY, ...extra })).status).toBe(400);
    expect((await start(auth, GOOD_TOKEN, { ...PAGE_BODY, provider: 'zernio' })).status).toBe(400);
    expect(calls.every((url) => url === SITEVERIFY)).toBe(true);
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  });
});

describe('the first login', () => {
  it('makes a workspace with the person as its owner, names it in the session, and opens the set-up storyline', async () => {
    const { path, error, callback } = await signIn(auth, ANA);
    expect({ path, error }).toEqual({ path: '/setup', error: null });
    expect(callback.headers.getSetCookie().some((cookie) => cookie.startsWith('better-auth.session_token='))).toBe(true);

    const [workspace] = await workspaces();
    expect(workspace).toMatchObject({ name: 'Ana', status: 'active', plan: 'free' });
    expect(workspace!.id).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
    const [user] = await db.select().from(madisonAuthUsers);
    expect(user).toMatchObject({ email: 'ana@example.org', emailVerified: true });
    expect(await db.select().from(madisonMembers)).toEqual([
      expect.objectContaining({ organizationId: workspace!.id, userId: user!.id, role: 'owner' }),
    ]);
    expect(await signups()).toEqual([
      expect.objectContaining({ googleSubject: ANA.sub, userId: user!.id, email: 'ana@example.org', freeWorkspaceId: workspace!.id }),
    ]);
    expect(await sessions()).toEqual([expect.objectContaining({ userId: user!.id, activeOrganizationId: workspace!.id })]);
  });

  it('lets no request change the workspace of a session', async () => {
    const { callback } = await signIn(auth, ANA);
    const [before] = await sessions();
    const answer = await auth.handler(
      new Request(`${MADISON}/api/auth/update-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: MADISON, Cookie: cookieHeader(callback) },
        body: JSON.stringify({ activeOrganizationId: 'wsomeoneelse' }),
      }),
    );
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect((await sessions())[0]!.activeOrganizationId).toBe(before!.activeOrganizationId);
  });

  it('counts a member of a workspace that is being deleted as no member', async () => {
    await signIn(auth, ANA);
    const [member] = await db.select().from(madisonMembers);
    expect(await isMemberOf(db, member!.userId, member!.organizationId)).toBe(true);
    await db.update(madisonWorkspaces).set({ status: 'deleting' });
    expect(await isMemberOf(db, member!.userId, member!.organizationId)).toBe(false);
    expect(await isMemberOf(db, member!.userId, 'wother')).toBe(false);
  });

  it('opens the same workspace at the next login, and makes no second one', async () => {
    await signIn(auth, ANA);
    const again = await signIn(auth, { ...ANA, name: 'Ana B' });
    expect({ path: again.path, error: again.error }).toEqual({ path: '/', error: null });
    expect(await workspaces()).toHaveLength(1);
    const [workspace] = await workspaces();
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([workspace!.id, workspace!.id]);
    // Google's new name shows at the next login.
    expect((await db.select().from(madisonAuthUsers))[0]!.name).toBe('Ana B');
  });
});

describe('after the owner deletes the workspace (madison/workspace-exit)', () => {
  const stores = (destroy: () => Promise<void> = async () => {}) => ({
    brain: { exportFiles: async () => null, hasFiles: async () => false, deleteAll: async () => {} },
    state: { chatEvents: async () => [], destroy },
  });
  /** The delete as its route runs it, by the owner of the only open workspace. */
  async function deleteOwn(destroy?: () => Promise<void>) {
    const [member] = await db.select().from(madisonMembers).where(eq(madisonMembers.role, 'owner'));
    const workspaceId = member!.organizationId;
    const answer = await deleteWorkspace({
      workspaceId,
      confirm: workspaceId,
      owner: { kind: 'member-row', userId: member!.userId },
      inWorkspace: (id, run) => inWorkspace(id, (tx) => run(tx as unknown as MadisonDb)),
      stores: stores(destroy),
      takeLogin: async () => async () => true,
    });
    return { workspaceId, ...answer };
  }

  /** The free workspace of each account was made the day before. */
  const madeYesterday = () => db.update(madisonSignups).set({ workspaceAt: new Date(Date.now() - 86_400_000) });

  beforeEach(async () => {
    await db.delete(madisonAudit);
    await db.delete(madisonUsage);
  });

  it('ends every session of it, and a login from the next day makes a new, empty workspace', async () => {
    await signIn(auth, ANA);
    await signIn(auth, ANA);
    expect(await sessions()).toHaveLength(2);
    const { workspaceId } = await deleteOwn();
    expect(await sessions()).toEqual([]);
    // An account takes one place a day of the sign-ups that everyone shares.
    expect((await signIn(auth, ANA)).error).toBe('workspace_used');
    expect(await workspaces()).toHaveLength(1);
    await madeYesterday();

    expect((await signIn(auth, ANA)).error).toBeNull();
    const [session] = await sessions();
    expect(session!.activeOrganizationId).not.toBe(workspaceId);
    expect(await workspaces()).toEqual([
      expect.objectContaining({ id: workspaceId, name: workspaceId, status: 'deleting' }),
      expect.objectContaining({ id: session!.activeOrganizationId, name: 'Ana', status: 'active' }),
    ]);
  });

  it('a delete that stopped halfway: the owner logs in to that same workspace, to finish it, and gets no new one before', async () => {
    await signIn(auth, ANA);
    await expect(
      deleteOwn(async () => {
        throw new Error('a run did not stop');
      }),
    ).rejects.toThrow('a run did not stop');
    const [member] = await db.select().from(madisonMembers);
    expect(await isMemberOf(db, member!.userId, member!.organizationId)).toBe(false);
    expect(await unfinishedDeleteOf(db, member!.userId, member!.organizationId)).toEqual({
      workspaceId: member!.organizationId,
      name: 'Ana',
    });
    expect(await unfinishedDeleteOf(db, member!.userId, 'wother')).toBeNull();
    expect((await signIn(auth, ANA)).error).toBeNull();
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual([member!.organizationId, member!.organizationId]);
    expect(await workspaces()).toHaveLength(1);

    await deleteOwn();
    expect(await unfinishedDeleteOf(db, member!.userId)).toBeNull();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBeNull();
    expect((await workspaces()).filter((workspace) => workspace.status === 'active')).toHaveLength(1);
  });

  it('a member of it is not asked to finish the delete', async () => {
    await signIn(auth, ANA);
    const [team] = await workspaces();
    await signIn(auth, BEN);
    const [ben] = await db.select().from(madisonAuthUsers).where(eq(madisonAuthUsers.email, BEN.email));
    await db.update(madisonMembers).set({ organizationId: team!.id, role: 'member' }).where(eq(madisonMembers.userId, ben!.id));
    await db.update(madisonWorkspaces).set({ status: 'deleting' }).where(eq(madisonWorkspaces.id, team!.id));
    expect(await unfinishedDeleteOf(db, ben!.id)).toBeNull();
  });

  it('leads to the unfinished delete before an invite, by its link or waiting', async () => {
    await signIn(auth, ANA);
    const [own] = await workspaces();
    await db.update(madisonWorkspaces).set({ status: 'deleting' }).where(eq(madisonWorkspaces.id, own!.id));
    await signIn(auth, BEN);
    const team = (await workspaces()).find((workspace) => workspace.id !== own!.id)!.id;
    const [ben] = await db.select().from(madisonAuthUsers).where(eq(madisonAuthUsers.email, BEN.email));
    const { token } = await inWorkspace(team, (tx) =>
      createInvite(tx, { workspaceId: team, inviterId: ben!.id, email: ANA.email, level: 'chat' }),
    );
    for (const options of [undefined, { ...PAGE_BODY, newUserCallbackURL: '/', additionalData: { invite: token } }]) {
      expect((await signIn(auth, ANA, options)).error).toBeNull();
      expect((await sessions()).filter((session) => session.userId !== ben!.id).every((s) => s.activeOrganizationId === own!.id)).toBe(
        true,
      );
    }
  });

  it('gives no new one when staff had suspended the workspace, and does after they resumed it', async () => {
    await signIn(auth, ANA);
    const [workspace] = await workspaces();
    const note = (action: 'limits.suspended' | 'limits.resumed', at: number) =>
      recordAudit(db, { workspaceId: workspace!.id, action, actorUserId: 'staff-1' }).then(() =>
        db
          .update(madisonAudit)
          .set({ createdAt: new Date(at) })
          .where(eq(madisonAudit.action, action)),
      );
    await note('limits.suspended', 1000);
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBe('workspace_suspended');
    expect(await sessions()).toEqual([]);
    await note('limits.resumed', 2000);
    expect((await signIn(auth, ANA)).error).toBeNull();
  });

  it('gives no new one in a month in which the workspace used up its limit', async () => {
    await signIn(auth, ANA);
    const [workspace] = await workspaces();
    const cap = config.caps.infraUsdPerMonth;
    const day = (at: Date) => at.toISOString().slice(0, 10);
    const now = new Date();
    const use = { workspaceId: workspace!.id, day: day(now), costUsd: cap };
    await db.insert(madisonUsage).values(use);
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBe('workspace_used_month');
    // The same dollars, in the month before.
    const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    await db.update(madisonUsage).set({ day: day(before) });
    expect((await signIn(auth, ANA)).error).toBeNull();
  });

  it('adds up what the workspaces of an account spent this month, so that deletes do not give the month again and again', async () => {
    await signIn(auth, ANA);
    const [first] = await workspaces();
    const today = new Date().toISOString().slice(0, 10);
    const cap = config.caps.infraUsdPerMonth;
    await db.insert(madisonUsage).values({ workspaceId: first!.id, day: today, costUsd: cap * 0.75 });
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBeNull();
    const second = (await workspaces()).find((workspace) => workspace.id !== first!.id)!.id;
    const own = eq(madisonUsage.workspaceId, second);
    expect(await db.select().from(madisonUsage).where(own)).toEqual([
      expect.objectContaining({ day: `${today.slice(0, 8)}01`, costUsd: cap * 0.75, turns: 0, jobs: 0 }),
    ]);
    // Half of the limit more, and it is used up.
    await db
      .update(madisonUsage)
      .set({ costUsd: cap * 1.25 })
      .where(own);
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBe('workspace_used_month');
  });

  it('counts the lower limit that staff had set for the workspace', async () => {
    await signIn(auth, ANA);
    const [workspace] = await workspaces();
    const workspaceId = workspace!.id;
    const cap = config.caps.infraUsdPerMonth;
    const detail = { before: {}, after: { infraUsdPerMonth: cap / 4 } };
    await recordAudit(db, { workspaceId, action: 'limits.caps_set', actorUserId: 'staff-1', detail });
    await db.insert(madisonUsage).values({ workspaceId, day: new Date().toISOString().slice(0, 10), costUsd: cap / 2 });
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBe('workspace_used_month');
  });

  it('keeps the lower limits of staff for the next workspaces, and no higher one nor one of its people', async () => {
    await signIn(auth, ANA);
    const [first] = await workspaces();
    const cap = config.caps.infraUsdPerMonth;
    const after = { infraUsdPerMonth: cap / 4, turnsPerHour: 3, turnsPerDay: config.caps.turnsPerDay * 2, modelTokensPerDay: 5 };
    await recordAudit(db, { workspaceId: first!.id, action: 'limits.caps_set', actorUserId: 'staff-1', detail: { before: {}, after } });
    const seen = new Set([first!.id]);
    for (let round = 0; round < 2; round += 1) {
      await deleteOwn();
      await madeYesterday();
      expect((await signIn(auth, ANA)).error).toBeNull();
      const next = (await workspaces()).find((workspace) => !seen.has(workspace.id))!.id;
      seen.add(next);
      const [row] = await db.select().from(madisonWorkspaceLimits).where(eq(madisonWorkspaceLimits.workspaceId, next));
      expect(row!.caps).toEqual({ infraUsdPerMonth: cap / 4, turnsPerHour: 3 });
    }
  });

  it('promises no next month to a workspace that staff allowed no spend', async () => {
    await signIn(auth, ANA);
    const [workspace] = await workspaces();
    const detail = { before: {}, after: { infraUsdPerMonth: 0, turnsPerHour: 3 } };
    await recordAudit(db, { workspaceId: workspace!.id, action: 'limits.caps_set', actorUserId: 'staff-1', detail });
    await deleteOwn();
    await madeYesterday();
    expect((await signIn(auth, ANA)).error).toBe('workspace_suspended');
    // Staff resume it: that ends the limit of no spend too, and the other limits stay.
    await resumeWorkspace(new PgLimitsRepository(db), { workspaceId: workspace!.id, actorUserId: 'staff-1' });
    expect((await signIn(auth, ANA)).error).toBeNull();
    const next = (await workspaces()).find((one) => one.id !== workspace!.id)!;
    const [row] = await db.select().from(madisonWorkspaceLimits).where(eq(madisonWorkspaceLimits.workspaceId, next.id));
    expect(row!.caps).toEqual({ turnsPerHour: 3 });
  });
});

describe('a user of an adopted older Madison (madison/cloud/adopt.ts)', () => {
  const OLD = 'u-old';
  const accountsOf = async (userId: string) =>
    (await db.select().from(madisonAuthAccounts))
      .filter((row) => row.userId === userId)
      .map((row) => row.providerId)
      .sort();
  /** Ben logged in to the older Madison with its own login; the adoption made him a member of `zernio` and marked him. */
  async function seedAdopted({ member = true, marked = true } = {}) {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: OLD, name: 'Ben', email: BEN.email, emailVerified: true, createdAt: now, updatedAt: now });
    await db
      .insert(madisonAuthAccounts)
      .values({ id: 'acc-old', accountId: 'older-ben', providerId: 'zernio', userId: OLD, createdAt: now, updatedAt: now });
    await db.insert(madisonWorkspaces).values({ id: 'zernio', name: 'Zernio', slug: 'zernio', createdAt: now, updatedAt: now });
    if (member)
      await db
        .insert(madisonMembers)
        .values({ id: 'm-old', organizationId: 'zernio', userId: OLD, role: 'owner', createdAt: now, updatedAt: now });
    if (marked) await db.insert(madisonAdoptedUsers).values({ userId: OLD, email: BEN.email, createdAt: now, updatedAt: now });
  }

  it('links the Google login at the same verified address to the user, once, and opens the adopted workspace', async () => {
    await seedAdopted();
    const first = await signIn(auth, BEN);
    expect({ path: first.path, error: first.error }).toEqual({ path: '/', error: null });
    expect((await db.select().from(madisonAuthUsers)).map((user) => user.id)).toEqual([OLD]);
    expect(await accountsOf(OLD)).toEqual(['google', 'zernio']);
    expect((await sessions()).map((session) => session.activeOrganizationId)).toEqual(['zernio']);
    // A member: no cap is asked and no workspace made.
    expect(await workspaces()).toHaveLength(1);
    expect(await signups()).toEqual([]);
    expect((await db.select().from(madisonAdoptedUsers))[0]!.linkedAt).toBeInstanceOf(Date);

    // The next login finds the linked account; another Google account at the same address does not link: the mark is used.
    expect((await signIn(auth, BEN)).error).toBeNull();
    const other = await signIn(auth, { ...BEN, sub: 'g-someone-else' });
    expect({ path: other.path, error: other.error }).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await accountsOf(OLD)).toEqual(['google', 'zernio']);
  });

  it('does not link an address that Google has not verified', async () => {
    await seedAdopted();
    const { path, error } = await signIn(auth, { ...BEN, email_verified: false });
    expect(path).toBe('/');
    expect(error).not.toBeNull();
    expect(await accountsOf(OLD)).toEqual(['zernio']);
    expect(await sessions()).toEqual([]);
    expect((await db.select().from(madisonAdoptedUsers))[0]!.linkedAt).toBeNull();
  });

  it('does not link an existing user that the adoption did not mark', async () => {
    await seedAdopted({ marked: false });
    const { path, error } = await signIn(auth, BEN);
    expect({ path, error }).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await accountsOf(OLD)).toEqual(['zernio']);
    expect(await sessions()).toEqual([]);
  });

  it('lets a first login that stopped before its account finish later: an unmarked user with no account', async () => {
    const long = new Date(Date.now() - 86_400_000);
    await db
      .insert(madisonAuthUsers)
      .values({ id: OLD, name: 'Ben', email: BEN.email, emailVerified: true, createdAt: long, updatedAt: long });
    const { error } = await signIn(auth, BEN);
    expect(error).toBeNull();
    expect(await accountsOf(OLD)).toEqual(['google']);
  });

  it('makes a marked user with no account use its mark: a second Google account does not link', async () => {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: OLD, name: 'Ben', email: BEN.email, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(madisonAdoptedUsers).values({ userId: OLD, email: BEN.email, createdAt: now, updatedAt: now });
    expect((await signIn(auth, BEN)).error).toBeNull();
    expect((await db.select().from(madisonAdoptedUsers))[0]!.linkedAt).toBeInstanceOf(Date);
    const other = await signIn(auth, { ...BEN, sub: 'g-someone-else' });
    expect({ path: other.path, error: other.error }).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await accountsOf(OLD)).toEqual(['google']);
  });

  it('refuses a marked user with no account whose mark is at another address', async () => {
    const now = new Date();
    await db
      .insert(madisonAuthUsers)
      .values({ id: OLD, name: 'Ben', email: BEN.email, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(madisonAdoptedUsers).values({ userId: OLD, email: 'ben.before@example.org', createdAt: now, updatedAt: now });
    const { path, error } = await signIn(auth, BEN);
    expect({ path, error }).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await accountsOf(OLD)).toEqual([]);
    expect((await db.select().from(madisonAdoptedUsers))[0]!.linkedAt).toBeNull();
  });

  it('keeps one account of each provider per user and one user per account in the database, for two logins at once', async () => {
    const now = new Date();
    for (const id of [OLD, 'u-other'])
      await db
        .insert(madisonAuthUsers)
        .values({ id, name: id, email: `${id}@example.org`, emailVerified: true, createdAt: now, updatedAt: now });
    const account = (id: string, accountId: string, userId: string, providerId = 'google') =>
      db.insert(madisonAuthAccounts).values({ id, accountId, providerId, userId, createdAt: now, updatedAt: now });
    await account('a1', 'g-1', OLD);
    const refusedBy = (index: string) => ({ cause: expect.objectContaining({ message: expect.stringContaining(index) }) });
    await expect(account('a2', 'g-2', OLD)).rejects.toMatchObject(refusedBy('madison_auth_accounts_google_user_idx'));
    await expect(account('a3', 'g-1', 'u-other')).rejects.toMatchObject(refusedBy('madison_auth_accounts_google_account_idx'));
    // The same for Zernio, beside the Google account.
    await account('a4', 'z-1', OLD, 'zernio');
    await expect(account('a5', 'z-2', OLD, 'zernio')).rejects.toMatchObject(refusedBy('madison_auth_accounts_zernio_user_idx'));
    await expect(account('a6', 'z-1', 'u-other', 'zernio')).rejects.toMatchObject(refusedBy('madison_auth_accounts_zernio_account_idx'));
    expect(await accountsOf(OLD)).toEqual(['google', 'zernio']);
  });

  it('gives a linked user who is no member one free workspace, as any new person, and not a second one', async () => {
    await seedAdopted({ member: false });
    const first = await signIn(auth, BEN);
    expect(first.error).toBeNull();
    const made = (await workspaces()).filter((workspace) => workspace.id !== 'zernio');
    expect(made).toHaveLength(1);
    expect(await signups()).toEqual([expect.objectContaining({ googleSubject: BEN.sub, userId: OLD, freeWorkspaceId: made[0]!.id })]);
    await db.delete(madisonWorkspaces).where(eq(madisonWorkspaces.id, made[0]!.id));
    expect((await signIn(auth, BEN)).error).toBe('workspace_used');
  });

  it('makes a new user for a new address, as before', async () => {
    await seedAdopted();
    expect((await signIn(auth, ANA)).error).toBeNull();
    expect((await db.select().from(madisonAuthUsers)).map((user) => user.id)).toContain(OLD);
    expect(await db.select().from(madisonAuthUsers)).toHaveLength(2);
  });

  it('lets no logged-in person link or unlink an account', async () => {
    await seedAdopted();
    const { callback } = await signIn(auth, BEN);
    for (const path of ['/link-social', '/unlink-account']) {
      const answer = await auth.handler(
        new Request(`${MADISON}/api/auth${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: MADISON, Cookie: cookieHeader(callback) },
          body: JSON.stringify({ provider: 'google', providerId: 'zernio' }),
        }),
      );
      expect(answer.status).toBe(403);
    }
    expect(await accountsOf(OLD)).toEqual(['google', 'zernio']);
  });
});

describe('the name and the picture', () => {
  const nameOf = async () => (await db.select({ name: madisonAuthUsers.name, image: madisonAuthUsers.image }).from(madisonAuthUsers))[0];

  it('come from the sign-in alone, and the session goes on and can end', async () => {
    const { callback } = await signIn(auth, BEN);
    const before = await nameOf();
    const post = (path: string, body: object) =>
      auth.handler(
        new Request(`${MADISON}/api/auth${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: MADISON, Cookie: cookieHeader(callback) },
          body: JSON.stringify(body),
        }),
      );
    expect((await post('/update-user', { name: 'Another name', image: 'https://img/b.png' })).status).toBe(403);
    expect(await nameOf()).toEqual(before);
    expect(await sessions()).toHaveLength(1);
    expect((await post('/sign-out', {})).status).toBe(200);
    expect(await sessions()).toHaveLength(0);
  });

  it('keep 80 characters of a long name, at the first sign-in and at a later one', async () => {
    expect((await signIn(auth, { ...BEN, name: 'a'.repeat(5_000) })).error).toBeNull();
    expect((await nameOf())?.name).toBe('a'.repeat(80));
    expect((await signIn(auth, { ...BEN, name: 'b'.repeat(5_000) })).error).toBeNull();
    expect((await nameOf())?.name).toBe('b'.repeat(80));
    expect((await signIn(auth, { ...BEN, name: 'Ben' })).error).toBeNull();
    expect((await nameOf())?.name).toBe('Ben');
  });

  it('keep a picture that is a plain https address, and no other one', async () => {
    const picture = 'https://img.example/ben.png';
    expect((await signIn(auth, { ...BEN, picture })).error).toBeNull();
    expect((await nameOf())?.image).toBe(picture);
    for (const bad of ['http://img.example/ben.png', `https://img.example/${'a'.repeat(5_000)}`]) {
      expect((await signIn(auth, { ...BEN, picture: bad })).error).toBeNull();
      expect((await nameOf())?.image).toBeNull();
    }
  });
});

describe('the abuse filter', () => {
  it('refuses an address that Google has not verified, and keeps no user', async () => {
    const { path, error } = await signIn(auth, { ...BEN, email_verified: false });
    expect({ path, error }).toEqual({ path: '/', error: 'google_email_not_verified' });
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
    expect(await workspaces()).toEqual([]);
  });

  it.each(['pat@mailinator.com', 'pat@MAILINATOR.com', 'pat@inbox.mailinator.com'])('refuses the disposable address %s', async (email) => {
    const { path, error } = await signIn(auth, { ...BEN, email });
    expect({ path, error }).toEqual({ path: '/', error: 'disposable_email' });
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  });

  it('puts the person past the daily cap on the waitlist, with no session, and lets them in on a later day', async () => {
    auth = createCloudAuth(withCap(1), db, SWITCH_OFF);
    await signIn(auth, ANA);
    const waiting = await signIn(auth, BEN);
    expect({ path: waiting.path, error: waiting.error }).toEqual({ path: '/', error: 'waitlisted' });
    expect(waiting.callback.headers.getSetCookie().some((cookie) => /^better-auth\.session_token=[^;]/.test(cookie))).toBe(false);
    expect(await workspaces()).toHaveLength(1);
    expect(await signups()).toContainEqual(expect.objectContaining({ googleSubject: BEN.sub, freeWorkspaceId: null, workspaceAt: null }));
    expect((await sessions()).length).toBe(1);

    // The next day: yesterday's workspace no longer counts (limits/pg.ts countSignUpsToday, as /admin counts).
    await db.update(madisonWorkspaces).set({ createdAt: new Date(Date.now() - 26 * 60 * 60 * 1000) });
    const later = await signIn(auth, BEN);
    expect({ path: later.path, error: later.error }).toEqual({ path: '/', error: null });
    expect(await workspaces()).toHaveLength(2);
  });

  it('closes the sign-up with a cap of 0, but still lets a member in', async () => {
    await signIn(auth, ANA);
    auth = createCloudAuth(withCap(0), db, SWITCH_OFF);
    expect((await signIn(auth, BEN)).error).toBe('waitlisted');
    expect((await signIn(auth, ANA)).error).toBeNull();
  });

  it('puts a new person on the waitlist while the kill switch is on, and still lets a member in without asking it', async () => {
    await signIn(auth, ANA);
    let asked = 0;
    auth = createCloudAuth(config, db, { killSwitchOn: async () => (asked++, true), ...MEMBERSHIPS });
    expect((await signIn(auth, BEN)).error).toBe('waitlisted');
    expect(asked).toBe(1);
    expect(await workspaces()).toHaveLength(1);
    expect((await signIn(auth, ANA)).error).toBeNull();
    expect(asked).toBe(1);
  });

  it('makes no workspace when the kill switch cannot be read (no staff login), and still lets a member in', async () => {
    await signIn(auth, ANA);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('MADISON_STAFF_DATABASE_URL', '');
    try {
      auth = createCloudAuth(config, db, MEMBERSHIPS);
      expect((await signIn(auth, BEN)).error).toBe('sign_in_ours');
      expect(await workspaces()).toHaveLength(1);
      expect(log).toHaveBeenCalledWith(
        '[cloud-auth] the sign-up check failed:',
        expect.stringContaining('MADISON_STAFF_DATABASE_URL is not set'),
      );
      expect((await signIn(auth, ANA)).error).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
    }
  });

  it('gives a Google account one free workspace, also after that workspace is deleted', async () => {
    await signIn(auth, ANA);
    await db.delete(madisonWorkspaces);
    const { path, error } = await signIn(auth, ANA);
    expect({ path, error }).toEqual({ path: '/', error: 'workspace_used' });
    expect(await workspaces()).toEqual([]);
    expect(await signups()).toEqual([
      expect.objectContaining({ googleSubject: ANA.sub, freeWorkspaceId: null, workspaceAt: expect.any(Date) }),
    ]);
  });

  it('does not let another Google account with the same address into the workspace', async () => {
    await signIn(auth, ANA);
    const other = await signIn(auth, { ...ANA, sub: 'g-someone-else' });
    expect({ path: other.path, error: other.error }).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await sessions()).toHaveLength(1);
  });

  // PGlite has one connection, so this shows the count and the insert agree; the lock itself needs a real Postgres to show.
  it('counts the cap under one lock: two sign-ups at once with room for one make one workspace', async () => {
    const people = await Promise.all(
      ['u1', 'u2'].map(async (id) => {
        await db.insert(madisonAuthUsers).values({ id, name: id, email: `${id}@example.org`, emailVerified: true });
        return { userId: id, googleSubject: `g-${id}`, email: `${id}@example.org`, name: id };
      }),
    );
    const results = await Promise.all(
      people.map((person) => admitCloudPerson(db, person, { caps: withCap(1).caps, killSwitchOn: SWITCH_OFF.killSwitchOn })),
    );
    expect(results.map((result) => result.kind).sort()).toEqual(['created', 'waitlist']);
    expect(await workspaces()).toHaveLength(1);
  });
});
