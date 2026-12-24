// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ host: '127.0.0.1:3000', fetch: vi.fn(), start: vi.fn() }));
vi.mock('@/libs/timed-fetch', () => ({ timedFetch: h.start }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signIn: { social: vi.fn() }, $fetch: h.fetch } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: h.host }), cookies: async () => ({ set: () => {} }) }));

import LandingPage from '../login/page';

const open = async (error?: string) => render(await LandingPage({ searchParams: Promise.resolve(error ? { error } : {}) }));

/** A self-hosted install with these keys in its settings. */
function local(settings: Record<string, string> = {}) {
  for (const [name, value] of Object.entries({
    MADISON_AUTH: 'local',
    ZERNIO_API_KEY: '',
    ZERNIO_STAFF_API_KEY: '',
    ZERNIO_RULES_API_KEY: '',
    ...settings,
  }))
    vi.stubEnv(name, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  h.host = '127.0.0.1:3000';
  h.fetch.mockReset();
  h.start.mockReset();
});

describe('sign-in landing page', () => {
  it('names Madison and offers one way in: the Log in with Zernio button', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Log in to Madison' })).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
    expect(screen.getByText('Only people on this Madison’s list can log in.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says why the last login failed', async () => {
    await open('not_staff');
    expect(screen.getByText('This account is not on this Madison’s list. Log in with another account, or ask its admin.')).toBeTruthy();
  });

  it('says plainly that a session has ended, not that something failed', async () => {
    await open('signed_out');
    expect(screen.getByText('You are logged out. Log in to continue.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers "Log in with Zernio" first in a self-hosted install, and the API key as the small second way', async () => {
    local();
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Log in to Madison' })).toBeTruthy();
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
      'Log in with Zernio',
      'Use an API key',
    ]);
    expect(document.querySelectorAll('input')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Use an API key' }));
    const field = screen.getByLabelText('Zernio API key') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.name).toBe('key');
    expect(screen.getByRole('button', { name: 'Open Madison' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'zernio.com/dashboard/api-keys' }).getAttribute('href')).toBe(
      'https://zernio.com/dashboard/api-keys',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
  });

  it('sends the browser to Zernio, with the address that the server made', async () => {
    local();
    const assign = vi.fn();
    vi.stubGlobal('location', { assign, hash: '' });
    h.start.mockResolvedValue(Response.json({ url: 'https://zernio.test/oauth/authorize?x=1' }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Log in with Zernio' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://zernio.test/oauth/authorize?x=1'));
    expect(h.start.mock.calls[0]![0]).toBe('/api/auth/zernio/start');
    expect(h.start.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ from: 'sign-in' }) });
  });

  it('goes on to the page that the person asked for, and to no other site', async () => {
    local();
    vi.stubGlobal('location', { assign: vi.fn(), hash: '' });
    h.start.mockImplementation(async () => Response.json({ url: 'https://zernio.test/oauth/authorize?x=1' }));
    for (const [asked, sent] of [
      ['/settings?tab=x', { from: 'sign-in', next: '/settings?tab=x' }],
      ['https://other.site', { from: 'sign-in' }],
      ['//other.site', { from: 'sign-in' }],
    ] as const) {
      h.start.mockClear();
      const { unmount } = render(await LandingPage({ searchParams: Promise.resolve({ error: 'signed_out', next: asked }) }));
      fireEvent.click(screen.getByRole('button', { name: 'Log in with Zernio' }));
      await waitFor(() => expect(h.start).toHaveBeenCalledTimes(1));
      expect(JSON.parse(h.start.mock.calls[0]![1].body)).toEqual(sent);
      unmount();
    }
  });

  it('says what went wrong before Zernio, in one place, and the button works again', async () => {
    local();
    h.start.mockResolvedValue(Response.json({ code: 'key_not_checked' }, { status: 503 }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Log in with Zernio' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Madison cannot reach Zernio. Try again in a moment.');
    expect((screen.getByRole('button', { name: 'Log in with Zernio' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says why the person came back, one time', async () => {
    local();
    await open('access_denied');
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      'You did not finish at Zernio. Nothing changed. Try again when you are ready.',
    ]);
  });

  it('asks for the key only when the settings have a key, as before the login', async () => {
    local({ ZERNIO_API_KEY: 'zk_of_the_settings_0123456789' });
    await open('wrong_key');
    expect(screen.queryByRole('button', { name: 'Log in with Zernio' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.getByLabelText('Zernio API key')).toBeTruthy();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain('zk_of_the_settings');
  });

  it('offers no way in at another address than this computer, and says where Madison answers', async () => {
    for (const host of ['madison.example.com', '192.168.1.5:3000']) {
      local({ PORT: '3100' });
      h.host = host;
      const { unmount } = await open('not_local');
      expect(screen.queryAllByRole('button')).toHaveLength(0);
      expect(document.querySelectorAll('input')).toHaveLength(0);
      expect(screen.getByRole('link', { name: 'http://127.0.0.1:3100' }).getAttribute('href')).toBe('http://127.0.0.1:3100');
      unmount();
    }
  });

  it('has no key field on the hosted Madison', async () => {
    await open();
    expect(document.querySelectorAll('input')).toHaveLength(0);
  });
});
