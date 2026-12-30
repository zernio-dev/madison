// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, type RenderOptions, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';

import { AdAccountsView } from '../ad-accounts/AdAccountsView';
import { toast } from '@/components/ui/sonner';
import { AccessBar } from '../settings/AccessBar';
import { SetupPage } from './SetupPage';
import { forgetLogin, rememberLogin, startedLogin } from './started-login';

vi.mock('next/navigation', () => ({
  usePathname: () => '/ad-accounts',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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
  inUse: true,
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

  it.each([
    ['the owner', 'allow', true, ['Allow changes']],
    ['a person who is a member now', undefined, false, ['Contact support']],
  ])('refused by rights: %s gets the way that they can go', async (_name, zernioPage, canChange, ways) => {
    logins = [() => Response.json({ platform: 'google', status: 'failed', message: 'What to do.', zernioPage })];
    comeBackTo(`?connect=${STATE}`);
    // The row of a member is there only with a login of the platform.
    current = { ...setup, ads: [{ ...ad('google'), state: 'connected', customerId: '123', name: 'Acme' }, ad('meta')] };
    open(<AdAccountsView canChange={canChange} />);
    const problem = within(await screen.findByRole('alert'));
    expect(problem.getByText('Google Ads is not connected. What to do.')).toBeTruthy();
    expect([...problem.queryAllByRole('button'), ...problem.queryAllByRole('link')].map(({ textContent }) => textContent)).toEqual(ways);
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

  it.each([
    ['google', 'Google Ads', 'connected'],
    ['google', 'Google Ads', 'not_chosen'],
    ['meta', 'Meta Ads', 'connected'],
    ['meta', 'Meta Ads', 'not_chosen'],
  ] as const)('a login beside one that works: only the new one is not connected (%s, %s, %s)', async (platform, name, state) => {
    const customerId = state === 'connected' ? '123' : null;
    current = { ...setup, ads: setup.ads.map((one) => (one.platform === platform ? { ...one, state, customerId } : one)) };
    logins = [() => Response.json({ url: '#login', state: STATE }), () => login('failed', 'You did not allow it', platform)];
    open();
    await userEvent.click((await row(name)).getByRole('button', { name: /^More for / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Connect another account' }));
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: STATE }));
    cleanup();
    comeBackTo(`?connect=${STATE}`);
    open();
    expect((await (await row(name)).findByRole('alert')).textContent).toContain(
      `The new ${name} login is not connected. You did not allow it`,
    );
  });

  it.each([
    ['google', 'Google Ads'],
    ['meta', 'Meta Ads'],
  ] as const)('the first login of a platform: the platform itself is not connected (%s)', async (platform, name) => {
    logins = [() => Response.json({ url: '#login', state: STATE }), () => login('failed', 'You did not allow it', platform)];
    open();
    await userEvent.click((await row(name)).getByRole('button', { name: `Connect ${name}` }));
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: STATE }));
    cleanup();
    comeBackTo(`?connect=${STATE}`);
    open();
    const { textContent } = await (await row(name)).findByRole('alert');
    expect(textContent).toContain(`${name} is not connected. You did not allow it`);
    expect(textContent).not.toContain('The new');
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
    const error = 'Your Zernio connection has ended. Connect again: your settings stay.';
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

describe('back from a new login of an ad account that is chosen already', () => {
  const ENDED: AdsConnection = { ...ad('google'), state: 'reconnect', customerId: '123' };
  const WORKS: AdsConnection = { ...ENDED, state: 'connected', adAccountName: 'Acme' };
  const worked = (more: object = {}) => Response.json({ platform: 'google', status: 'connected', message: null, ...more });
  const STILL_USES =
    'The new login is connected, but ad account 123 still uses the one that ended. Try again with the login of this ad account.';
  /** Each state that the row shows, in order. */
  let states: string[];
  let watch: MutationObserver;
  const scrolls = vi.fn();
  /** `then`: what each look at Zernio answers after the first one of the page. `quick`: that first one did not wait for Zernio. */
  const back = (then = async () => Response.json(current), quick = false, page?: ReactElement) => {
    current = { ...setup, ads: [ENDED, ad('meta')] };
    let first = true;
    setupAnswers = () => {
      if (!first) return then();
      first = false;
      return Promise.resolve(Response.json(quick ? { ...current, later: true } : current));
    };
    rememberLogin({ state: STATE, platform: 'google', again: true });
    comeBackTo(`?connect=${STATE}&connected=googleads`);
    open(page);
  };
  const said = vi.spyOn(toast, 'success');
  const saysBack = () =>
    vi.waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith('Google Ads is connected again.', { duration: 4000 }));
  const settled = () => vi.waitFor(() => expect(screen.queryByText('Connecting your account…')).toBeNull(), { timeout: 5000 });

  beforeEach(() => {
    states = [];
    watch = new MutationObserver(() => {
      const shown = screen.queryByRole('group', { name: 'Google Ads' });
      for (const label of ['Connection ended', 'Connected', 'Old connection'])
        if (shown && within(shown).queryByText(label) && states.at(-1) !== label) states.push(label);
    });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    accounts = () => Response.json({ adAccounts: [{ ...ACME, loginEnded: true }] });
    scrolls.mockClear();
    said.mockClear();
    Object.assign(Element.prototype, { scrollIntoView: scrolls });
  });
  afterEach(() => {
    watch.disconnect();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('it worked: says so once Zernio shows the login of this ad account as working', async () => {
    let answer: () => void = () => {};
    logins = [() => worked({ ofChosen: true })];
    back(() => new Promise((resolve) => (answer = () => resolve(Response.json({ ...current, ads: [WORKS, ad('meta')] })))));
    const google = await row('Google Ads');
    await google.findByText('Connecting your account…');
    await vi.waitFor(() => expect(asked.filter((url) => url === '/api/setup').length).toBeGreaterThan(1));
    // The login ended well, and nobody has looked at the ad account yet.
    expect(said).not.toHaveBeenCalled();
    expect(google.queryByText('Connected')).toBeNull();
    act(() => answer());
    await saysBack();
    expect((await row('Google Ads')).getByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(scrolls).not.toHaveBeenCalled();
  });

  it.each([
    ['another login', { ofChosen: false }, STILL_USES],
    [
      'Zernio does not say which',
      {},
      'The new login is connected, but ad account 123 still needs its own login. Try again with the login of this ad account.',
    ],
    [
      'the same login, that Zernio still has as ended',
      { ofChosen: true },
      'Zernio still says that the Google Ads connection has ended. Try again.',
    ],
  ])('the ad account has the ended login all the same: %s', async (_name, more, text) => {
    // The row is there before the login has its answer, and Zernio needs a moment for the look after it.
    let answer: () => void = () => {};
    logins = [
      () => new Promise((resolve) => (answer = () => resolve(worked(more)))),
      () => Response.json({ url: '#login', state: 'b'.repeat(32) }),
    ];
    back(() => new Promise((resolve) => setTimeout(() => resolve(Response.json(current)), 50)));
    await (await row('Google Ads')).findByText('Connection ended');
    act(() => answer());
    expect(await screen.findByText(text)).toBeTruthy();
    // At no moment it looked as if the ad account was back.
    expect(states).toEqual(['Connection ended']);
    expect(said).not.toHaveBeenCalled();
    expect(scrolls).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    fireEvent.click((await row('Google Ads')).getByRole('button', { name: /^Try again/ }));
    await vi.waitFor(() => expect(startedLogin()).toMatchObject({ state: 'b'.repeat(32), again: true }));
  });

  it('keeps the problem and its button while the list of ad accounts is read again, when the person comes back to the window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    logins = [() => worked({ ofChosen: false })];
    back();
    await screen.findByText(STILL_USES);
    const lists = () => asked.filter((url) => url.startsWith('/api/setup/ad-accounts')).length;
    const before = lists();
    accounts = () => new Promise<Response>(() => {});
    await later(40_000);
    act(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await vi.waitFor(() => expect(lists()).toBeGreaterThan(before));
    await later(1000);
    expect(screen.getByText(STILL_USES)).toBeTruthy();
    const again = (await row('Google Ads')).getByRole('button', { name: /^Try again/ });
    expect(again.hasAttribute('disabled') || again.getAttribute('aria-busy') === 'true').toBe(false);
    vi.useRealTimers();
  });

  it('another login that reaches the ad account: offers the switch, and no other login', async () => {
    // The list that the page asked for before the login ended never comes. The one after it has the new connection.
    const reaches = () => Response.json({ adAccounts: [{ ...ACME, inUse: undefined, connectionId: 'd'.repeat(24) }] });
    const lists = [
      () => new Promise<Response>(() => {}),
      () => new Promise<Response>((resolve) => setTimeout(() => resolve(reaches()), 50)),
    ];
    accounts = () => (lists.length > 1 ? lists.shift()! : lists[0]!)();
    let answer: () => void = () => {};
    logins = [() => new Promise((resolve) => (answer = () => resolve(worked({ ofChosen: false }))))];
    back();
    await (await row('Google Ads')).findByText('Connection ended');
    await vi.waitFor(() => expect(lists).toHaveLength(1));
    let told = false;
    const tells = new MutationObserver(() => (told ||= screen.queryByText(STILL_USES) !== null));
    tells.observe(document.body, { subtree: true, childList: true, characterData: true });
    act(() => answer());
    expect(await (await row('Google Ads')).findByRole('button', { name: 'Switch connection of Google Ads' })).toBeTruthy();
    await settled();
    tells.disconnect();
    // Not for a moment either.
    expect(told).toBe(false);
    expect(screen.queryByText(STILL_USES)).toBeNull();
    expect(states).toEqual(['Connection ended', 'Old connection']);
  });

  it.each([
    ['a full look before it', false],
    ['a quick look before it, that says nothing about the new login', true],
  ])('the look at the ad account has no answer: says so, and Try again only looks again: %s', async (_name, quick) => {
    logins = [() => worked({ ofChosen: false })];
    back(async () => Response.json({ error: 'down' }, { status: 502 }), quick);
    const google = await row('Google Ads');
    expect(await google.findByText('Madison could not check the Google Ads login. Try again.')).toBeTruthy();
    expect(said).not.toHaveBeenCalled();
    current = { ...current, ads: [WORKS, ad('meta')] };
    setupAnswers = async () => Response.json(current);
    fireEvent.click(google.getByRole('button', { name: /^Try again/ }));
    await saysBack();
    expect(looks()).toHaveLength(1);
  });

  it.each([
    [
      'the person did not allow it',
      { message: 'access_denied', denied: true },
      'The new Google Ads login is not connected, because access was not allowed. Try again and allow access to your ad accounts.',
    ],
    ['the platform refused', { message: 'Google said no.' }, 'The new Google Ads login is not connected. Google said no.'],
  ])('it failed: %s', async (_name, more, text) => {
    logins = [() => Response.json({ platform: 'google', status: 'failed', ...more })];
    back();
    expect(await (await row('Google Ads')).findByText(text)).toBeTruthy();
    expect(states).toEqual(['Connection ended']);
    expect(scrolls).toHaveBeenCalledOnce();
  });

  describe('with the bar over the page, that has the same login', () => {
    const page = (
      <AccessBar>
        <AdAccountsView canChange />
      </AccessBar>
    );
    const BAR = 'Your Google Ads connection has ended. Madison can’t check these ads.';
    beforeEach(() => {
      const others = globalThis.fetch;
      const zernioLogin = {
        state: 'connected',
        workspaceName: 'Acme',
        mayWrite: true,
        readOnlyChosen: false,
        barClosed: false,
        connectedBy: 'u',
      };
      const keys = { keys: {}, model: { provider: 'claude', model: null }, canStore: true, canChange: true, zernioLogin };
      vi.stubGlobal('fetch', async (...ask: Parameters<typeof fetch>) =>
        String(ask[0]) === '/api/settings/keys' ? Response.json(keys) : others(...ask),
      );
    });

    it('it worked: the bar goes with the ended login of the row', async () => {
      let answer: () => void = () => {};
      logins = [() => new Promise((resolve) => (answer = () => resolve(worked({ ofChosen: true }))))];
      back(async () => Response.json({ ...current, ads: [WORKS, ad('meta')] }), false, page);
      await screen.findByText(BAR);
      act(() => answer());
      await saysBack();
      await vi.waitFor(() => expect(screen.queryByText(BAR)).toBeNull());
      expect((await row('Google Ads')).getByText('Connected')).toBeTruthy();
    });

    it('another login: the bar stays, and the row says why', async () => {
      logins = [() => worked({ ofChosen: false })];
      back(undefined, false, page);
      expect(await screen.findByText(STILL_USES)).toBeTruthy();
      expect(await screen.findByText(BAR)).toBeTruthy();
      expect(said).not.toHaveBeenCalled();
    });
  });

  it('does not move the page of a person who scrolled it already', async () => {
    let answer: (response: Response) => void = () => {};
    logins = [() => new Promise<Response>((resolve) => (answer = resolve))];
    back();
    await row('Google Ads');
    fireEvent.scroll(document.body.firstElementChild!);
    answer(login('failed', 'Google said no.'));
    expect(await screen.findByText('The new Google Ads login is not connected. Google said no.')).toBeTruthy();
    expect(scrolls).not.toHaveBeenCalled();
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

  it('a login that was not finished is told on an ad account that Madison no longer finds: it still needs one', async () => {
    current = { ...setup, ads: [{ ...ad('google'), state: 'not_found', customerId: '123' }, ad('meta')] };
    logins = [() => login('pending')];
    rememberLogin({ state: STATE, platform: 'google', again: false });
    comeBackTo('');
    open();
    expect(await (await row('Google Ads')).findByText('The Google Ads login was not finished.')).toBeTruthy();
    expect((await row('Google Ads')).getByRole('button', { name: /^Try again/ })).toBeTruthy();
  });

  it.each(['not_chosen', 'connected', 'no_access'] as const)(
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
