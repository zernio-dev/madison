import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ offer: vi.fn(), unfinished: vi.fn() }));
vi.mock('@/libs/join', () => ({ joinOffer: h.offer }));
vi.mock('@/libs/auth', () => ({ unfinishedDeleteOfRequest: h.unfinished }));
vi.mock('@/libs/auth/config', () => ({ isCloudAuth: () => true }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('404');
  },
}));

import JoinPage from './page';

const open = (search: { invite?: string; next?: string } = {}) => JoinPage({ searchParams: Promise.resolve(search) });

beforeEach(() => {
  h.unfinished.mockReset().mockResolvedValue(null);
  h.offer.mockReset().mockResolvedValue({ person: { recent: true }, invites: [], own: null, hasWorkspace: true });
});

describe('/join, where every login of a hosted Madison lands', () => {
  it('opens the page that the person asked for before the login, else the first page', async () => {
    await expect(open()).rejects.toThrow(/^redirect \/$/);
    await expect(open({ next: '/settings?tab=x' })).rejects.toThrow(/^redirect \/settings\?tab=x$/);
  });

  it.each(['https://other.site', '//other.site', '/app//other.site', '/join', '/api/workspace/export'])('never opens %s', async (next) => {
    await expect(open({ next })).rejects.toThrow(/^redirect \/$/);
  });

  it('gives the choice of an invite the page that was asked for, but not the set-up, which is of a workspace of their own', async () => {
    h.offer.mockResolvedValue({
      person: { recent: true, email: 'pam@example.org' },
      invites: [{ id: 'i' }],
      own: null,
      hasWorkspace: false,
    });
    const choice = async (next?: string) =>
      ((await open({ next })) as unknown as { props: { children: { props: { next: string | null } } } }).props.children.props.next;
    expect(await choice('/settings?tab=x')).toBe('/settings?tab=x');
    expect(await choice('/setup')).toBeNull();
    expect(await choice('/setup?welcome=new')).toBeNull();
    expect(await choice('//other.site')).toBeNull();
    expect(await choice()).toBeNull();
  });

  it('sends a person whose session has ended to the login, and keeps the page', async () => {
    h.offer.mockResolvedValue(null);
    await expect(open({ next: '/settings' })).rejects.toThrow('redirect /?error=signed_out&next=%2Fsettings');
  });
});
