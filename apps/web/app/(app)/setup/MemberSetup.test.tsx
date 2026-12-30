// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ router: { refresh: vi.fn(), replace: vi.fn() }, getJson: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('../paged-list', async (original) => ({ ...(await original<object>()), getJson: h.getJson }));

import { MemberSetup } from './MemberSetup';

const member = (userId: string, name: string, role: 'owner' | 'member') => ({ userId, name, email: `${userId}@example.com`, role });
const people = { you: 'member', me: 'nina', members: [member('omar', 'Omar', 'owner'), member('nina', 'Nina', 'member')], invites: [] };

const page = (waits: boolean, asked: string | null = null) => (
  <QueryClientProvider client={client}>
    <MemberSetup waits={waits} asked={asked} />
  </QueryClientProvider>
);
let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  h.router.refresh.mockReset();
  h.router.replace.mockReset();
  h.getJson.mockReset().mockImplementation(async (path: string) => {
    if (path === '/api/workspace/members') return people;
    throw new Error('not here');
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

describe('the set-up page of a member', () => {
  it('says who must finish it, asks again by itself, and opens the page asked for after that', async () => {
    const { rerender } = render(page(true, '/rules'));
    expect(await screen.findByText('Omar (omar@example.com) must finish the set-up first.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(h.router.refresh).toHaveBeenCalledTimes(2);
    expect(h.router.replace).not.toHaveBeenCalled();

    rerender(page(false, '/rules'));
    expect(h.router.replace).toHaveBeenCalledExactlyOnceWith('/rules');
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(h.router.refresh).toHaveBeenCalledTimes(2);
  });

  it('names an owner of the workspace when the members cannot be read', async () => {
    h.getJson.mockRejectedValue(new Error('offline'));
    render(page(true));
    expect(await screen.findByText('The owner of this workspace must finish the set-up first.')).toBeTruthy();
  });

  it.each([
    ['may only read', false, 1],
    ['may change ads', true, 0],
  ])('says once what a login that %s cannot do, and who allows it, with no button for it', async (_name, mayWrite, times) => {
    const none = { state: 'none' };
    h.getJson.mockImplementation(async (path: string) =>
      path === '/api/workspace/members'
        ? people
        : {
            keys: { zernio: none, anthropic: none, openai: none, gemini: none },
            model: { provider: 'claude', model: null },
            canStore: true,
            canChange: false,
            zernioLogin: { state: 'connected', workspaceName: 'Acme', mayWrite, connectedBy: 'omar' },
          },
    );
    render(page(false));
    expect(await screen.findByText('Zernio')).toBeTruthy();
    const said = 'Madison can see your ads, but can’t create alerts or change anything. Ask the owner of the workspace to allow it.';
    expect(screen.queryAllByText(said)).toHaveLength(times);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('stays, with the way into the app, when the app is open', async () => {
    render(page(false));
    expect(await screen.findByRole('link', { name: 'Open Monitoring' })).toBeTruthy();
    expect(h.router.replace).not.toHaveBeenCalled();
  });
});
