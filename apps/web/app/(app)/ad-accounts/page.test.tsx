import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  owns: vi.fn(async () => true),
  notFound: vi.fn(() => {
    throw new Error('not found');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: h.notFound }));
vi.mock('@/libs/auth', () => ({
  withStaffWorkspace: async (run: (staff: unknown) => unknown) => run({ name: 'Ana Example', email: 'ana@example.com', image: null }),
}));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: h.owns }));
vi.mock('./AdAccountsView', () => ({ AdAccountsView: () => null }));

import AdAccountsPage from './page';

const canChange = async () => ((await AdAccountsPage()) as ReactElement<{ canChange: boolean }>).props.canChange;

afterEach(() => vi.unstubAllEnvs());

describe('the Ad accounts page', () => {
  it.each([
    ['self-hosted', 'local', ''],
    ['in the cloud', '', 'cloud'],
  ])('is there %s: an owner may change the accounts, and a member reads them', async (_, auth, mode) => {
    vi.stubEnv('MADISON_AUTH', auth);
    vi.stubEnv('MADISON_MODE', mode);
    expect(await canChange()).toBe(true);
    h.owns.mockResolvedValueOnce(false);
    expect(await canChange()).toBe(false);
  });
  it('gives no buttons when the role of the person is not known', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.owns.mockRejectedValueOnce(new Error('no database'));
    expect(await canChange()).toBe(false);
  });
  it('is not there on a Madison with no set-up', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', '');
    await expect(AdAccountsPage()).rejects.toThrow('not found');
  });
});
