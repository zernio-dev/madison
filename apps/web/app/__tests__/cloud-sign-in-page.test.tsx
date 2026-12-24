// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  social: vi.fn(),
  workspace: null as string | null,
  person: null as { id: string } | null,
  googleOnly: vi.fn(async () => 0),
  headers: {} as Record<string, string>,
}));
vi.mock('@madison/core/db/client', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/cloud/zernio-join', () => ({ countGoogleOnly: h.googleOnly }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signIn: { social: h.social } } }));
vi.mock('@/libs/auth', () => ({ workspaceOfRequest: async () => h.workspace, personOfRequest: async () => h.person }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(h.headers) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));

import * as signInErrors from '@/libs/auth/sign-in-errors';

import LandingPage from '../login/page';
import WaitlistPage from '../waitlist/page';

const CLOUD = {
  MADISON_MODE: 'cloud',
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  TURNSTILE_SECRET_KEY: 'turnstile-secret',
  TURNSTILE_SITE_KEY: 'site-key-1',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'https://app.example.org',
};

/** Cloudflare's widget: it calls back with a token at once. */
const turnstile = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };

beforeEach(() => {
  for (const [name, value] of Object.entries(CLOUD)) vi.stubEnv(name, value);
  h.social.mockReset();
  h.workspace = null;
  h.person = null;
  h.headers = {};
  h.googleOnly.mockReset().mockResolvedValue(0);
  turnstile.render.mockReset().mockImplementation((_element: HTMLElement, options: { callback: (token: string) => void }) => {
    options.callback('token-1');
    return 'widget-1';
  });
  turnstile.reset.mockReset();
  window.turnstile = turnstile;
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete window.turnstile;
});

const open = async (error?: string) => render(await LandingPage({ searchParams: Promise.resolve(error ? { error } : {}) }));

describe('the login page of a hosted Madison', () => {
  it('offers Continue with Google behind Turnstile, with the public site key only', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Log in to Madison' })).toBeTruthy();
    expect(screen.getByText(/^By logging in you accept Zernio's/)).toBeTruthy();
    // Madison's terms and privacy policy are Zernio's.
    expect(screen.getByRole('link', { name: 'Terms of Service' }).getAttribute('href')).toBe('https://zernio.com/tos');
    expect(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('https://zernio.com/privacy-policy');
    expect(screen.queryByText(/Log in with Zernio/)).toBeNull();
    expect(document.querySelectorAll('input')).toHaveLength(0);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    expect(turnstile.render.mock.calls[0]![1]).toMatchObject({ sitekey: 'site-key-1', action: 'sign-in' });
    expect(document.body.innerHTML).not.toContain('turnstile-secret');
    expect(document.body.innerHTML).not.toContain('google-secret');
  });

  it('sends the Turnstile token with the start of the login, and opens the set-up for a new person', async () => {
    h.social.mockResolvedValue({ error: null });
    await open();
    const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(h.social).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: '/join',
      newUserCallbackURL: '/setup',
      errorCallbackURL: '/',
      fetchOptions: { headers: { 'x-captcha-response': 'token-1' } },
    });
  });

  it('goes on to the page that the person asked for, over /join, and to no other site', async () => {
    h.social.mockResolvedValue({ error: null });
    for (const [asked, over] of [
      ['/settings?tab=x', '?next=%2Fsettings%3Ftab%3Dx'],
      ['//other.site', ''],
    ] as const) {
      // A new person gets the set-up first, which opens that page after its last step.
      h.social.mockClear();
      const { unmount } = render(await LandingPage({ searchParams: Promise.resolve({ error: 'signed_out', next: asked }) }));
      const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      await act(async () => fireEvent.click(button));
      expect(h.social.mock.calls[0]![0]).toMatchObject({
        callbackURL: `/join${over}`,
        newUserCallbackURL: `/setup${over}`,
        errorCallbackURL: `/${over}`,
      });
      unmount();
    }
  });

  it('says nothing of a login in a first set-up, also when the address that the person opened does', async () => {
    h.social.mockResolvedValue({ error: null });
    for (const [asked, first] of [
      ['/setup?zernio=other-workspace', '/setup'],
      ['/setup?next=%2Frules&zernio=not-saved', '/setup?next=%2Frules'],
      ['/?error=login_refused', '/setup'],
      ['/chat?connect=x&error=y&tab=a', '/setup?next=%2Fchat%3Ftab%3Da'],
    ]) {
      h.social.mockClear();
      const { unmount } = render(await LandingPage({ searchParams: Promise.resolve({ error: 'signed_out', next: asked }) }));
      const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      await act(async () => fireEvent.click(button));
      expect(h.social.mock.calls[0]![0].newUserCallbackURL).toBe(first);
      unmount();
    }
  });

  it('goes on to the page of an old link at / after the login, which the gate names', async () => {
    h.social.mockResolvedValue({ error: null });
    h.headers = { 'x-madison-page': '/?view=chat' };
    render(await LandingPage({ searchParams: Promise.resolve({ view: 'chat' } as never) }));
    const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(h.social.mock.calls[0]![0]).toMatchObject({ callbackURL: '/join?next=%2F%3Fview%3Dchat' });
  });

  it('says nothing of a failed login on the way back from an ad platform, and goes on to that page after the login', async () => {
    h.social.mockResolvedValue({ error: null });
    const message = signInErrors.cloudSignInErrorMessage('access_denied', { zernio: false })!;
    const { unmount } = await open('access_denied');
    expect(screen.getByText(message)).toBeTruthy();
    unmount();

    h.headers = { 'x-madison-page': '/?connect=s1&error=access_denied' };
    const back = render(await LandingPage({ searchParams: Promise.resolve({ connect: 's1', error: 'access_denied' }) }));
    expect(screen.queryByText(message)).toBeNull();
    const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(h.social.mock.calls[0]![0]).toMatchObject({ callbackURL: '/join?next=%2F%3Fconnect%3Ds1%26error%3Daccess_denied' });
    back.unmount();

    // `start` is not of the login either: nothing begins by itself.
    h.social.mockClear();
    render(await LandingPage({ searchParams: Promise.resolve({ connect: 's1', start: 'google' }) }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement).disabled).toBe(false));
    expect(h.social).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', () => Promise.resolve({ error: { status: 500 } }), /^Madison could not start the login\. Reload this page/],
    ['too many tries', () => Promise.resolve({ error: { status: 429 } }), /^Too many tries\. Wait a minute/],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), /^Madison could not start the login\. Reload this page/],
  ])('a login that does not start says so, and the button does not stay busy: %s', async (_name, answer, text) => {
    h.social.mockImplementation(answer);
    await open();
    const button = screen.getByRole('button', { name: 'Continue with Google' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(screen.getByRole('alert').textContent).toMatch(text);
    expect(button.getAttribute('aria-busy')).toBe('false');
  });

  it('asks for a new check when Turnstile did not pass', async () => {
    h.social.mockResolvedValue({ error: { code: 'VERIFICATION_FAILED', status: 403 } });
    await open();
    const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(async () => fireEvent.click(button));
    expect(screen.getByText('The check that you are a person did not pass. Try again.')).toBeTruthy();
    expect(turnstile.reset).toHaveBeenCalledWith('widget-1');
    expect(button.disabled).toBe(true);
  });

  it.each([
    ['disposable_email', 'Madison does not take disposable email addresses. Log in with your work or personal Google account.'],
    ['workspace_used', 'This account has no new workspace today. Try again tomorrow, or ask the owner of a workspace to invite you.'],
    [
      'workspace_suspended',
      'The workspace of this account was suspended, so it gets no new one. The owner of a workspace can still invite you.',
    ],
    ['some_new_code', 'The login was not finished. Try again.'],
    ['sign_in_ours', 'The login worked, but Madison could not finish it. This is on our side. Try again in a minute.'],
    ['zernio_not_finished', 'Zernio did not finish the login. Try again in a minute.'],
  ])('says why the login with %s failed', async (code, text) => {
    await open(code);
    expect(screen.getByText(text)).toBeTruthy();
  });

  describe('when the check that the person is one does not come', () => {
    const BLOCKED = /^The check that you are a person does not load\./;
    const google = () => screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
    afterEach(() => vi.useRealTimers());

    it('says so after a while, and "Try again" loads the check again', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      turnstile.render.mockReturnValueOnce('widget-0');
      await open();
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(screen.queryByText(BLOCKED)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(screen.getByText(BLOCKED)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Contact support' })).toBeTruthy();
      expect(google().disabled).toBe(true);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(turnstile.remove).toHaveBeenCalledWith('widget-0');
      expect(turnstile.render).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(BLOCKED)).toBeNull();
      expect(google().disabled).toBe(false);
      // The check has passed: nothing is late any more.
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.queryByText(BLOCKED)).toBeNull();
    });

    it('waits without an end for a person whom the check asks to click', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      turnstile.render.mockImplementationOnce((_element: HTMLElement, options: Record<string, () => void>) => {
        options['before-interactive-callback']!();
        return 'widget-0';
      });
      await open();
      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(screen.queryByText(BLOCKED)).toBeNull();
    });

    it('says it at once when the script is blocked, and asks for the script again', async () => {
      delete window.turnstile;
      await open();
      const script = () => document.head.querySelector<HTMLScriptElement>('script[src^="https://challenges.cloudflare.com"]:last-of-type')!;
      await act(async () => script().dispatchEvent(new Event('error')));
      expect(screen.getByText(BLOCKED)).toBeTruthy();
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
      window.turnstile = turnstile;
      await act(async () => script().dispatchEvent(new Event('load')));
      await waitFor(() => expect(google().disabled).toBe(false));
    });
  });

  describe('with an invite link', () => {
    const TOKEN = 'a'.repeat(43);
    const INVITED = 'You are invited to a workspace. Log in with the Google account of the address the invite was sent to.';
    const openInvite = async (search: { invite: string; error?: string }) =>
      render(await LandingPage({ searchParams: Promise.resolve(search) }));
    const click = async () => {
      h.social.mockResolvedValue({ error: null });
      const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      await act(async () => fireEvent.click(button));
    };

    it('sends the invite, opens the page that asks, and comes back to the invite on a refusal', async () => {
      await openInvite({ invite: TOKEN });
      expect(screen.getByText(INVITED)).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Log in without the invite' })).toBeNull();
      await click();
      expect(h.social).toHaveBeenCalledWith({
        provider: 'google',
        callbackURL: `/join?invite=${TOKEN}`,
        newUserCallbackURL: `/join?invite=${TOKEN}`,
        errorCallbackURL: `/?invite=${TOKEN}`,
        additionalData: { invite: TOKEN },
        fetchOptions: { headers: { 'x-captcha-response': 'token-1' } },
      });
    });

    it('keeps the invite after another Google account was refused, beside the reason and a way out', async () => {
      await openInvite({ invite: TOKEN, error: 'invite_other_email' });
      expect(screen.getByText(/^You are invited to a workspace\./)).toBeTruthy();
      expect(
        screen.getByText('This invite is for another email address. Log in with the Google account of the address it was sent to.'),
      ).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Log in without the invite' }).getAttribute('href')).toBe('/');
      await click();
      expect(h.social.mock.calls[0]![0]).toMatchObject({ additionalData: { invite: TOKEN } });
    });

    it.each(['invite_not_valid'])('drops the invite after %s: the next try is a plain login', async (error) => {
      await openInvite({ invite: TOKEN, error });
      expect(screen.queryByText(INVITED)).toBeNull();
      await click();
      expect(h.social.mock.calls[0]![0]).toMatchObject({ newUserCallbackURL: '/setup', errorCallbackURL: '/' });
      expect(h.social.mock.calls[0]![0]).not.toHaveProperty('additionalData');
    });

    it('ignores an invite that is not a token', async () => {
      await openInvite({ invite: 'not-a-token' });
      expect(screen.queryByText(INVITED)).toBeNull();
    });
  });

  describe('started from the landing (?start=google)', () => {
    const openStart = async (search: Record<string, string>) =>
      render(await LandingPage({ searchParams: Promise.resolve({ start: 'google', ...search }) }));
    const SENT = {
      provider: 'google',
      callbackURL: '/join',
      newUserCallbackURL: '/setup',
      errorCallbackURL: '/',
      fetchOptions: { headers: { 'x-captcha-response': 'token-1' } },
    };

    it('starts the Google login by itself once Turnstile passes, with its token, and says so', async () => {
      h.social.mockReturnValue(new Promise(() => {}));
      await openStart({});
      await waitFor(() => expect(h.social).toHaveBeenCalledTimes(1));
      expect(h.social).toHaveBeenCalledWith(SENT);
      // The call goes out before React draws the line: wait for it.
      expect((await screen.findByRole('status')).textContent).toBe('Taking you to Google…');
    });

    it('starts nothing without a Turnstile token: a check that waits for the person waits', async () => {
      turnstile.render.mockReset().mockReturnValue('widget-1');
      await openStart({});
      await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
      expect(h.social).not.toHaveBeenCalled();
      expect((screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('tries once by itself: after a failure the button is the way', async () => {
      h.social.mockResolvedValue({ error: { code: 'VERIFICATION_FAILED', status: 403 } });
      // A new token after the reset, as Cloudflare gives one.
      turnstile.reset.mockImplementation(() => turnstile.render.mock.calls[0]![1].callback('token-2'));
      await openStart({});
      await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
      expect(h.social).toHaveBeenCalledTimes(1);
      const button = screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      h.social.mockResolvedValue({ error: null });
      await act(async () => fireEvent.click(button));
      expect(h.social).toHaveBeenCalledTimes(2);
      expect(h.social.mock.calls[1]![0]).toMatchObject({ fetchOptions: { headers: { 'x-captcha-response': 'token-2' } } });
    });

    it('starts nothing by itself with an invite: the person reads who invited them, and the button carries it', async () => {
      h.social.mockReturnValue(new Promise(() => {}));
      const TOKEN = 'b'.repeat(43);
      await openStart({ invite: TOKEN });
      const button = screen.getByRole<HTMLButtonElement>('button', { name: /Google/ });
      await waitFor(() => expect(button.disabled).toBe(false));
      expect(h.social).not.toHaveBeenCalled();
      await act(async () => fireEvent.click(button));
      expect(h.social.mock.calls[0]![0]).toMatchObject({ additionalData: { invite: TOKEN }, errorCallbackURL: `/?invite=${TOKEN}` });
    });

    it('opens the app for a member who is logged in, but shows the login to a person who brings an invite', async () => {
      h.workspace = 'w1';
      await expect(openStart({})).rejects.toThrow(/^redirect \/$/);
      await openStart({ invite: 'c'.repeat(43) });
      expect(screen.getByText(/^You are invited to a workspace\./)).toBeTruthy();
      expect(h.social).not.toHaveBeenCalled();
    });

    it('starts nothing after a refusal, and not without ?start=google', async () => {
      await openStart({ error: 'disposable_email' });
      await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
      expect(h.social).not.toHaveBeenCalled();
      await open();
      await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(2));
      expect(h.social).not.toHaveBeenCalled();
    });
  });

  describe('the address of a login that ended already, opened again (state_mismatch)', () => {
    const NO_LONGER = /^This login cannot be used any more, or it began in another browser\./;
    const openAgain = async (search: Record<string, string> = {}) =>
      render(await LandingPage({ searchParams: Promise.resolve({ error: 'state_mismatch', ...search }) }));

    it('opens the app for a person who is logged in, at the page that they asked for', async () => {
      h.workspace = 'w1';
      await expect(openAgain()).rejects.toThrow(/^redirect \/$/);
      await expect(openAgain({ next: '/rules' })).rejects.toThrow(/^redirect \/rules$/);
      await expect(openAgain({ next: 'https://evil.example/' })).rejects.toThrow(/^redirect \/$/);
    });

    it('says why to a person with no session, or with one that has no workspace', async () => {
      await openAgain();
      expect(screen.getByText(NO_LONGER)).toBeTruthy();
    });

    it('says why to a person with an invite', async () => {
      h.workspace = 'w1';
      for (const invite of ['c'.repeat(43), 'no-token']) {
        await openAgain({ invite });
        expect(screen.getByText(NO_LONGER)).toBeTruthy();
        // The page has the invite: nobody opens its link again.
        expect(screen.queryByText(/open it again first/) === null).toBe(invite !== 'no-token');
        cleanup();
      }
    });

    it('goes where the login leads after a join with Google that is done, also with an invite and with no workspace', async () => {
      h.person = { id: 'u1' };
      const invite = 'c'.repeat(43);
      await expect(openAgain({ error: 'join_again', next: '/rules' })).rejects.toThrow(/^redirect \/join\?next=%2Frules$/);
      await expect(openAgain({ error: 'join_again', invite })).rejects.toThrow(`redirect /join?invite=${invite}`);
    });

    it('is, with the one of a join, the only refusal that a session goes past: the others stay on the page, so that no page sends the person in a circle', async () => {
      h.workspace = 'w1';
      h.person = { id: 'u1' };
      const codes = Object.values(signInErrors).filter(
        (value) => typeof value === 'string' && /^[a-z]+(_[a-z]+)*$/.test(value),
      ) as string[];
      expect(codes).toEqual(expect.arrayContaining(['no_workspace', 'signed_out', 'access_denied', 'sign_in_failed', 'state_mismatch']));
      for (const code of [...codes, 'internal_server_error', 'account_not_linked', 'made_up']) {
        // The waitlist has a page of its own.
        if (code === 'state_mismatch' || code === 'join_again' || code === 'waitlisted') continue;
        await open(code);
        expect(screen.getByRole('heading', { level: 1, name: 'Log in to Madison' })).toBeTruthy();
        cleanup();
      }
    });
  });

  it('opens the waitlist page for a person on the waitlist', async () => {
    await expect(open('waitlisted')).rejects.toThrow('redirect /waitlist');
  });
});

describe('the waitlist page', () => {
  it('says plainly that no workspace is free now, with no date, and names the invite link', () => {
    render(WaitlistPage());
    expect(screen.getByRole('heading', { level: 1, name: 'You are on the waitlist' })).toBeTruthy();
    expect(screen.getByText(/Log in again later to make your workspace/)).toBeTruthy();
    // An invite waits at a login only for some people: its link works for each.
    expect(screen.getByText(/open the link of the invite, and you can join at once\./)).toBeTruthy();
    expect(screen.queryByText(/00:00 UTC/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to login' }).getAttribute('href')).toBe('/');
  });

  it('does not exist outside a hosted Madison', () => {
    vi.stubEnv('MADISON_MODE', '');
    expect(() => WaitlistPage()).toThrow('not found');
  });

  describe('with Zernio (MADISON_SIGN_IN)', () => {
    const ZERNIO_CLIENT = { ZERNIO_LOGIN_CLIENT_ID: 'cloud-client', ZERNIO_LOGIN_CLIENT_SECRET: 'cloud-secret' };
    const at = async (mode: string, search: Record<string, string> = {}, client: Record<string, string> = ZERNIO_CLIENT) => {
      vi.stubEnv('MADISON_SIGN_IN', mode);
      for (const [name, value] of Object.entries(client)) vi.stubEnv(name, value);
      return render(await LandingPage({ searchParams: Promise.resolve(search) }));
    };
    const buttons = () => screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);

    it.each([
      ['google', ['Continue with Google']],
      ['', ['Continue with Google']],
      ['both', ['Log in with Zernio', 'Continue with Google']],
      ['zernio', ['Log in with Zernio']],
    ])('shows the ways in of "%s"', async (mode, expected) => {
      await at(mode);
      expect(buttons()).toEqual(expected);
      expect(document.body.innerHTML).not.toContain('cloud-secret');
    });

    it('zernio: has a small line for the people who signed up with Google, while there is one', async () => {
      h.googleOnly.mockResolvedValue(2);
      h.social.mockResolvedValue({ error: null });
      await at('zernio');
      expect(screen.getByText(/^Signed up with Google before\?/)).toBeTruthy();
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Log in with Google' }).disabled).toBe(false));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Log in with Google' })));
      expect(h.social.mock.calls[0]![0]).toMatchObject({ provider: 'google' });
      expect(h.social.mock.calls[0]![0]).not.toHaveProperty('additionalData');
      cleanup();
      h.googleOnly.mockRejectedValue(new Error('no database'));
      await at('zernio');
      expect(buttons()).toEqual(['Log in with Zernio']);
    });

    it.each(['both', 'zernio'])(
      '%s: asks for one login with Google when the address uses Madison already, and keeps the invite',
      async (mode) => {
        h.googleOnly.mockResolvedValue(1);
        h.social.mockResolvedValue({ error: null });
        const invite = 'a'.repeat(43);
        await at(mode, { error: 'address_in_use', invite });
        expect(
          screen.getByText(/^This address already uses Madison\. Log in with Google once to connect your Zernio login\./),
        ).toBeTruthy();
        expect(screen.getAllByRole('link', { name: 'Contact support' }).length).toBeGreaterThan(0);
        expect(screen.getByRole('link', { name: 'Back to the login with Zernio' }).getAttribute('href')).toBe(`/?invite=${invite}`);
        expect(screen.queryByRole('button', { name: 'Log in with Zernio' })).toBeNull();
        await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue with Google' }).disabled).toBe(false));
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })));
        expect(h.social.mock.calls[0]![0]).toMatchObject({ provider: 'google', additionalData: { invite, join: true } });
        // Back at Google opens the same page again, and not the login with Zernio, which would end the same way.
        const left = new URL(window.location.href).searchParams;
        expect([left.get('error'), left.get('invite')]).toEqual(['join_again', invite]);
        cleanup();
        await at(mode, { error: 'join_again', invite });
        expect(screen.getByText(/^This address already uses Madison\./)).toBeTruthy();
        expect(buttons()).toEqual(['Continue with Google']);
      },
    );

    it('google: a code of the join shows no such button', async () => {
      h.social.mockResolvedValue({ error: null });
      await at('google', { error: 'address_in_use' });
      await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue with Google' }).disabled).toBe(false));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })));
      expect(h.social.mock.calls[0]?.[0]).not.toHaveProperty('additionalData');
    });

    it('stays with Google, and logs it, without a Zernio client or with a word it does not know', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await at('zernio', {}, { ZERNIO_LOGIN_CLIENT_ID: '', ZERNIO_LOGIN_CLIENT_SECRET: '' });
      expect(buttons()).toEqual(['Continue with Google']);
      cleanup();
      await at('zernoi');
      expect(buttons()).toEqual(['Continue with Google']);
      expect(log.mock.calls.map(([line]) => String(line))).toEqual(
        expect.arrayContaining([
          expect.stringContaining('client at Zernio is not set'),
          expect.stringContaining('is not google, both or zernio'),
        ]),
      );
      log.mockRestore();
    });

    it('starts the login with Zernio, with the Turnstile token', async () => {
      h.social.mockResolvedValue({ error: null });
      await at('both');
      const button = screen.getByRole('button', { name: 'Log in with Zernio' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      await act(async () => fireEvent.click(button));
      expect(h.social).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider: 'zernio', fetchOptions: { headers: { 'x-captcha-response': 'token-1' } } }),
      );
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect((screen.getByRole('button', { name: 'Continue with Google' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('Back at Zernio leads to an address where nothing starts by itself, and that is no page of a refusal', async () => {
      h.social.mockResolvedValue({ error: null });
      const left: [string, Record<string, string>, string][] = [
        ['/?start=zernio', { start: 'zernio' }, '/'],
        ['/?error=signed_out&next=%2Frules', { error: 'signed_out', next: '/rules' }, '/?next=%2Frules'],
        [`/?error=signed_out&invite=${'a'.repeat(43)}`, { error: 'signed_out', invite: 'a'.repeat(43) }, `/?invite=${'a'.repeat(43)}`],
      ];
      for (const [from, search, to] of left) {
        window.history.replaceState(null, '', from);
        h.social.mockClear();
        await at('zernio', search);
        const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Log in with Zernio' });
        if (!search.start) {
          await waitFor(() => expect(button.disabled).toBe(false));
          await act(async () => fireEvent.click(button));
        }
        await waitFor(() => expect(h.social).toHaveBeenCalledTimes(1));
        expect(`${window.location.pathname}${window.location.search}`).toBe(to);
        cleanup();
      }
      window.history.replaceState(null, '', '/');
    });

    it('?start= starts by itself only a way in that is on', async () => {
      h.social.mockResolvedValue({ error: null });
      await at('zernio', { start: 'zernio' });
      await waitFor(() => expect(h.social).toHaveBeenCalledTimes(1));
      expect(h.social.mock.calls[0]![0]).toMatchObject({ provider: 'zernio' });
      expect((await screen.findByRole('status')).textContent).toBe('Taking you to Zernio…');
      cleanup();
      h.social.mockClear();
      await at('zernio', { start: 'google' });
      await at('google', { start: 'zernio' });
      await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(3));
      expect(h.social).not.toHaveBeenCalled();
      // A member who is logged in opens the app from each of the two links, whichever way in is on.
      h.workspace = 'w1';
      for (const mode of ['google', 'both', 'zernio'])
        for (const start of ['google', 'zernio']) await expect(at(mode, { start })).rejects.toThrow(/^redirect \/$/);
      // Back at Zernio after the login is done, with the page that they asked for: that page, and not the login again.
      await expect(at('zernio', { next: '/rules' })).rejects.toThrow(/^redirect \/rules$/);
      cleanup();
      // An `error` is said first, and an invite is still a login's.
      await at('zernio', { next: '/rules', error: 'signed_out' });
      expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
      cleanup();
      await at('zernio', { next: '/rules', invite: 'a'.repeat(43) });
      expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
      cleanup();
      await at('zernio', { start: 'other' });
      expect(screen.getByRole('button', { name: 'Log in with Zernio' })).toBeTruthy();
    });

    it.each([
      ['access_denied', 'You did not finish the login. Nothing changed. Log in to try again.', false],
      [
        'zernio_email_not_verified',
        'Your email is not verified at Zernio yet. Verify it at zernio.com, then log in with Zernio again.',
        false,
      ],
      [
        'other_zernio_account',
        'This email is in use in Madison with another account. Log in with the account that you used before. If you cannot, contact support.',
        true,
      ],
    ])('says what to do after %s', async (error, text, support) => {
      await at('zernio', { error });
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Contact support' }) !== null).toBe(support);
    });

    it('asks an invited person for the account of the invite’s address', async () => {
      await at('zernio', { invite: 'a'.repeat(43) });
      expect(screen.getByText(/Log in with the account of the address the invite was sent to/)).toBeTruthy();
      expect(document.body.textContent).not.toContain('Google');
    });
  });
});
