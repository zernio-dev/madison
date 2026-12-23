import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}), liveDatabase: (resolve: () => unknown) => resolve() }));
vi.mock('../config', () => ({ isLocalAuth: () => false, readAuthConfig: () => ({}) }));
vi.mock('../madison-auth', () => ({ createMadisonAuth: () => ({ api: { getSession: h.getSession } }) }));

import { requireStaffApi, workspaceOfRequest } from '../index';

// A made-up staff member at a staff domain of the test company's allowedEmails (packages/core/test-company.ts).
const STAFF_DOMAIN = 'acme.example.com';
const ANA = `ana@${STAFF_DOMAIN}`;
const user = (fields: Record<string, unknown>) => ({ user: { id: 'u1', name: 'Ana', image: null, ...fields } });

beforeEach(() => {
  h.getSession.mockReset();
});

describe('requireStaffApi', () => {
  it('answers 401 to a caller with no session, instead of redirecting', async () => {
    h.getSession.mockResolvedValue(null);
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 401 });
  });

  it('answers 403 to a logged-in caller who is not staff, or whose staff email Zernio has not verified', async () => {
    h.getSession.mockResolvedValue(user({ email: 'pat@gmail.com', emailVerified: true }));
    await expect(requireStaffApi()).rejects.toMatchObject({
      status: 403,
      message: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
    });
    h.getSession.mockResolvedValue(user({ email: ANA, emailVerified: false }));
    await expect(requireStaffApi()).rejects.toMatchObject({ status: 403, message: 'Verify your email in Zernio first' });
  });

  it("hands back verified staff, in Zernio's workspace", async () => {
    h.getSession.mockResolvedValue(user({ email: ANA, emailVerified: true }));
    await expect(requireStaffApi()).resolves.toEqual({ userId: 'u1', email: ANA, name: 'Ana', image: null, workspaceId: 'zernio' });
  });
});

describe('workspaceOfRequest outside a hosted Madison', () => {
  it('names no workspace and reads no session: the install has its one', async () => {
    h.getSession.mockResolvedValue(user({ email: ANA, emailVerified: true }));
    expect(await workspaceOfRequest()).toBeNull();
    expect(h.getSession).not.toHaveBeenCalled();
  });
});
