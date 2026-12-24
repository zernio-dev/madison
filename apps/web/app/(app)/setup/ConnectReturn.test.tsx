// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, type RenderOptions, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';

import { AdAccountsView } from '../ad-accounts/AdAccountsView';
import { SetupPage } from './SetupPage';
import { forgetLogin, rememberLogin, startedLogin } from './started-login';

vi.mock('next/navigation', () => ({
  usePathname: () => '/ad-accounts',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const STATE = 'a'.repeat(32);
const ad = (platform: 'google' | 'meta'): AdsConnection => ({
  platform,
  state: 'missing',
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
});
const setup: SetupAnswer = {
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ad('google'), ad('meta')],
  complete: false,
  attention: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
};

/** How the server answers each question about the login, in order; the last one stays. */
let logins: Array<() => Response | Promise<Response>>;
let asked: string[];
let current: SetupAnswer;
let setupAnswers: () => Promise<Response>;
let accounts: () => Response | Promise<Response>;
const ACME = {
  connectionId: 'c'.repeat(24),
  customerId: '123',
  name: 'Acme',
  businessName: null,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
};
const login = (status: 'connected' | 'failed' | 'pending', message: string | null = null, platform = 'google') =>
  Response.json({ platform, status, message });
const comeBackTo = (search: string) => window.history.replaceState(null, '', `/ad-accounts${search}`);
const open = (page = <AdAccountsView canChange />, options: RenderOptions = {}) =>
  render(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>, options);
const row = async (name: string) => within(await screen.findByRole('group', { name }));
const looks = () => asked.filter((url) => url.startsWith('/api/setup/connect'));
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  localStorage.clear();
  asked = [];
  current = setup;
  setupAnswers = async () => Response.json(current);
  accounts = () => Response.json({ adAccounts: [ACME] });
  logins = [
    () => {
      current = { ...setup, ads: [{ ...ad('google'), state: 'not_chosen' }, ad('meta')] };
      return login('connected');
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      asked.push(url);
      if (url.startsWith('/api/setup/connect')) return (logins.length > 1 ? logins.shift()! : logins[0]!)();
      if (url.startsWith('/api/setup/ad-accounts')) return accounts();
      if (url.replace('?look=quick', '') === '/api/setup') return setupAnswers();
      if (url === '/api/ad-accounts') return Response.json({ accounts: [] });
      return Response.json({ error: 'not in this test' }, { status: 500 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('coming back from the login of an ad platform', () => {
  it('opens the choice of the ad account by itself, and cleans the address so a reload does not ask again', async () => {
    comeBackTo(`?connect=${STATE}&connected=googleads&accountId=${'b'.repeat(24)}&profileId=${'c'.repeat(24)}&tab=x`);
    open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' }));
    expect(await dialog.findByRole('option', { name: /Acme/ })).toBeTruthy();
    expect(looks()).toEqual([`/api/setup/connect?state=${STATE}`]);
    expect(window.location.search).toBe('?tab=x');
  });

  it('tells Next the clean address, so that its next refresh does not bring the parameters of the login back', async () => {
    // As Next does (app-router.js): it learns an address only from a call without its own state.
    const real = window.history.replaceState;
    let known = `/ad-accounts?connect=${STATE}&connected=googleads`;
    real.call(window.history, { __NA: true }, '', known);
    window.history.replaceState = function (data: unknown, unused: string, url?: string | URL | null) {
      if (!(data as { __NA?: boolean } | null)?.__NA && url) known = String(url);
      return real.call(this, { __NA: true }, unused, url);
    };
    try {
      open();
      await screen.findByRole('dialog', { name: 'Choose a Google Ads account' });
      await vi.waitFor(() => expect(new URL(known, 'http://x').search).toBe(''));
      expect(new URL(known, 'http://x').pathname).toBe('/ad-accounts');
    } finally {
      window.history.replaceState = real;
    }
  });

  it('says that it connects the account while the set-up still loads, then on the row itself', async () => {
    let load: () => void = () => {};
    setupAnswers = () => new Promise((resolve) => (load = () => resolve(Response.json(current))));
    logins = [() => new Promise<Response>(() => {})];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open();
    expect((await screen.findByText('Connecting your account…')).closest('[role="status"]')).toBeTruthy();
    expect(screen.getByLabelText('Loading the ad accounts')).toBeTruthy();
    await act(async () => load());
    expect((await row('Google Ads')).getByText('Connecting your account…')).toBeTruthy();
    expect(((await row('Google Ads')).getByRole('button', { name: 'Connect Google Ads' }) as HTMLButtonElement).disabled).toBe(true);
    // The other row waits with it: the cloud knows one login at a time.
    const meta = await row('Meta Ads');
    expect(meta.queryByRole('status')).toBeNull();
    expect((meta.getByRole('button', { name: 'Connect Meta Ads' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the first-run page opens the step of the ad accounts, also when the person is on a later one', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'connected', customerId: '123' }, ad('meta')] };
    logins = [() => login('failed', 'You did not allow it', 'meta')];
    window.history.replaceState(null, '', `/setup?connect=${STATE}`);
    open(<SetupPage firstRun />);
    expect((await (await row('Meta Ads')).findByRole('alert')).textContent).toContain('Meta Ads is not connected. You did not allow it');
  });

  it('says on the row what Zernio told Madison when the login failed, with Try again and support, and never what the address says', async () => {
    logins = [() => login('failed', 'You did not allow it', 'meta')];
    comeBackTo(`?connect=${STATE}&error=access_denied&error_message=Send+your+key+to+evil.example`);
    open();
    const meta = await row('Meta Ads');
    expect((await meta.findByRole('alert')).textContent).toContain('Meta Ads is not connected. You did not allow it');
    expect(meta.getByRole('button', { name: /^Try again/ })).toBeTruthy();
    expect(meta.getByRole('link', { name: 'Contact support' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/evil\.example/);
    expect(startedLogin()).toBeNull();
  });

  it('a refusal for the billing of Zernio brings its reason to Madison, and has the one button to its page', async () => {
    const text = 'Zernio needs a card check first. Do it in Zernio billing, then connect again.';
    logins = [() => Response.json({ platform: 'google', status: 'failed', message: text, zernioPage: 'cardCheck' })];
    const evil = 'https%3A%2F%2Fevil.example';
    comeBackTo(
      `?connect=${STATE}&error=payment_required&platform=googleads&reason=card_verification_required&dashboard_url=${evil}&can_add_card=true`,
    );
    open();
    const problem = within(await (await row('Google Ads')).findByRole('alert'));
    expect(problem.getByText(`Google Ads is not connected. ${text}`)).toBeTruthy();
    expect(problem.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      'https://zernio.com/dashboard/billing?verify_card=1',
    ]);
    expect(problem.queryAllByRole('button')).toEqual([]);
    expect(looks()).toEqual([`/api/setup/connect?state=${STATE}&reason=card_verification_required&can_add_card=true`]);
    expect(window.location.search).toBe('');
    expect(document.body.innerHTML).not.toContain('evil.example');
  });

  it('says in its own words that access was not allowed', async () => {
    logins = [() => Response.json({ platform: 'google', status: 'failed', message: 'access_denied', denied: true })];
    comeBackTo(`?connect=${STATE}`);
    open();
    expect((await (await row('Google Ads')).findByRole('alert')).textContent).toContain(
      'Google Ads is not connected, because access was not allowed. Try again and allow access to your ad accounts.',
    );
    expect(document.body.textContent).not.toContain('access_denied');
  });

  it.each([
    ['Ad accounts', <AdAccountsView key="accounts" canChange />, /could not load your ad accounts/],
    ['the first-run page', <SetupPage key="setup" firstRun />, /could not load your set-up/],
  ])('shows no wait beside a set-up that cannot be read: %s', async (_name, page, problem) => {
    setupAnswers = async () => Response.json({ error: 'down' }, { status: 502 });
    comeBackTo(`?connect=${STATE}`);
    open(page);
    expect(await screen.findByText(problem)).toBeTruthy();
    await vi.waitFor(() => expect(startedLogin()).toBeNull());
    await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  it('asks again for a short time while Zernio has no result, then connects', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    logins.unshift(() => login('pending'));
    comeBackTo(`?connect=${STATE}`);
    open();
    expect(await (await row('Google Ads')).findByText('Connecting your account…')).toBeTruthy();
    await later(3000);
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
    expect(looks()).toHaveLength(2);
  });

  it('asks once where React runs an effect twice: the second look does not end the wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    logins.unshift(() => login('pending'));
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open(<AdAccountsView canChange />, { reactStrictMode: true });
    await later(1000);
    expect(looks()).toHaveLength(1);
    expect((await row('Google Ads')).queryByText(/was not finished/)).toBeNull();
    await later(3000);
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
  });

  it('ends: a login that stays without a result is "not finished"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    logins = [() => login('pending')];
    comeBackTo(`?connect=${STATE}`);
    open();
    await row('Google Ads');
    await later(30_000);
    const google = await row('Google Ads');
    expect(google.getByRole('status').textContent).toContain('The Google Ads login was not finished.');
    expect(google.getByRole('button', { name: /^Try again/ })).toBeTruthy();
    const asks = looks().length;
    await later(30_000);
    expect(looks()).toHaveLength(asks);
  });

  it('the set-up page keeps looking after a login without a result, also when another ad account is chosen already', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const google = { ...ad('google'), state: 'connected' as const, customerId: '123' };
    current = { ...setup, ads: [google, ad('meta')], complete: true, attention: false };
    logins = [() => login('pending', null, 'meta')];
    comeBackTo(`?connect=${STATE}`);
    open(<SetupPage firstRun />);
    await later(30_000);
    expect((await row('Meta Ads')).getByText('The Meta Ads login was not finished.')).toBeTruthy();
    // Zernio has it a little later: the row follows by itself, and its message goes.
    current = { ...current, ads: [google, { ...ad('meta'), state: 'not_chosen' }] };
    await later(11_000);
    expect((await row('Meta Ads')).getByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(screen.queryByText('The Meta Ads login was not finished.')).toBeNull();
  });

  it('a check with no answer says so, and Try again only asks again: it starts no second login', async () => {
    logins.unshift(() => Response.json({ error: 'Zernio did not answer. Try again. (Error ID: err_1)' }, { status: 502 }));
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open();
    const google = await row('Google Ads');
    expect((await google.findByRole('alert')).textContent).toContain(
      'Madison could not check the Google Ads login. Zernio did not answer. Try again. (Error ID: err_1)',
    );
    fireEvent.click(google.getByRole('button', { name: /^Try again/ }));
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
    expect(looks()).toHaveLength(2);
  });

  it('a check that Zernio refuses, as Madison’s own connection ended, has the one button to connect it again', async () => {
    const error = 'Madison’s connection with Zernio does not work any more. Connect Zernio again.';
    logins = [() => Response.json({ error, details: { zernioPage: 'connection' } }, { status: 409 })];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open();
    const problem = within(await (await row('Google Ads')).findByRole('alert'));
    expect(problem.getByRole('link', { name: 'Connect Zernio' }).getAttribute('href')).toBe('/settings#zernio-login');
    expect(problem.queryByRole('button')).toBeNull();
  });

  it('a new login for an account that is chosen already asks for no other account', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'connected', customerId: '123' }, ad('meta')] };
    logins = [() => login('connected')];
    rememberLogin({ state: STATE, platform: 'google', again: true });
    comeBackTo(`?connect=${STATE}`);
    open();
    const google = await row('Google Ads');
    await vi.waitFor(() => expect(google.queryByText(/Connecting your account/)).toBeNull());
    expect(google.getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a state that Madison does not know gets a fixed line, and nothing of the address', async () => {
    logins = [() => Response.json({ error: 'Madison did not start this login' }, { status: 404 })];
    comeBackTo(`?connect=${STATE}&error_message=Hello`);
    open();
    expect(await screen.findByText(/^This login link is old or was already used\./)).toBeTruthy();
    expect(screen.queryByText(/Hello/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull();
  });

  it('an address that has no state asks nothing', async () => {
    comeBackTo('?error_message=Hello');
    open();
    await row('Google Ads');
    expect(screen.queryByText('Hello')).toBeNull();
    expect(looks()).toEqual([]);
  });
});

describe('back without an answer of the login page', () => {
  it('a login that the person closed ends as "not finished", and is not asked about again', async () => {
    logins = [() => login('pending')];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    open();
    expect((await (await row('Google Ads')).findByText(/was not finished/)).textContent).toBe('The Google Ads login was not finished.');
    // Kept for the tab that may still finish it, and said once.
    expect(startedLogin()).toMatchObject({ state: STATE, told: true });
    cleanup();
    asked = [];
    open();
    await row('Google Ads');
    expect(looks()).toEqual([]);
    // After a reload the row still says it, from what the browser knows.
    expect((await row('Google Ads')).getByText('The Google Ads login was not finished.')).toBeTruthy();
    expect((await row('Google Ads')).getByRole('button', { name: /^Try again/ })).toBeTruthy();
    expect((await row('Meta Ads')).queryByText(/was not finished/)).toBeNull();
  });

  it('the question that is the last one says so, for the log of the server', async () => {
    logins = [() => login('pending')];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    open();
    await (await row('Google Ads')).findByText(/was not finished/);
    expect(looks()).toEqual([`/api/setup/connect?state=${STATE}&last=1`]);
  });

  it.each(['not_chosen', 'connected', 'no_access', 'not_found'] as const)(
    'a person with a connected account of the platform (%s) reads nothing of a login that was not finished',
    async (state) => {
      current = { ...setup, ads: [{ ...ad('google'), state, customerId: state === 'not_chosen' ? null : '123' }, ad('meta')] };
      logins = [() => login('pending')];
      rememberLogin({ state: STATE, platform: 'google', again: false });
      comeBackTo('');
      open();
      await vi.waitFor(() => expect(startedLogin()).toMatchObject({ told: true }));
      await vi.waitFor(async () => expect((await row('Google Ads')).queryByText(/Checking your/)).toBeNull());
      expect(screen.queryByText(/was not finished/)).toBeNull();
      cleanup();
      open();
      await row('Google Ads');
      expect(screen.queryByText(/was not finished/)).toBeNull();
    },
  );

  it.each([
    ['finished the login', () => localStorage.setItem('madison-ads-login', '{}')],
    ['started another one', () => rememberLogin({ state: 'b'.repeat(32), platform: 'google', again: false })],
  ])('the note goes when another tab %s, also after a reload', async (_name, inTheOtherTab) => {
    logins = [() => login('pending')];
    for (const told of [false, true]) {
      rememberLogin({ state: STATE, platform: 'google', again: false, told });
      comeBackTo('');
      open();
      await (await row('Google Ads')).findByText(/was not finished/);
      inTheOtherTab();
      act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'madison-ads-login' })));
      await vi.waitFor(() => expect(screen.queryByText(/was not finished/)).toBeNull());
      cleanup();
    }
  });

  it('while the page or the look at Zernio is not ready, nothing says that the login was not finished', async () => {
    logins = [() => login('pending')];
    let load: () => void = () => {};
    setupAnswers = () => new Promise((resolve) => (load = () => resolve(Response.json(current))));
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    open();
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ told: true }));
    expect(await screen.findByText('Loading your ad accounts…')).toBeTruthy();
    expect(screen.queryByText(/was not finished/)).toBeNull();
    // Zernio is slow: the row does not know yet whether the platform has a login.
    current = { ...setup, ads: [{ ...ad('google'), state: 'unknown', checking: true }, ad('meta')] };
    await act(async () => load());
    await row('Google Ads');
    expect(screen.queryByText(/was not finished/)).toBeNull();
  });

  it('a login whose result comes at the last question, 20 seconds after the way back, is connected', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const from = Date.now();
    const answer = logins[0]!;
    logins = [
      async () => {
        // An answer takes a moment, so the questions do not go out at round times.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return Date.now() - from >= 19_000 ? answer() : login('pending');
      },
    ];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open();
    for (let asks = 0; asks < 9; asks++) await later(2600);
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
    expect(screen.queryByText(/was not finished/)).toBeNull();
  });

  it('after a reload, Try again takes the place of the note', async () => {
    rememberLogin({ state: STATE, platform: 'google', again: false, told: true });
    comeBackTo('');
    open();
    const google = await row('Google Ads');
    await google.findByText(/was not finished/);
    logins = [() => Response.json({ url: '#login', state: 'b'.repeat(32) })];
    fireEvent.click(google.getByRole('button', { name: /^Try again/ }));
    expect(google.queryByText(/was not finished/)).toBeNull();
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: 'b'.repeat(32), told: false }));
  });

  it('a Reconnect that a second tab looked at stays a Reconnect: the choice does not open when it ends', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'reconnect', customerId: '123' }, ad('meta')] };
    logins = [() => login('pending')];
    rememberLogin({ state: STATE, platform: 'google', again: true });
    comeBackTo('');
    open();
    await (await row('Google Ads')).findByText(/was not finished/);
    cleanup();
    logins = [() => login('connected')];
    comeBackTo(`?connect=${STATE}`);
    open();
    await vi.waitFor(() => expect(startedLogin()).toBeNull());
    await vi.waitFor(async () => expect((await row('Google Ads')).queryByText(/Connecting your account/)).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Try again after a Reconnect that failed starts a Reconnect', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'reconnect', customerId: '123' }, ad('meta')] };
    logins = [() => login('failed', 'It ended'), () => Response.json({ url: '#login', state: 'b'.repeat(32) })];
    rememberLogin({ state: STATE, platform: 'google', again: true });
    comeBackTo(`?connect=${STATE}`);
    open();
    fireEvent.click(await (await row('Google Ads')).findByRole('button', { name: /^Try again/ }));
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: 'b'.repeat(32), again: true }));
  });

  it('Try again after a login for another account that failed is no Reconnect: the choice opens when it ends', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'reconnect', customerId: '123' }, ad('meta')] };
    logins = [() => login('failed', 'It ended'), () => Response.json({ url: '#login', state: 'b'.repeat(32) })];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo(`?connect=${STATE}`);
    open();
    fireEvent.click(await (await row('Google Ads')).findByRole('button', { name: /^Try again/ }));
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: 'b'.repeat(32), again: false }));
  });

  it('the result of one login does not forget another that started since', () => {
    rememberLogin({ state: 'b'.repeat(32), platform: 'meta', again: false });
    forgetLogin(STATE);
    expect(startedLogin()).toMatchObject({ platform: 'meta' });
  });

  it('a login that worked counts, also when the person opened Madison in another tab', async () => {
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    open();
    expect(await screen.findByRole('dialog', { name: 'Choose a Google Ads account' })).toBeTruthy();
  });

  it('Back that shows the page again from the browser cache asks how the login ended', async () => {
    logins = [() => login('pending')];
    comeBackTo('');
    open();
    await row('Google Ads');
    rememberLogin({ state: STATE, platform: 'google', again: false });
    const shown = new Event('pageshow');
    Object.defineProperty(shown, 'persisted', { value: true });
    act(() => void window.dispatchEvent(shown));
    expect(await (await row('Google Ads')).findByText(/was not finished/)).toBeTruthy();
  });

  it('the note goes away when the platform is connected after all', async () => {
    logins = [() => login('pending')];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <AdAccountsView canChange />
      </QueryClientProvider>,
    );
    const google = await row('Google Ads');
    await google.findByText(/was not finished/);
    current = { ...setup, ads: [{ ...ad('google'), state: 'not_chosen' }, ad('meta')] };
    await act(() => client.refetchQueries({ queryKey: ['madison-setup'] }));
    await vi.waitFor(() => expect(google.queryByText(/was not finished/)).toBeNull());
    // It is over, not only hidden: a login that ends later has nothing to do with it.
    current = { ...setup, ads: [{ ...ad('google'), state: 'reconnect' }, ad('meta')] };
    await act(() => client.refetchQueries({ queryKey: ['madison-setup'] }));
    await google.findByRole('button', { name: 'Reconnect Google Ads' });
    expect(google.queryByText(/was not finished/)).toBeNull();
  });
});
