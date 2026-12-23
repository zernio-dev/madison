import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonAuthUsers } from '@madison/core/db';

import { createMadisonAuth, mapZernioProfile, type MadisonAuth } from '../madison-auth';
import { config, cookieHeader, createTestDatabase, landingOf, MADISON, signIn, STAFF, STAFF_DOMAIN, ZERNIO } from './sign-in-harness';

const ANA = `ana@${STAFF_DOMAIN}`;

let db: Database;
let auth: MadisonAuth;

beforeAll(async () => {
  db = await createTestDatabase();
});

beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  auth = createMadisonAuth(config, db);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const sessionOf = (callback: Response) => auth.api.getSession({ headers: new Headers({ Cookie: cookieHeader(callback) }) });

describe('Log in with Zernio', () => {
  it('sends the browser to Zernio with PKCE and the accounts:read and email scopes', async () => {
    const { authorizeUrl } = await signIn(auth, STAFF);
    expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(`${ZERNIO}/oauth/authorize`);
    expect(authorizeUrl.searchParams.get('client_id')).toBe('madison-client');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${MADISON}/api/auth/oauth2/callback/zernio`);
    expect(authorizeUrl.searchParams.get('scope')).toBe('accounts:read email');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('code_challenge')).toBeTruthy();
  });

  it('signs a verified staff member in and lands them on the first page', async () => {
    const { callback, tokenRequests, fetchImpl } = await signIn(auth, STAFF);
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.get('location')!, MADISON).pathname).toBe('/');

    // A confidential client: the secret goes in HTTP Basic, and the PKCE verifier with the code.
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]!.authorization).toBe(`Basic ${btoa('madison-client:madison-secret')}`);
    expect(tokenRequests[0]!.body.get('code')).toBe('code-1');
    // Zernio compares it with the one of the authorize request.
    expect(tokenRequests[0]!.body.get('redirect_uri')).toBe(`${MADISON}/api/auth/oauth2/callback/zernio`);
    expect(tokenRequests[0]!.body.get('code_verifier')).toBeTruthy();

    // The profile comes from the userinfo endpoint, read with the access token.
    const userinfoCalls = fetchImpl.mock.calls.filter(([input, init]) => new Request(input, init).url === `${ZERNIO}/api/oauth/userinfo`);
    expect(userinfoCalls).toHaveLength(1);

    const session = await sessionOf(callback);
    expect(session?.user).toMatchObject({ email: ANA, emailVerified: true, name: 'Ana', image: 'https://img/a.png' });
  });

  it('logs in without BETTER_AUTH_URL, as on a local server: the address comes from the request', async () => {
    const withoutUrl = createMadisonAuth({ ...config, baseUrl: undefined }, db);
    const { authorizeUrl, callback } = await signIn(withoutUrl, STAFF);
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${MADISON}/api/auth/oauth2/callback/zernio`);
    expect(landingOf(callback)).toEqual({ path: '/', error: null });
  });

  it('refuses a staff address Zernio has not verified, and sets no session', async () => {
    const { callback } = await signIn(auth, { ...STAFF, email_verified: false });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'email_not_verified' });
    expect(await sessionOf(callback)).toBeNull();
  });

  it('refuses a verified account that is not staff, and sets no session', async () => {
    const { callback } = await signIn(auth, { sub: 'u2', name: 'Pat', email: 'pat@gmail.com', email_verified: true });
    expect(callback.status).toBe(302);
    expect(landingOf(callback)).toEqual({ path: '/', error: 'not_staff' });
    expect(await sessionOf(callback)).toBeNull();
  });

  it('refuses a verified partner account, and sets no session', async () => {
    const { callback } = await signIn(auth, { sub: 'u3', name: 'Robin', email: 'robin@agency.example', email_verified: true });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'not_staff' });
    expect(await sessionOf(callback)).toBeNull();
  });

  it('keeps no user record of a refused account', async () => {
    await signIn(auth, { sub: 'u2', name: 'Pat', email: 'pat@gmail.com', email_verified: true });
    const unverified = await signIn(auth, { ...STAFF, email_verified: false });
    expect(landingOf(unverified.callback).error).toBe('email_not_verified');
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  });

  it('signs a staff member in once Zernio has verified their email', async () => {
    const first = await signIn(auth, { ...STAFF, email_verified: false });
    expect(landingOf(first.callback).error).toBe('email_not_verified');
    const { callback } = await signIn(auth, STAFF);
    expect(new URL(callback.headers.get('location')!, MADISON).pathname).toBe('/');
    expect((await sessionOf(callback))?.user).toMatchObject({ email: ANA, emailVerified: true });
  });

  it('comes back with access_denied when the person cancels in Zernio', async () => {
    const { callback } = await signIn(auth, STAFF, { error: 'access_denied' });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'access_denied' });
    expect(await sessionOf(callback)).toBeNull();
  });

  it('refuses an answer without sub, which names no account', async () => {
    const { sub: _sub, ...withoutSub } = STAFF;
    const { callback } = await signIn(auth, withoutSub);
    expect(landingOf(callback)).toEqual({ path: '/', error: 'unable_to_get_user_info' });
    expect(await sessionOf(callback)).toBeNull();
    expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  });

  it('stops with email_not_found when the token was granted without the email scope', async () => {
    const { callback } = await signIn(auth, { sub: 'u1', name: 'Ana' });
    expect(landingOf(callback)).toEqual({ path: '/', error: 'email_not_found' });
    expect(await sessionOf(callback)).toBeNull();
  });
});

describe('mapZernioProfile', () => {
  it('maps the userinfo claims to a better-auth user', () => {
    expect(mapZernioProfile(STAFF)).toEqual({ email: ANA, emailVerified: true, name: 'Ana', image: 'https://img/a.png' });
  });

  it('counts only a literal true as verified', () => {
    expect(mapZernioProfile({ ...STAFF, email_verified: 'true' }).emailVerified).toBe(false);
    expect(mapZernioProfile({ sub: 'u1', email: ANA }).emailVerified).toBe(false);
  });

  it('gives no email without the email claim, and falls back on a name', () => {
    expect(mapZernioProfile({ sub: 'u1' })).toEqual({ email: undefined, emailVerified: false, name: 'Zernio user', image: undefined });
    expect(mapZernioProfile({ sub: 'u1', email: ANA, email_verified: true }).name).toBe(ANA);
  });
});
