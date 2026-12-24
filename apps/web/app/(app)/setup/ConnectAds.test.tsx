// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection } from '@madison/core/madison';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';

const h = vi.hoisted(() => ({
  path: '/ad-accounts',
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('next/navigation', () => ({ usePathname: () => h.path, useRouter: () => ({ refresh: h.refresh }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));

import { ConnectAds } from './ConnectAds';
import { NO_LOGIN } from './use-connect-return';

const id = (letter: string) => letter.repeat(24);
const ads = (over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform: 'google',
  state: 'missing',
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
  ...over,
});
const account = (over: object = {}) => ({
  connectionId: id('a'),
  customerId: '123',
  name: 'Acme',
  businessName: null,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  ...over,
});

type Call = { method: string; path: string; body: unknown };
let calls: Call[];
let answers: Record<string, (body: never) => unknown>;
const open = (over?: Partial<AdsConnection>, canRemove = false, from: 'setup' | 'accounts' = 'setup', zernioAgain?: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConnectAds connection={ads(over)} canRemove={canRemove} canChoose from={from} zernioAgain={zernioAgain} />
    </QueryClientProvider>,
  );
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
/** Opens the small menu of the row and presses one of its items. */
const pressInMenu = async (name: string) => {
  await userEvent.click(await screen.findByRole('button', { name: /^More for / }));
  await userEvent.click(await screen.findByRole('menuitem', { name }));
};
const menuItems = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /^More for / }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.path = '/ad-accounts';
  calls = [];
  answers = {
    'GET /ad-accounts': () => ({ adAccounts: [account({ inUse: true }), account({ customerId: '456', name: 'New', currency: null })] }),
    'PUT /ad-accounts': () => ({ ok: true, agentKnows: true }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input).replace('/api/setup', '').split('?')[0];
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body });
      const answer = answers[`${method} ${path}`];
      if (!answer) throw new Error(`no fake for ${method} ${path}`);
      const given = await Promise.race([
        answer(body as never),
        new Promise<never>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      ]);
      return given instanceof Response ? given : Response.json(given);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('connect ads: one state for each row, never two equal buttons', () => {
  it('with no login of the platform in Zernio: one main button to connect', () => {
    open({ state: 'missing' });
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Connect']);
    // The row shows the logo and the name beside the button; a screen reader reads the full name.
    expect(screen.getByRole('button', { name: 'Connect Google Ads' })).toBeTruthy();
    // No pill that says what the button says.
    expect(screen.queryByText('Not connected')).toBeNull();
    expect(calls).toEqual([]);
  });
  it('with a login and no ad account chosen: "Choose ad account" is the main button, and connecting another is a small link', () => {
    open({ state: 'not_chosen' });
    const buttons = screen.getAllByRole('button').map((button) => button.textContent);
    expect(buttons).toEqual(['Choose ad account', 'Connect another account']);
    expect(screen.getByRole('button', { name: 'Choose ad account' }).getAttribute('data-variant')).toBe('default');
    expect(screen.getByRole('button', { name: 'Connect another account' }).getAttribute('data-variant')).toBe('link');
    expect(screen.queryByText('Not monitored')).toBeNull();
  });
  it('with an ad account chosen: shows it with a green state, and a small menu has Change, Connect another account and Remove', async () => {
    open({ state: 'connected', customerId: '123-456', adAccountName: 'Acme Shop', name: 'Acme login' }, true);
    expect(screen.getByText('Acme Shop')).toBeTruthy();
    expect(screen.getByText(/123-456/)).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.queryByText('Not monitored')).toBeNull();
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['More for Google Ads']);
    expect(await menuItems()).toEqual(['Change ad account', 'Connect another account', 'Remove']);
  });
  it('has no Remove in the menu of the last ad account', async () => {
    open({ state: 'connected', customerId: '123' }, false);
    expect(await menuItems()).toEqual(['Change ad account', 'Connect another account']);
  });
  it('a login that ended has Reconnect as its one main button, and a chosen account that Zernio lost has Choose ad account', async () => {
    open({ state: 'reconnect', customerId: '123' });
    expect(screen.getAllByRole('button').map((button) => button.textContent || button.getAttribute('aria-label'))).toEqual([
      'Reconnect',
      'More for Google Ads',
    ]);
    expect(screen.queryByText('Connection ended')).toBeNull();
    cleanup();
    // Its menu can change the account (the picker lists the logins that work first) and, next to another ad account, remove it.
    open({ state: 'reconnect', customerId: '123' }, true);
    expect(await menuItems()).toEqual(['Change ad account', 'Remove']);
    await userEvent.keyboard('{Escape}');
    cleanup();
    open({ state: 'not_found', customerId: '123' }, true);
    expect(screen.getByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(await menuItems()).toEqual(['Connect another account', 'Remove']);
  });
  it.each(['reconnect', 'not_found'] as const)(
    '%s, and another connection reaches the ad account: one press switches to it',
    async (state) => {
      answers['GET /ad-accounts'] = () => ({ adAccounts: [account({ connectionId: id('b') })] });
      open({ state, customerId: '123' }, false, 'accounts');
      expect(await screen.findByRole('button', { name: 'Switch connection of Google Ads' })).toBeTruthy();
      expect(screen.getByText('Old connection')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Reconnect|^Choose ad account/ })).toBeNull();
      expect(await menuItems()).toEqual(['Change ad account', state === 'reconnect' ? 'Reconnect' : 'Connect another account']);
      await userEvent.keyboard('{Escape}');
      await press('Switch connection of Google Ads');
      await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
      expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { platform: 'google', connectionId: id('b'), customerId: '123' } });
    },
  );
  it.each([
    ['another ad account', account({ customerId: '456' })],
    ['the connection of now, that is back', account({ inUse: true })],
    ['a connection that ended too', account({ connectionId: id('b'), loginEnded: true })],
  ])('offers no switch to %s', async (_what, found) => {
    answers['GET /ad-accounts'] = () => ({ adAccounts: [found] });
    open({ state: 'reconnect', customerId: '123' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Reconnect Google Ads' })).toBeTruthy();
    expect(screen.queryByText('Old connection')).toBeNull();
  });
  it('does not look for another connection for a person who may not choose, or while the connection is fine', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds connection={ads({ state: 'reconnect', customerId: '123' })} canRemove={false} canChoose={false} from="accounts" />
        <ConnectAds connection={ads({ state: 'connected', customerId: '123' })} canRemove={false} canChoose from="accounts" />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(calls).toEqual([]);
  });
  describe('the alerts of a login that a person chose', () => {
    const none = { elsewhere: false, off: [], absent: [], notMade: [], notAll: [], onlyTell: [] };
    const show = (rules: Partial<RulesStatus>, canChoose = true) => {
      cleanup();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ConnectAds
            connection={ads({ state: 'connected', customerId: '123' })}
            canRemove={false}
            canChoose={canChoose}
            from="accounts"
            rules={{ platform: 'google', customerId: '123', state: 'ready', nextTryAt: null, problem: null, ...rules }}
          />
        </QueryClientProvider>,
      );
      return screen.queryByRole('status', { name: 'Alert rules of Google Ads' })?.textContent;
    };

    it.each([
      [{ off: ['One', 'Two'] }, 'Off in Zernio: “One”, “Two”. Turn them on there to get them again.'],
      [{ absent: ['One'] }, 'Not on this login: “One”.'],
      [{ notMade: ['One'] }, 'Not made here, because they are off or deleted on the old login: “One”.'],
      [{ onlyTell: ['One'] }, 'Madison’s alerts only tell you. What else the old ones did stays on them: “One”.'],
      [{ notAll: ['One'] }, 'Not everything came along for “One”. The rest stays only on the old one.'],
      [
        { elsewhere: true },
        'Some of Madison’s alerts are also on at another login in Zernio. You can get the same alert twice: turn those off there.',
      ],
    ])('names what is not on here, also on the Ad accounts page: %j', (told, words) => {
      expect(show({ told: { ...none, ...told } })).toBe(`Alert rules ready. ${words}`);
    });

    it('says nothing on the Ad accounts page when all are on', () => {
      expect(show({})).toBeUndefined();
    });

    const problem = 'Madison has no alerts on this login yet. The alerts on your other login stay as they are.';
    it('makes the usual alerts on this login with one press', async () => {
      expect(show({ state: 'failed', problem, asks: { usual: id('b') } })).toBe(problem);
      await press('Make the usual alerts');
      await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
      const body = { platform: 'google', connectionId: id('b'), customerId: '123', usual: true };
      expect(calls.at(-1)).toMatchObject({ method: 'PUT', body });
    });

    it('asks also where two checks found no alert of Madison', () => {
      const words = 'This login has no alerts from Madison.';
      expect(show({ state: 'ready', problem: words, asks: { usual: id('b') } })).toBe(words);
      expect(screen.getByRole('button', { name: 'Make the usual alerts' })).toBeTruthy();
    });

    it('tells a member who can do it, and offers no button', () => {
      expect(show({ state: 'failed', problem, asks: { usual: id('b') } }, false)).toBe(`${problem} An owner can make them.`);
      expect(screen.queryByRole('button', { name: 'Make the usual alerts' })).toBeNull();
    });

    it('offers no button when the alerts are only off', () => {
      show({ state: 'failed', problem: 'Off.', asks: { usual: null } });
      expect(screen.queryByRole('button', { name: 'Make the usual alerts' })).toBeNull();
    });
  });
  it('the other platform is a quiet choice once one is set', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds connection={ads({ state: 'missing' })} canRemove={false} canChoose optional from="setup" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Connect Google Ads' }).getAttribute('data-variant')).toBe('outline');
  });
  it('keeps its line on alert rules while the login of the other platform is checked, and its buttons wait', () => {
    const checking = (platform: 'google' | 'meta') => ({
      ...NO_LOGIN,
      returned: { platform, kind: 'checking' as const, text: 'Connecting your account…' },
    });
    const row = (platform: 'google' | 'meta') => (
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds
          connection={ads({ state: 'connected', customerId: '123' })}
          canRemove={false}
          canChoose
          from="setup"
          rules={{ platform: 'google', customerId: '123', state: 'ready', nextTryAt: null, problem: null }}
          login={checking(platform)}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(row('meta'));
    expect(screen.getByRole('status', { name: 'Alert rules of Google Ads' }).textContent).toBe('Alert rules ready.');
    expect((screen.getByRole('button', { name: 'More for Google Ads' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(row('google'));
    expect(screen.queryByRole('status', { name: 'Alert rules of Google Ads' })).toBeNull();
  });
  it('says "Checking…" after a login that worked, until Zernio answers, and that Zernio is slow', async () => {
    vi.useFakeTimers();
    const login = { ...NO_LOGIN, returned: { platform: 'google' as const, kind: 'connected' as const } };
    const row = (connection: Partial<AdsConnection>, canChoose: boolean) => (
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds connection={ads(connection)} canRemove={false} canChoose={canChoose} from="setup" login={login} />
      </QueryClientProvider>
    );
    const { rerender } = render(row({ state: 'unknown', checking: true }, false));
    expect(screen.getByText('Checking…')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(9000));
    expect(screen.getByText('Zernio takes longer than usual to answer.')).toBeTruthy();
    rerender(row({ state: 'not_chosen' }, true));
    expect(screen.queryByText('Checking…')).toBeNull();
  });
  it('does not say that the login ended while it connects the account again', () => {
    const row = (login = NO_LOGIN) => (
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds connection={ads({ state: 'reconnect', customerId: '123' })} canRemove={false} canChoose from="setup" login={login} />
      </QueryClientProvider>
    );
    const { rerender } = render(row());
    expect(screen.getByText('Your Google Ads connection has ended.')).toBeTruthy();
    rerender(row({ ...NO_LOGIN, returned: { platform: 'google', kind: 'checking', text: 'Connecting your account…' } }));
    expect(screen.getByText('Connecting your account…')).toBeTruthy();
    expect(screen.queryByText('Your Google Ads connection has ended.')).toBeNull();
  });
  it('has no buttons while the Zernio key does not work', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConnectAds connection={ads({ state: 'missing' })} canRemove={false} canChoose={false} from="setup" />
      </QueryClientProvider>,
    );
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('connect ads: the steps', () => {
  it('lets the person pick the ad account that Zernio has, saves only what Zernio listed, and says so in a toast', async () => {
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    expect((await screen.findByRole('option', { name: /New/ })).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(await screen.findByRole('option', { name: /Acme/ }));
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: '/ad-accounts',
      body: { platform: 'google', connectionId: id('a'), customerId: '123' },
    });
    expect(h.toast.success).toHaveBeenCalledWith('Google Ads: Acme is chosen.', expect.anything());
  });
  it('opens the picker at once, with the list loading, and the list is read after', async () => {
    let release: (response: Response) => void = () => {};
    answers['GET /ad-accounts'] = () => new Promise<Response>((resolve) => (release = resolve)) as never;
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Loading your ad accounts…');
    release(Response.json({ adAccounts: [account()] }));
    expect(await screen.findByRole('option', { name: /Acme/ })).toBeTruthy();
  });
  it.each([
    ['fails', () => Response.json({ error: 'Zernio did not answer' }, { status: 502 })],
    ['comes', () => Response.json({ adAccounts: [account({ customerId: '777', name: 'Old' })] })],
  ])(
    'keeps only the last look: a slow answer that %s after the picker was closed neither fills nor closes the new one',
    async (_name, late) => {
      const slow: Array<(response: Response) => void> = [];
      let first = true;
      answers['GET /ad-accounts'] = () => {
        if (!first) return { adAccounts: [account()] };
        first = false;
        return new Promise<Response>((resolve) => slow.push(resolve)) as never;
      };
      open({ state: 'not_chosen' });
      await press('Choose ad account');
      const dialog = await screen.findByRole('dialog', { name: 'Choose a Google Ads account' });
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await press('Choose ad account');
      expect(await screen.findByRole('option', { name: /Acme/ })).toBeTruthy();
      slow[0]!(late());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(h.toast.error).not.toHaveBeenCalled();
      expect(screen.getByRole('option', { name: /Acme/ })).toBeTruthy();
      expect(screen.queryByRole('option', { name: /Old/ })).toBeNull();
    },
  );
  it('asks Madison for the link of the platform, and the page that it came from, and opens what Madison answers', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    open({ platform: 'meta', state: 'missing' }, false, 'setup');
    await press('Connect Meta Ads');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://login.example/start'));
    expect(calls).toEqual([{ method: 'POST', path: '/connect', body: { platform: 'meta', from: 'setup' } }]);
    const button = screen.getByRole('button', { name: 'Connecting…' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
  });
  it('two presses at once start one login, and after a start that failed the next press starts again', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    answers['POST /connect'] = () => Response.json({ error: 'Ads add-on required' }, { status: 409 });
    open({ state: 'missing' });
    const twice = async (name: string) => {
      const button = await screen.findByRole('button', { name });
      // In one go, as a double press before the page has turned the button off.
      act(() => {
        button.click();
        button.click();
      });
    };
    await twice('Connect Google Ads');
    await screen.findByRole('alert');
    expect(calls).toHaveLength(1);
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    await twice('Try again: connect Google Ads');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(calls).toHaveLength(2);
  });
  it('connects another login from the small link, and from the menu of a chosen account', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    open({ state: 'not_chosen' });
    await press('Connect another account');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    cleanup();
    open({ state: 'connected', customerId: '123' });
    await pressInMenu('Connect another account');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(calls.map(({ path }) => path)).toEqual(['/connect', '/connect']);
  });
  it('shows what Zernio refused on the row, and Try again asks once more', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    answers['POST /connect'] = () => Response.json({ error: 'Ads add-on required' }, { status: 409 });
    open({ state: 'missing' });
    await press('Connect Google Ads');
    expect((await screen.findByRole('alert')).textContent).toContain('Ads add-on required');
    expect(assign).not.toHaveBeenCalled();
    // One button: the one that started the login.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Try again']);
    expect(screen.getByRole('link', { name: 'Contact support' })).toBeTruthy();
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    await press('Try again: connect Google Ads');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('names the button that connects Zernio again where the set-up shows one', async () => {
    h.path = '/setup';
    const [text, details] = ['Your login may not do this.', { zernioPage: 'rights' }];
    answers['POST /connect'] = () => Response.json({ error: text, details }, { status: 409 });
    open({ state: 'missing' }, false, 'setup', 'Allow changes');
    await press('Connect Google Ads');
    const problem = within(await screen.findByRole('alert'));
    expect(await problem.findByText(`${text} Or press “Allow changes” and connect Zernio again with all rights.`)).toBeTruthy();
    expect(problem.queryByRole('link', { name: 'Connect Zernio' })).toBeNull();
  });
  it('sends the person to the one page of Zernio that solves it, and the button of the row connects again', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const refusal = (zernioPage: string) => () =>
      Response.json({ error: 'This Zernio workspace has no ads in its plan.', details: { zernioPage } }, { status: 409 });
    answers['POST /connect'] = refusal('billing');
    open({ state: 'missing' });
    await press('Connect Google Ads');
    const problem = within(await screen.findByRole('alert'));
    expect(problem.getByText('This Zernio workspace has no ads in its plan.')).toBeTruthy();
    expect(problem.queryAllByRole('button')).toEqual([]);
    const links = problem.getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('target')])).toEqual([
      ['Open Zernio billing', 'https://zernio.com/dashboard/billing', '_blank'],
    ]);
    // Never an address that the answer brings.
    answers['POST /connect'] = refusal('https://other.example');
    await press('Try again: connect Google Ads');
    expect((await screen.findByRole('link', { name: 'Contact support' })).getAttribute('href')).not.toContain('other.example');
    // A page of Madison opens in this tab.
    answers['POST /connect'] = refusal('connection');
    await press('Try again: connect Google Ads');
    const again = await screen.findByRole('link', { name: 'Connect Zernio' });
    expect([again.getAttribute('href'), again.getAttribute('target')]).toEqual(['/settings#zernio-login', null]);
    // Settings is closed until the set-up is done: the set-up page has the connection.
    h.path = '/setup';
    await press('Try again: connect Google Ads');
    await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Connect Zernio' }).getAttribute('href')).toBe('/setup'));
    // A refusal by rights: the connection works, so the set-up page would open again with nothing to connect. The person can try again.
    for (const page of ['rights', 'settingsRights']) {
      answers['POST /connect'] = refusal(page);
      await press('Try again: connect Google Ads');
      const problem = within(await screen.findByRole('alert'));
      expect(await problem.findByRole('link', { name: 'Contact support' })).toBeTruthy();
      expect(problem.queryByRole('link', { name: /Connect Zernio|Open Settings/ })).toBeNull();
      expect(problem.queryByText(/connect Zernio again/i)).toBeNull();
    }
    h.path = '/ad-accounts';
    await press('Try again: connect Google Ads');
    expect((await screen.findByRole('link', { name: 'Open Settings' })).getAttribute('href')).toBe('/settings');
    expect(screen.getByRole('alert').textContent).toContain('Or connect Zernio again with all rights.');
    h.path = '/ad-accounts';
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    await press('Try again: connect Google Ads');
    await vi.waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('has Try again beside the page of Zernio where the row has no such button: another account for a platform that works', async () => {
    answers['POST /connect'] = () =>
      Response.json({ error: 'Zernio needs a card check first.', details: { zernioPage: 'cardCheck' } }, { status: 409 });
    open({ state: 'connected', customerId: '123' });
    await pressInMenu('Connect another account');
    const problem = within(await screen.findByRole('alert'));
    expect(problem.getByRole('link', { name: 'Open Zernio billing' })).toBeTruthy();
    fireEvent.click(problem.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
  });
  it('a second press while the login opens starts no second login', async () => {
    answers['POST /connect'] = () => new Promise(() => {});
    open({ state: 'missing' });
    await press('Connect Google Ads');
    fireEvent.click(await screen.findByRole('button', { name: 'Connecting…' }));
    expect(calls).toHaveLength(1);
  });
  it('says so when the login page does not open, and lets the person try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });
    answers['POST /connect'] = () => ({ url: 'https://login.example/start', state: 'a'.repeat(32) });
    open({ state: 'missing' });
    await press('Connect Google Ads');
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(screen.getByRole('alert').textContent).toContain('The Google Ads login did not open. Try again.');
    expect((screen.getByRole('button', { name: 'Try again: connect Google Ads' }) as HTMLButtonElement).disabled).toBe(false);
  });
  it('ends the wait for a server that never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers['POST /connect'] = () => new Promise(() => {});
    open({ state: 'missing' });
    await press('Connect Google Ads');
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole('status').textContent).toMatch(/takes longer than usual/);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('alert').textContent).toContain('Madison did not answer in time. Try again.');
  });
  it('says inside the picker why the list could not be read, and reads it again', async () => {
    answers['GET /ad-accounts'] = () => Response.json({ error: 'Zernio did not answer' }, { status: 502 });
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    const dialog = within(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' }));
    expect((await dialog.findByRole('alert')).textContent).toContain('Zernio did not answer');
    answers['GET /ad-accounts'] = () => ({ adAccounts: [account()] });
    fireEvent.click(dialog.getByRole('button', { name: /^Try again/ }));
    expect(await dialog.findByRole('option', { name: /Acme/ })).toBeTruthy();
    expect(dialog.queryByRole('alert')).toBeNull();
  });
  it('shows a list with no ad account inside the picker, with the login and a new look', async () => {
    answers['GET /ad-accounts'] = () => ({ adAccounts: [] });
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    const dialog = await screen.findByRole('dialog', { name: 'Choose a Google Ads account' });
    expect(await screen.findByText(/login has no ad account/)).toBeTruthy();
    expect(dialog.querySelector('input')?.disabled).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Connect another account' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Look again' })).toBeTruthy();
  });
  it('says what another ad account removes, and asks, before it is saved', async () => {
    open({ state: 'connected', customerId: '999', adAccountName: 'Old Shop' });
    await pressInMenu('Change ad account');
    fireEvent.click(await screen.findByRole('option', { name: /Acme/ }));
    const confirm = await screen.findByRole('dialog', { name: /^Watch Acme.* instead of Old Shop\?$/ });
    expect(confirm.textContent).toContain('Its target, limits and competitors are removed');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Saving…')).toBeNull();
  });
  it('says in a toast when the agent did not get the new account', async () => {
    answers['PUT /ad-accounts'] = () => ({ ok: true, agentKnows: false });
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    fireEvent.click(await screen.findByRole('option', { name: /^Acme/ }));
    await vi.waitFor(() => expect(h.toast.warning).toHaveBeenCalled());
    expect(h.toast.warning.mock.calls[0]![0]).toMatch(/could not change the table of ad accounts/);
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.refresh).toHaveBeenCalledOnce();
  });
  it('asks before it removes an ad account, says what goes, and says in a toast that it is removed', async () => {
    answers['DELETE /ad-accounts'] = () => ({ ok: true, agentKnows: true });
    open({ state: 'connected', customerId: '123' }, true);
    await pressInMenu('Remove');
    expect(screen.getByText('Stop the work on 123?')).toBeTruthy();
    expect(screen.getByText(/Its target, limits and competitors are removed/)).toBeTruthy();
    await press('Cancel');
    expect(calls).toEqual([]);
    await pressInMenu('Remove');
    await press('Remove');
    await vi.waitFor(() => expect(h.refresh).toHaveBeenCalledOnce());
    expect(calls.map(({ method }) => method)).toEqual(['DELETE']);
    expect(h.toast.success).toHaveBeenCalledWith('Google Ads: the ad account is removed.', expect.anything());
  });
  it('loads the list again, and saves nothing, when the ad account was chosen from the list of another Zernio login', async () => {
    const error = 'Your Zernio login changed, so the ad account is not saved. Choose it again.';
    answers['PUT /ad-accounts'] = () => Response.json({ error, details: { reason: 'zernio_changed' } }, { status: 409 });
    open({ state: 'not_chosen' });
    await press('Choose ad account');
    fireEvent.click(await screen.findByRole('option', { name: /Acme/ }));
    const problem = within(await screen.findByRole('alert'));
    expect(problem.getByText(error)).toBeTruthy();
    expect(problem.queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(problem.getByRole('button', { name: 'Load again' }));
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
    expect(calls.map(({ method }) => method)).toEqual(['GET', 'PUT', 'GET']);
  });
  it('shows a refusal on the row, and offers Remove only next to another ad account', async () => {
    answers['DELETE /ad-accounts'] = () => Response.json({ error: 'The settings have changes that are not saved' }, { status: 409 });
    open({ state: 'not_found', customerId: '123' }, true);
    await pressInMenu('Remove');
    await press('Remove');
    expect((await screen.findByRole('alert')).textContent).toContain('The settings have changes that are not saved');
    expect(h.refresh).not.toHaveBeenCalled();
    cleanup();
    open({ state: 'not_found', customerId: '123' });
    expect(await menuItems()).toEqual(['Connect another account']);
  });
});
