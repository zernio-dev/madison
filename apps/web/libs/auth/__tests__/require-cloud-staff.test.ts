import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonAuthAccounts, madisonAuthUsers } from '@madison/core/db';

import { createTestDatabase } from './sign-in-harness';

const state = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name: string; emailVerified: boolean } },
  sessionReads: 0,
  db: null as unknown,
}));

vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => state.db }));
vi.mock('../index', () => ({
  getAuth: () => ({
    api: {
      getSession: async () => {
        state.sessionReads++;
        return state.session;
      },
    },
  }),
}));

const { requireCloudStaff } = await import('../cloud-staff');

const ana = { id: 'u1', email: 'ana@example.com', name: 'Ana', emailVerified: true };
const NOW = new Date();
const times = { createdAt: NOW, updatedAt: NOW };
const idTokenOf = (email: string) =>
  `head.${Buffer.from(JSON.stringify({ sub: 'g-ana', email, email_verified: true })).toString('base64url')}.sig`;
let db: Database;

beforeAll(async () => {
  db = await createTestDatabase();
  state.db = db;
});

beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  await db.insert(madisonAuthUsers).values([
    { ...ana, ...times },
    { id: 'u2', email: 'eve@example.com', name: 'Eve', emailVerified: true, ...times },
  ]);
  await db.insert(madisonAuthAccounts).values([
    { id: 'a1', userId: 'u1', providerId: 'google', accountId: 'g-ana', idToken: idTokenOf('ana@example.com'), ...times },
    { id: 'a2', userId: 'u2', providerId: 'google', accountId: 'g-eve', idToken: idTokenOf('eve@example.com'), ...times },
  ]);
  state.session = { user: ana };
  state.sessionReads = 0;
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_STAFF_EMAILS', 'ana@example.com');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('requireCloudStaff', () => {
  it('gives the staff member whose Google account has an address on the list', async () => {
    await expect(requireCloudStaff()).resolves.toEqual({ userId: 'u1', email: 'ana@example.com', name: 'Ana' });
  });

  it('is a 404 on a self-hosted install, before any session read', async () => {
    vi.stubEnv('MADISON_MODE', '');
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.stubEnv('MADISON_AUTH', 'local');
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(state.sessionReads).toBe(0);
  });

  it('is a 404 logged out, and for a person whose Google address is not on the list', async () => {
    state.session = null;
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    state.session = { user: { ...ana, id: 'u2' } };
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    state.session = { user: ana };
    vi.stubEnv('MADISON_STAFF_EMAILS', '@example.com');
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('takes a Zernio login beside it only when its id is on the list of staff', async () => {
    const accountId = 'a'.repeat(24);
    await db.insert(madisonAuthAccounts).values({ id: 'a3', userId: 'u1', providerId: 'zernio', accountId, ...times });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(warned).toHaveBeenCalledExactlyOnceWith(expect.any(String), `zernio ${accountId}`);
    // Somebody who is no staff at all leaves no line.
    state.session = { user: { ...ana, id: 'u2' } };
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
    state.session = { user: ana };
    vi.stubEnv('MADISON_STAFF_ZERNIO_IDS', accountId);
    await expect(requireCloudStaff()).resolves.toMatchObject({ userId: 'u1' });
  });

  it('names a Google account in the log by its id, never by its address or token', async () => {
    const accountId = 'a'.repeat(24);
    await db.insert(madisonAuthAccounts).values({ id: 'a3', userId: 'u1', providerId: 'zernio', accountId, ...times });
    vi.stubEnv('MADISON_STAFF_EMAILS', '-');
    vi.stubEnv('MADISON_STAFF_ZERNIO_IDS', accountId);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(requireCloudStaff()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(warned.mock.calls).toEqual([[expect.any(String), 'google g-ana']]);
    warned.mockRestore();
  });
});
