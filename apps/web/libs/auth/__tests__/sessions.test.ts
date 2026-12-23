import { betterAuth } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins/generic-oauth';
import { eq, getTableColumns, sql } from 'drizzle-orm';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonAuthAccounts, madisonAuthSessions, madisonAuthUsers } from '@madison/core/db';
import { END_SESSIONS_SQL } from '@madison/core/db/end-sessions';

import { config, cookieHeader, createTestDatabase, landingOf, MADISON, signIn, STAFF, STAFF_DOMAIN } from './sign-in-harness';

// The real getAuth and requireStaffApi, on the test database. `request` holds the cookies of the request being served.
const h = vi.hoisted(() => ({ db: undefined as unknown, request: { cookie: '' } }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ Cookie: h.request.cookie }),
  cookies: async () => ({ set: () => {} }),
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('../config', () => ({ isLocalAuth: () => false, readAuthConfig: () => config }));

import { POST } from '@/app/api/auth/[...all]/route';
import { getAuth, openSessionLook, requireStaffApi } from '../index';

const DAY_MS = 24 * 60 * 60 * 1000;
const SIGNED_IN_AT = new Date('2026-12-14T12:00:00Z');
const ANA = `ana@${STAFF_DOMAIN}`;
const BEN = { sub: 'u2', name: 'Ben', email: `ben@${STAFF_DOMAIN}`, email_verified: true };

let db: Database;

beforeAll(async () => {
  db = await createTestDatabase();
  h.db = db;
});

beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  // Only the clock: the database and better-auth still need real timers.
  vi.useFakeTimers({ toFake: ['Date'], now: SIGNED_IN_AT });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const after = (ms: number) => vi.setSystemTime(SIGNED_IN_AT.getTime() + ms);

/** Signs a person in and hands back the cookies of that browser. */
async function browserOf(person: Record<string, unknown>): Promise<string> {
  const { callback } = await signIn(getAuth(), person);
  expect(landingOf(callback)).toEqual({ path: '/', error: null });
  return cookieHeader(callback);
}

function callAs(cookie: string) {
  h.request.cookie = cookie;
  return requireStaffApi();
}

describe('a session', () => {
  it('ends 15 days after the login, in the database and in the cookie', async () => {
    const { callback } = await signIn(getAuth(), STAFF);
    const [session] = await db.select().from(madisonAuthSessions);
    expect(session!.expiresAt).toEqual(new Date(SIGNED_IN_AT.getTime() + 15 * DAY_MS));
    expect(callback.headers.getSetCookie().find((cookie) => cookie.includes('session_token='))).toContain(`Max-Age=${15 * 24 * 60 * 60}`);

    after(15 * DAY_MS - 1000);
    await expect(callAs(cookieHeader(callback))).resolves.toMatchObject({ email: ANA });
    after(15 * DAY_MS + 1000);
    await expect(callAs(cookieHeader(callback))).rejects.toMatchObject({ status: 401 });
  });

  it('is not extended by use', async () => {
    const cookie = await browserOf(STAFF);
    const [before] = await db.select().from(madisonAuthSessions);
    for (const day of [1, 2, 7, 14]) {
      after(day * DAY_MS);
      const response = await getAuth().api.getSession({ headers: new Headers({ Cookie: cookie }), asResponse: true });
      expect(await response.json()).toMatchObject({ user: { email: ANA } });
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    expect(await db.select().from(madisonAuthSessions)).toEqual([before]);
  });

  it('is deleted once it has expired, at the next login of anyone', async () => {
    await browserOf(BEN);
    after(15 * DAY_MS + 1000);
    await browserOf(STAFF);
    const rows = await db
      .select({ email: madisonAuthUsers.email })
      .from(madisonAuthSessions)
      .innerJoin(madisonAuthUsers, eq(madisonAuthUsers.id, madisonAuthSessions.userId));
    expect(rows).toEqual([{ email: ANA }]);
  });

  it('does not get past the staff check: every request reads the stored user', async () => {
    const cookie = await browserOf(STAFF);
    await expect(callAs(cookie)).resolves.toMatchObject({ email: ANA, workspaceId: 'zernio' });

    await db.update(madisonAuthUsers).set({ email: 'ana@gmail.com' });
    await expect(callAs(cookie)).rejects.toMatchObject({
      status: 403,
      message: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
    });

    await db.update(madisonAuthUsers).set({ email: ANA, emailVerified: false });
    await expect(callAs(cookie)).rejects.toMatchObject({ status: 403, message: 'Verify your email in Zernio first' });
  });
});

describe('logging out', () => {
  it('deletes the session and clears the cookie, for that browser only', async () => {
    const laptop = await browserOf(STAFF);
    const phone = await browserOf(STAFF);
    // As Next passes it on: no content type, and a body stream that is there but empty.
    const body = new ReadableStream({ start: (controller) => controller.close() });
    const response = await POST(
      new Request(`${MADISON}/api/auth/sign-out`, {
        method: 'POST',
        headers: { Origin: MADISON, Cookie: laptop },
        body,
        duplex: 'half',
      } as RequestInit),
    );
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().find((cookie) => cookie.includes('session_token='))).toContain('Max-Age=0');
    await expect(callAs(laptop)).rejects.toMatchObject({ status: 401 });
    await expect(callAs(phone)).resolves.toMatchObject({ email: ANA });
  });

  const logOut = (cookie: string) =>
    POST(new Request(`${MADISON}/api/auth/sign-out`, { method: 'POST', headers: { Origin: MADISON, Cookie: cookie } }));

  it('says that it failed, and keeps the cookie, when the database did not delete the session', async () => {
    const cookie = await browserOf(STAFF);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.execute(sql`CREATE FUNCTION keep_row() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no delete now'; END $$`);
    await db.execute(sql`CREATE TRIGGER keep_row BEFORE DELETE ON madison_auth_sessions FOR EACH ROW EXECUTE FUNCTION keep_row()`);
    try {
      const response = await logOut(cookie);
      expect(response.status).toBe(500);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await response.json()).toMatchObject({
        message: expect.stringMatching(/^Madison could not do this now\. Try again in a minute\./),
      });
      await expect(callAs(cookie)).resolves.toMatchObject({ email: ANA });
    } finally {
      await db.execute(sql`DROP TRIGGER keep_row ON madison_auth_sessions`);
      await db.execute(sql`DROP FUNCTION keep_row()`);
      log.mockRestore();
    }
    // The second press.
    expect((await logOut(cookie)).status).toBe(200);
    await expect(callAs(cookie)).rejects.toMatchObject({ status: 401 });
    // A browser whose session is over already.
    expect((await logOut(cookie)).status).toBe(200);
  });

  it('is seen by a look that began before it, and so is the end of the session', async () => {
    const headersOf = (cookie: string) => new Headers({ Cookie: cookie });
    const laptop = await browserOf(STAFF);
    const looks = [await openSessionLook(headersOf(laptop)), await openSessionLook(headersOf(await browserOf(STAFF)))];
    const answers = () => Promise.all(looks.map((look) => look!()));
    expect(await answers()).toEqual([true, true]);
    await logOut(laptop);
    expect(await answers()).toEqual([false, true]);
    after(15 * DAY_MS + 1000);
    expect(await answers()).toEqual([false, false]);
    expect(await openSessionLook(headersOf(laptop))).toBeNull();
  });
});

// Rows and a cookie in the form better-auth 1.6.26 wrote them, made by hand: an update must not sign people out.
describe('a person who logged in before better-auth 1.7', () => {
  const TOKEN = 'a-token-from-before-the-update-0';

  beforeEach(async () => {
    const times = { createdAt: SIGNED_IN_AT, updatedAt: SIGNED_IN_AT };
    await db.insert(madisonAuthUsers).values({ id: 'user-1', name: 'Ana', email: ANA, emailVerified: true, ...times });
    await db
      .insert(madisonAuthAccounts)
      .values({ id: 'account-1', accountId: STAFF.sub, providerId: 'zernio', userId: 'user-1', scope: 'accounts:read,email', ...times });
    await db
      .insert(madisonAuthSessions)
      .values({ id: 'session-1', token: TOKEN, userId: 'user-1', expiresAt: new Date(SIGNED_IN_AT.getTime() + 15 * DAY_MS), ...times });
  });

  it('stays logged in', async () => {
    const signature = createHmac('sha256', config.secret).update(TOKEN).digest('base64');
    const cookie = `better-auth.session_token=${encodeURIComponent(`${TOKEN}.${signature}`)}`;
    await expect(callAs(cookie)).resolves.toMatchObject({ userId: 'user-1', email: ANA });
  });

  it('logs in again as the same user, with the same account', async () => {
    await expect(callAs(await browserOf(STAFF))).resolves.toMatchObject({ userId: 'user-1' });
    const accounts = await db.select({ id: madisonAuthAccounts.id, accountId: madisonAuthAccounts.accountId }).from(madisonAuthAccounts);
    expect(accounts).toEqual([{ id: 'account-1', accountId: STAFF.sub }]);
  });
});

describe('a browser with the cookies from before sessions were in the database', () => {
  /** Logs in as the web app did then: no database, so better-auth keeps the session in an encrypted cookie. */
  async function oldBrowser(): Promise<string> {
    const oldAuth = betterAuth({
      baseURL: config.baseUrl,
      secret: config.secret,
      session: { expiresIn: 12 * 60 * 60 },
      plugins: [
        genericOAuth({
          config: [
            {
              providerId: 'zernio',
              clientId: config.clientId,
              clientSecret: config.clientSecret,
              authorizationUrl: `${config.zernioUrl}/oauth/authorize`,
              tokenUrl: `${config.zernioUrl}/api/oauth/token`,
              userInfoUrl: `${config.zernioUrl}/api/oauth/userinfo`,
              pkce: true,
              accountSubject: ({ profile }) => String(profile.sub),
            },
          ],
        }),
      ],
    });
    const cookie = cookieHeader((await signIn(oldAuth as unknown as ReturnType<typeof getAuth>, STAFF)).callback);
    expect(cookie).toContain('better-auth.session_data=');
    return cookie;
  }

  it('is logged out, not answered with an error', async () => {
    await expect(callAs(await oldBrowser())).rejects.toMatchObject({ status: 401 });
  });

  it('can log in again while it still holds the old session_data cookie', async () => {
    const oldData = (await oldBrowser())
      .split('; ')
      .filter((cookie) => cookie.startsWith('better-auth.session_data'))
      .join('; ');
    const cookie = await browserOf(STAFF);
    await expect(callAs(`${oldData}; ${cookie}`)).resolves.toMatchObject({ email: ANA });
  });
});

describe('emailVerified', () => {
  const storedValue = async () => (await db.select().from(madisonAuthUsers)).map((user) => user.emailVerified);

  it('replaces a stored true when Zernio now says the email is not verified', async () => {
    const cookie = await browserOf(STAFF);
    expect(await storedValue()).toEqual([true]);

    const { callback } = await signIn(getAuth(), { ...STAFF, email_verified: false });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'email_not_verified' });
    expect(await storedValue()).toEqual([false]);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(1);
    // The browser that was already logged in is out too.
    await expect(callAs(cookie)).rejects.toMatchObject({ status: 403 });
  });

  it('replaces a stored false when Zernio now says the email is verified', async () => {
    await browserOf(STAFF);
    await db.update(madisonAuthUsers).set({ emailVerified: false });
    await browserOf(STAFF);
    expect(await storedValue()).toEqual([true]);
  });

  it('does not let another Zernio account with that email take over an unverified user', async () => {
    const cookie = await browserOf(STAFF);
    await db.update(madisonAuthUsers).set({ emailVerified: false });
    const { callback } = await signIn(getAuth(), { ...STAFF, sub: 'u9' });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await storedValue()).toEqual([false]);
    await expect(callAs(cookie)).rejects.toMatchObject({ status: 403 });
  });

  it('is not cleared by a different, unverified Zernio account with the same email', async () => {
    const cookie = await browserOf(STAFF);
    const { callback } = await signIn(getAuth(), { ...STAFF, sub: 'u9', email_verified: false });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'account_not_linked' });
    expect(await storedValue()).toEqual([true]);
    await expect(callAs(cookie)).resolves.toMatchObject({ email: ANA });
  });

  it('is cleared for the linked user, not for the other person, when the new unverified email is theirs', async () => {
    await browserOf(STAFF);
    await browserOf(BEN);
    // The database refuses two users with one email: the route (app/api/auth) sends the person to the login page.
    await expect(signIn(getAuth(), { ...STAFF, email: BEN.email, email_verified: false })).rejects.toThrow(/Failed query/);
    const users = await db
      .select({ name: madisonAuthUsers.name, emailVerified: madisonAuthUsers.emailVerified })
      .from(madisonAuthUsers)
      .orderBy(madisonAuthUsers.name);
    expect(users).toEqual([
      { name: 'Ana', emailVerified: false },
      { name: 'Ben', emailVerified: true },
    ]);
  });

  it('is cleared by email for a stored user with no linked account', async () => {
    await browserOf(STAFF);
    await db.delete(madisonAuthAccounts);
    await signIn(getAuth(), { ...STAFF, email_verified: false });
    expect(await storedValue()).toEqual([false]);
  });

  it('changes only the person who logs in', async () => {
    await browserOf(BEN);
    await browserOf(STAFF);
    await signIn(getAuth(), { ...STAFF, email_verified: false });
    const [ben] = await db.select().from(madisonAuthUsers).where(eq(madisonAuthUsers.email, BEN.email));
    expect(ben!.emailVerified).toBe(true);
  });
});

describe('ending all sessions of one person', () => {
  const README = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');

  it('logs them out of every browser, and nobody else', async () => {
    const laptop = await browserOf(STAFF);
    const phone = await browserOf(STAFF);
    const ben = await browserOf(BEN);
    expect(await db.select().from(madisonAuthSessions)).toHaveLength(3);

    const [before, afterEmail] = END_SESSIONS_SQL.split('$1');
    await db.execute(sql`${sql.raw(before!)}${STAFF.email}${sql.raw(afterEmail!)}`);

    await expect(callAs(laptop)).rejects.toMatchObject({ status: 401 });
    await expect(callAs(phone)).rejects.toMatchObject({ status: 401 });
    await expect(callAs(ben)).resolves.toMatchObject({ email: BEN.email });
  });

  it('is in the README with the same SQL', () => {
    expect(README).toContain(END_SESSIONS_SQL.replace('$1', "'<email>'"));
  });
});

it('stores the OAuth tokens encrypted', async () => {
  await browserOf(STAFF);
  await browserOf(STAFF);
  const { accessToken, refreshToken, idToken } = getTableColumns(madisonAuthAccounts);
  const accounts = await db.select({ accessToken, refreshToken, idToken }).from(madisonAuthAccounts);
  expect(accounts).toHaveLength(1);
  expect(accounts[0]!.accessToken).toEqual(expect.any(String));
  expect(JSON.stringify(accounts)).not.toMatch(/access-1|refresh-1/);
});
