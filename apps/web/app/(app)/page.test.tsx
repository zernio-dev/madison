import { isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: (href: string) => {
    throw new Error(`redirect ${href}`);
  },
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => {
  const requireStaff = vi.fn(async () => ({ email: 'staff@example.com' }));
  return { requireStaff, withStaffWorkspace: async (run: (staff: unknown) => unknown) => run(await requireStaff()) };
});
vi.mock('./MadisonDashboard', () => ({ MadisonDashboard: () => null }));
vi.mock('./MadisonDemo', () => ({ MadisonDemo: () => null }));
vi.mock('./setup/AppNotices', () => ({ AppNotices: () => null }));

import { MadisonDashboard } from './MadisonDashboard';
import MonitoringPage from './page';
import { AppNotices } from './setup/AppNotices';

/** The page Monitoring draws, or where it sends the person. */
const open = async (searchParams: Record<string, string> = {}) => {
  try {
    const page = await MonitoringPage({ searchParams: Promise.resolve(searchParams) });
    if (!isValidElement(page)) throw new Error('no page');
    return page.type;
  } catch (error) {
    const moved = /^redirect (.*)$/.exec((error as Error).message);
    if (moved) return { redirect: moved[1] };
    throw error;
  }
};

afterEach(() => vi.unstubAllEnvs());

// The set-up comes first in withStaffWorkspace, for every page: libs/auth/__tests__/cloud-gate.test.ts.
describe('the homepage', () => {
  it('is the dashboard itself on a Madison with no set-up, and has its notices on the product app', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    expect(await open()).toBe(MadisonDashboard);
    vi.stubEnv('MADISON_AUTH', 'local');
    expect(await open()).toBe(AppNotices);
  });
  it('sends an old link to the page that the view is now', async () => {
    expect(await open({ view: 'chat', conversation: 'abc' })).toEqual({ redirect: '/chat?conversation=abc' });
  });
});
