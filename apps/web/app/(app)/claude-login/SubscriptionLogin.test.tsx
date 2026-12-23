// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ warning: vi.fn(), dismiss: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast }));

import { SETUP_KEY } from '../setup/use-setup';
import { SUBSCRIPTION_LOOK_MS, SubscriptionLogin } from './SubscriptionLogin';

const API = '/api/claude-login/sign-in';
const LINK = 'https://claude.com/cai/oauth/authorize?code=true&state=made-up&redirect_uri=http%3A%2F%2Flocalhost%3A28471%2Fcallback';
const WAITING = { state: 'waiting', url: LINK, expiresAt: '2026-12-22T15:00:00.000Z' };
const fetchMock = vi.fn<typeof fetch>();
const popup = { opener: {} as unknown, closed: false, close: vi.fn(), location: { replace: vi.fn() } };
const openMock = vi.fn((): unknown => popup);
/** What the server answers next: to a start, to a look, and to the check of the login. */
let started: () => Promise<Response>;
let state: object;
let login: object | null;
let proof: string | null;
/** The answer that has the login command for a terminal. */
let command: () => Response;
/** Whether the port of the login answers this browser. */
let reached: boolean;

const show = (client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(
    <QueryClientProvider client={client}>
      <SubscriptionLogin />
    </QueryClientProvider>,
  );
const calls = (method: string) => fetchMock.mock.calls.filter(([url, init]) => String(url) === API && (init?.method ?? 'GET') === method);
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const look = () => act(() => vi.advanceTimersByTimeAsync(SUBSCRIPTION_LOOK_MS));

beforeEach(() => {
  vi.useFakeTimers();
  started = async () => Response.json({ signIn: WAITING });
  state = WAITING;
  login = { state: 'ok', setup: 'docker', kind: 'login', setting: null };
  proof = 'works';
  command = () => Response.json({ login, command: 'npx @zernio/madison claude-login' });
  reached = true;
  popup.opener = {};
  toast.warning.mockReset();
  toast.dismiss.mockReset();
  popup.close.mockReset();
  popup.location.replace.mockReset();
  openMock.mockReset().mockImplementation(() => popup);
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    if (String(url) === '/api/claude-login?prove=1') return Response.json({ login, command: null, proof });
    if (String(url) === '/api/claude-login?of=claude') return command();
    if (String(url) === 'http://localhost:28471') {
      if (!reached) throw new TypeError('Failed to fetch');
      return new Response(null, { status: 404 });
    }
    if (init?.method === 'POST') return started();
    if (init?.method === 'DELETE') return Response.json({ signIn: { state: 'idle' } });
    return Response.json({ signIn: state });
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('open', openMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the login with a Claude subscription', () => {
  it('opens the window at the press, sends it to Anthropic, and goes on by itself after the login', async () => {
    let answer: (response: Response) => void = () => undefined;
    started = () => new Promise((resolve) => (answer = resolve));
    show();
    await press('Use your Claude subscription');
    // Before the server answered: a browser blocks a window that opens later.
    expect(openMock).toHaveBeenCalledOnce();
    expect(popup.opener).toBeNull();
    expect(popup.location.replace).not.toHaveBeenCalled();
    await act(async () => answer(Response.json({ signIn: WAITING })));
    expect(popup.location.replace).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(screen.getByRole('status').textContent).toBe('Log in to Claude Code on Anthropic’s page.');

    await look();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    state = { state: 'signed_in' };
    await look();
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/claude-login?prove=1' && init?.method === 'POST')).toBe(true);
    expect(screen.getByRole('button', { name: 'Use your Claude subscription' })).toBeTruthy();
    const asked = fetchMock.mock.calls.length;
    await look();
    expect(fetchMock.mock.calls).toHaveLength(asked);
    expect(calls('DELETE')).toHaveLength(0);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('goes on with a login that counts, and says so when Claude gave no clear answer', async () => {
    proof = 'unclear';
    show();
    await press('Use your Claude subscription');
    state = { state: 'signed_in' };
    await look();
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'You are logged in, but Madison could not check the login with Claude.',
      expect.objectContaining({ id: 'claude-login-not-checked', duration: Infinity }),
    );
    expect(screen.getByRole('button', { name: 'Use your Claude subscription' })).toBeTruthy();
    // The next login works: the notice is not true any more.
    toast.dismiss.mockReset();
    proof = 'works';
    state = WAITING;
    await press('Use your Claude subscription');
    expect(toast.dismiss).not.toHaveBeenCalled();
    state = { state: 'signed_in' };
    await look();
    expect(toast.dismiss).toHaveBeenCalledExactlyOnceWith('claude-login-not-checked');
    expect(toast.warning).toHaveBeenCalledOnce();
  });

  it('says it also when the page goes on, and takes the button away, before everything is read again', async () => {
    proof = 'unclear';
    const client = new QueryClient();
    let page: ReturnType<typeof show> | undefined;
    vi.spyOn(client, 'invalidateQueries').mockImplementation(async (filters) => {
      if (filters?.queryKey === SETUP_KEY) page?.unmount();
    });
    page = show(client);
    await press('Use your Claude subscription');
    state = { state: 'signed_in' };
    await look();
    expect(screen.queryByRole('button')).toBeNull();
    expect(toast.warning).toHaveBeenCalledOnce();
  });

  it('has a link to the page when the browser blocks the window', async () => {
    openMock.mockImplementation(() => null);
    show();
    await press('Use your Claude subscription');
    expect(screen.getByRole('status').textContent).toBe('Your browser blocked the window. Open it here:');
    const link = screen.getByRole('link', { name: 'Open Anthropic’s login' }) as HTMLAnchorElement;
    expect([link.href, link.target, link.rel]).toEqual([LINK, '_blank', 'noopener noreferrer']);
  });

  it.each([
    ['refused', 'The login was refused at Anthropic.'],
    ['expired', 'The time for the login is over.'],
    ['ended', 'The login did not finish.'],
  ])('says in one line that the login was %s, and tries again', async (reason, line) => {
    show();
    await press('Use your Claude subscription');
    state = { state: 'failed', reason };
    await look();
    expect(screen.getByText(line)).toBeTruthy();
    state = WAITING;
    await press('Try again');
    expect(calls('POST')).toHaveLength(2);
    expect(openMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('closes the window when the login does not start, with the words of the server', async () => {
    started = async () => Response.json({ error: 'The Claude login does not run in this Madison now.' }, { status: 503 });
    show();
    await press('Use your Claude subscription');
    expect(popup.close).toHaveBeenCalledOnce();
    expect(screen.getByText(/The Claude login does not run in this Madison now\./)).toBeTruthy();
    started = async () => Response.json({ signIn: { state: 'failed', reason: 'missing' } });
    await press('Try again');
    expect(popup.close).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Claude Code is not installed in this Madison yet.')).toBeTruthy();
  });

  it('ends at once in a tunnel to another computer, where Anthropic could not send the browser back', async () => {
    reached = false;
    show();
    await press('Use your Claude subscription');
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalledOnce();
    expect(calls('DELETE')).toHaveLength(1);
    expect(
      screen.getByText(
        'This login works only in a browser on the computer that runs Madison. In a terminal on that computer, run npx @zernio/madison claude-login in Madison’s folder, or use an Anthropic API key.',
      ),
    ).toBeTruthy();
    // With no answer about the command, the key is still a way in.
    command = () => Response.json({ error: 'no' }, { status: 500 });
    await press('Try again');
    expect(
      screen.getByText('This login works only in a browser on the computer that runs Madison. Use an Anthropic API key.'),
    ).toBeTruthy();
  });

  it('with no clear answer from Claude, says that the check failed, and checks again with no new login', async () => {
    login = { state: 'needed', setup: 'docker', kind: 'login', setting: null };
    proof = 'unclear';
    show();
    await press('Use your Claude subscription');
    state = { state: 'signed_in' };
    await look();
    expect(screen.getByText('You are logged in, but Madison could not check the login with Claude.')).toBeTruthy();
    login = { state: 'ok', setup: 'docker', kind: 'login', setting: null };
    await press('Try again');
    expect(calls('POST')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Use your Claude subscription' })).toBeTruthy();
  });

  it('with no word of Claude Code about the login, checks once more, and only then asks for a new login', async () => {
    login = { state: 'unknown', setup: 'docker', kind: null, setting: null };
    proof = null;
    show();
    await press('Use your Claude subscription');
    state = { state: 'signed_in' };
    await look();
    expect(screen.getByText('You are logged in, but Madison could not check the login with Claude.')).toBeTruthy();
    await press('Try again');
    expect(screen.getByText('The login did not finish.')).toBeTruthy();
    expect(calls('POST')).toHaveLength(1);
    await press('Try again');
    expect(calls('POST')).toHaveLength(2);
  });

  it('says so when Claude does not accept the new login', async () => {
    login = { state: 'needed', setup: 'docker', kind: 'login', setting: null };
    proof = 'refused';
    show();
    await press('Use your Claude subscription');
    state = { state: 'signed_in' };
    await look();
    expect(screen.getByText('Claude does not accept this login. Your plan must include Claude Code.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('goes on after a look that failed', async () => {
    show();
    await press('Use your Claude subscription');
    const answers = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError('offline');
    });
    await look();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    fetchMock.mockImplementation(answers);
    state = { state: 'failed', reason: 'expired' };
    await look();
    expect(screen.getByText('The time for the login is over.')).toBeTruthy();
  });

  it('stops the login at Cancel, and when the person leaves the page or closes it', async () => {
    const { unmount } = show();
    await press('Use your Claude subscription');
    await press('Cancel');
    expect(calls('DELETE')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Use your Claude subscription' })).toBeTruthy();

    await press('Use your Claude subscription');
    window.dispatchEvent(new Event('pagehide'));
    expect(calls('DELETE')).toHaveLength(2);
    expect(calls('DELETE')[1]![1]?.keepalive).toBe(true);
    unmount();
    expect(calls('DELETE')).toHaveLength(3);
  });

  it('stops nothing when it leaves with no login open', () => {
    show().unmount();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
