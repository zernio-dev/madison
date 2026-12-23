import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { type Database, madisonAuthUsers } from '@madison/core/db';

import { config, cookieHeader, createTestDatabase, landingOf, signIn, STAFF } from './sign-in-harness';

// Log in with Zernio with the company's own `allowedEmails`, through the real settings, getAuth and requireStaffApi.
const h = vi.hoisted(() => ({ db: undefined as unknown, cookie: '' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ Cookie: h.cookie }), cookies: async () => ({ set: () => {} }) }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('../config', async (original) => ({ ...(await original<object>()), readAuthConfig: () => config }));

const PAT = { sub: 'p1', name: 'Pat', email: 'pat@example.com', email_verified: true };
let db: Database;

beforeAll(async () => {
  db = await createTestDatabase();
  h.db = db;
});
beforeEach(() => db.delete(madisonAuthUsers));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The settings are read once per process, so each install is a fresh set of modules. */
async function install(company: object) {
  vi.resetModules();
  vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify(company));
  return { ...(await import('../index')), ...(await import('../staff')) };
}

it('lets in who is on the list, and nobody else', async () => {
  const { getAuth, isAllowedEmail, requireStaffApi } = await install({ allowedEmails: ['Pat@Example.com'] });
  const { callback } = await signIn(getAuth(), PAT);
  expect(landingOf(callback)).toEqual({ path: '/', error: null });
  h.cookie = cookieHeader(callback);
  await expect(requireStaffApi()).resolves.toMatchObject({ email: 'pat@example.com' });

  expect(landingOf((await signIn(getAuth(), STAFF)).callback)).toEqual({ path: '/', error: 'not_staff' });
  expect([isAllowedEmail('pat@example.com', {}), isAllowedEmail('ana@acme.example.com', {})]).toEqual([true, false]);
});

it('still needs a verified email', async () => {
  const { getAuth } = await install({ allowedEmails: ['@example.com'] });
  expect(landingOf((await signIn(getAuth(), { ...PAT, email_verified: false })).callback)).toEqual({
    path: '/',
    error: 'email_not_verified',
  });
});

it('ends the access of a person who leaves the list', async () => {
  const before = await install({ allowedEmails: ['@example.com'] });
  h.cookie = cookieHeader((await signIn(before.getAuth(), PAT)).callback);
  await expect(before.requireStaffApi()).resolves.toMatchObject({ email: 'pat@example.com' });
  const after = await install({ allowedEmails: ['sam@example.com'] });
  await expect(after.requireStaffApi()).rejects.toMatchObject({ status: 403 });
});

it.each([
  [PAT, { allowedEmails: [] }],
  [STAFF, { allowedEmails: [] }],
  [PAT, {}],
  [STAFF, {}],
])('lets nobody in with an empty list or none (%o, %o)', async (person, company) => {
  const { getAuth, isAllowedEmail } = await install(company);
  expect(landingOf((await signIn(getAuth(), person)).callback)).toEqual({ path: '/', error: 'not_staff' });
  expect(await db.select().from(madisonAuthUsers)).toEqual([]);
  expect(isAllowedEmail(person.email, {})).toBe(false);
});
