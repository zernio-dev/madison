import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

import type { Database } from '@madison/core/db';

import type { ZernioAuthConfig } from '../config';
import type { MadisonAuth } from '../madison-auth';

export const MADISON = 'http://localhost:3000';
export const ZERNIO = 'https://zernio.test';
export const config: ZernioAuthConfig = {
  zernioUrl: ZERNIO,
  clientId: 'madison-client',
  clientSecret: 'madison-secret',
  secret: 'a-test-secret-that-is-long-enough-for-better-auth-0123456789',
  baseUrl: MADISON,
};

/** A staff domain of the test company's allowedEmails (packages/core/test-company.ts). The people here are made up, and their addresses are built from it. */
export const STAFF_DOMAIN = 'acme.example.com';
export const STAFF = {
  sub: 'u1',
  name: 'Ana',
  email: `Ana@${STAFF_DOMAIN.toUpperCase()}`,
  email_verified: true,
  picture: 'https://img/a.png',
};

/** Madison's tables in an in-memory Postgres, made by the real migrations. */
export async function createTestDatabase(): Promise<Database> {
  const db = drizzle(new PGlite(), { casing: 'snake_case' });
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
  // The query builder is the same; only the driver behind it differs.
  return db as unknown as Database;
}

type TokenRequest = { url: string; authorization: string | null; body: URLSearchParams };

/** Zernio's OAuth token endpoint and OpenID Connect userinfo endpoint, answering for one logged-in user. */
function fakeZernio(userinfo: Record<string, unknown>) {
  const tokenRequests: TokenRequest[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === `${ZERNIO}/api/oauth/token`) {
      tokenRequests.push({
        url: request.url,
        authorization: request.headers.get('authorization'),
        body: new URLSearchParams(await request.text()),
      });
      return Response.json({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'accounts:read email',
      });
    }
    if (request.url === `${ZERNIO}/api/oauth/userinfo`) {
      if (request.headers.get('authorization') !== 'Bearer access-1') return new Response('unauthorized', { status: 401 });
      return Response.json(userinfo);
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchImpl);
  return { fetchImpl, tokenRequests };
}

export const cookieHeader = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

/** The whole login, from the button to the callback, with what Zernio puts in its `answer`. Stubs the global `fetch`: unstub it after each test. */
export async function signIn(auth: MadisonAuth, userinfo: Record<string, unknown>, answer: Record<string, string> = { code: 'code-1' }) {
  const zernio = fakeZernio(userinfo);

  const start = await auth.handler(
    new Request(`${MADISON}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: MADISON },
      body: JSON.stringify({ provider: 'zernio', callbackURL: '/', errorCallbackURL: '/' }),
    }),
  );
  if (start.status !== 200) throw new Error(`The login did not start: ${start.status}`);
  const authorizeUrl = new URL(((await start.json()) as { url: string }).url);
  const state = authorizeUrl.searchParams.get('state');

  // Zernio sends the browser to the address the login named. madison-auth.test.ts checks which one that is.
  const callbackUrl = new URL(authorizeUrl.searchParams.get('redirect_uri')!);
  callbackUrl.search = new URLSearchParams({ ...answer, state: state! }).toString();
  const callback = await auth.handler(new Request(callbackUrl, { headers: { Cookie: cookieHeader(start) } }));
  return { authorizeUrl, callback, tokenRequests: zernio.tokenRequests, fetchImpl: zernio.fetchImpl };
}

export const landingOf = (callback: Response) => {
  const location = new URL(callback.headers.get('location')!, MADISON);
  return { path: location.pathname, error: location.searchParams.get('error') };
};
