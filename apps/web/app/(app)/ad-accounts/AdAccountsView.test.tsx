// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { AccountDetails } from '@madison/core/madison/setup/account-details-contract';

vi.mock('next/navigation', () => ({
  usePathname: () => '/ad-accounts',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

import { AdAccountsView } from './AdAccountsView';
import { ACCOUNT_DETAILS_KEY } from './use-ad-accounts';

/** A notice is one paragraph: its headline, then the rest. */
const notice = (text: RegExp) => (_: string, node: Element | null) => node?.tagName === 'P' && text.test(node.textContent ?? '');

const ad = (platform: 'google' | 'meta', over: Partial<AdsConnection> = {}): AdsConnection => ({
  platform,
  state: 'missing',
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
  ...over,
});
const google = (over: Partial<AdsConnection> = {}) =>
  ad('google', { state: 'connected', customerId: '123-456', adAccountName: 'Acme Shop', name: 'Acme login', ...over });
const detail = (over: Partial<AccountDetails> = {}): AccountDetails => ({
  platform: 'google',
  customerId: '123-456',
  monitored: true,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  lastCheckAt: '2026-12-21T09:07:00.000Z',
  spend: { amount: 1234.5, from: '2026-12-14', to: '2026-12-20' },
  ...over,
});

let setup: Partial<SetupAnswer> | null;
let details: AccountDetails[] | null;
const choice = (customerId: string, name: string) => ({
  customerId,
  name,
  businessName: null,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  connectionId: 'c1',
  inUse: true,
});
/** What the page asked the server to save. */
const saves = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url, init]) => url === '/api/setup/ad-accounts' && init?.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
const open = (canChange = true) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdAccountsView canChange={canChange} />
    </QueryClientProvider>,
  );
  return client;
};
const row = async (name: string) => within(await screen.findByRole('group', { name }));
const buttons = (group: ReturnType<typeof within>) =>
  group.queryAllByRole('button').map((button: HTMLElement) => button.getAttribute('aria-label') ?? button.textContent);

beforeEach(() => {
  vi.stubEnv('TZ', 'America/New_York');
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-21T12:00:00Z') });
  localStorage.clear();
  setup = { zernio: 'connected', ads: [google(), ad('meta')] };
  details = [detail()];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/setup')
        return setup
          ? Response.json(setup)
          : Response.json({ error: 'Something went wrong. Try again. (Error ID: AB12CD34)' }, { status: 502 });
      if (url === '/api/ad-accounts')
        return details ? Response.json({ accounts: details }) : Response.json({ error: 'x' }, { status: 500 });
      if (url.startsWith('/api/setup/ad-accounts') && init?.method === 'PUT') return Response.json({ ok: true, agentKnows: true });
      if (url === '/api/setup/ad-accounts?platform=google')
        return Response.json({ adAccounts: [choice('123-456', 'Acme Shop'), choice('777', 'Beta Shop')] });
      return Response.json({}, { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the Ad accounts page', () => {
  it('shows what the data has of a connected ad account', async () => {
    open();
    const shown = await row('Google Ads');
    expect(shown.getByText('Acme Shop')).toBeTruthy();
    expect(shown.getByText('123-456 · Acme login')).toBeTruthy();
    expect(shown.getByText('Connected')).toBeTruthy();
    const facts = Object.fromEntries((await shown.findAllByRole('term')).map((term) => [term.textContent, term.nextSibling?.textContent]));
    expect(facts).toEqual({
      Monitored: 'Yes',
      Currency: 'EUR',
      'Time zone': 'Europe/Madrid',
      'Last check': expect.stringMatching(/21 Dec.*04:07/),
      'Spend, last 7 days': '1,234.50 EUR',
    });
    expect(buttons(shown)).toEqual(['Change ad account', 'More for Google Ads']);
  });
  it('hides the spend before the first daily check, and names the days of figures that are older', async () => {
    details = [detail({ lastCheckAt: null, spend: null })];
    open();
    expect(await screen.findByText('None yet')).toBeTruthy();
    expect(screen.queryByText(/^Spend/)).toBeNull();
    cleanup();
    details = [detail({ spend: { amount: 5, from: '2026-11-24', to: '2026-11-30' } })];
    open();
    expect(await screen.findByText('Spend, 24 to 30 Nov')).toBeTruthy();
  });
  it('gives a login with no ad account a clear state and one button', async () => {
    setup = { zernio: 'connected', ads: [ad('google', { state: 'not_chosen' }), ad('meta')] };
    open();
    const shown = await row('Google Ads');
    expect(shown.getByText('Not monitored')).toBeTruthy();
    expect(buttons(shown)).toEqual(['Choose ad account', 'More for Google Ads']);
  });
  it('leads on from a login that ended with Reconnect, and keeps the change in the menu', async () => {
    setup = { zernio: 'connected', ads: [google({ state: 'reconnect' }), ad('meta')] };
    open();
    const shown = await row('Google Ads');
    expect(shown.getByText('Connection ended')).toBeTruthy();
    // Madison cannot watch it now.
    expect(await shown.findByText('Paused')).toBeTruthy();
    expect(shown.queryByText('Your Google Ads connection has ended.')).toBeNull();
    expect(buttons(shown)).toEqual(['Reconnect Google Ads', 'More for Google Ads']);
    await userEvent.click(shown.getByRole('button', { name: 'More for Google Ads' }));
    expect(await screen.findByRole('menuitem', { name: 'Change ad account' })).toBeTruthy();
  });
  it.each([
    ['no_access', 'connected', 'Yes'],
    ['not_found', 'connected', 'Paused'],
    ['unknown', 'unknown', 'Yes'],
    ['unknown', 'wrong_key', 'Paused'],
    ['unknown', 'no_key', 'Paused'],
  ] as const)('says whether Madison watches the account: %s, and Zernio is %s', async (state, zernio, monitored) => {
    setup = { zernio, ads: [google({ state }), ad('meta', { state: 'unknown' })] };
    open();
    const shown = await row('Google Ads');
    expect((await shown.findByText('Monitored')).nextSibling?.textContent).toBe(monitored);
  });
  it('leads on from a removed connection with Connect, and says that the checks are stopped, then that they start soon', async () => {
    details = [detail({ stopped: true })];
    setup = { zernio: 'connected', ads: [google({ state: 'not_found' }), ad('meta')] };
    open();
    const shown = await row('Google Ads');
    expect(shown.getByText('Not connected')).toBeTruthy();
    expect(shown.getByText('Madison no longer finds this connection in Zernio.')).toBeTruthy();
    expect(await shown.findByText('Stopped')).toBeTruthy();
    expect(buttons(shown)).toEqual(['Connect Google Ads', 'More for Google Ads']);
    cleanup();
    setup = { zernio: 'connected', ads: [google({ state: 'connected' }), ad('meta')] };
    open();
    expect(await (await row('Google Ads')).findByText('Starts soon')).toBeTruthy();
  });
  it('keeps the last facts beside the error when a later read of them fails', async () => {
    const client = open();
    expect(await screen.findByText('Europe/Madrid')).toBeTruthy();
    details = null;
    await act(() => client.refetchQueries({ queryKey: ACCOUNT_DETAILS_KEY }));
    expect(await screen.findByText(/The last checks and the spend are missing/)).toBeTruthy();
    expect(screen.getByText('Europe/Madrid')).toBeTruthy();
  });
  it('changes the ad account only after a confirm that names both and says what is lost', async () => {
    open();
    const pick = async (name: RegExp) => {
      fireEvent.click((await row('Google Ads')).getByRole('button', { name: 'Change ad account' }));
      fireEvent.click(await screen.findByRole('option', { name }));
    };
    await pick(/Beta Shop/);
    const confirm = within(await screen.findByRole('dialog', { name: 'Watch Beta Shop instead of Acme Shop?' }));
    expect(confirm.getByText(/stops watching Acme Shop\. Its target, limits and competitors are removed/)).toBeTruthy();
    fireEvent.click(confirm.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saves()).toEqual([]);
    await pick(/Beta Shop/);
    fireEvent.click(await screen.findByRole('button', { name: 'Change ad account' }));
    await vi.waitFor(() => expect(saves()).toEqual([expect.objectContaining({ customerId: '777' })]));
    cleanup();
    // The ad account of now loses nothing, so it is saved with no question.
    open();
    await pick(/Acme Shop/);
    await vi.waitFor(() => expect(saves()).toHaveLength(2));
  });
  it('lets an owner connect a platform with no login, also when none is connected', async () => {
    open();
    expect(buttons(await row('Meta Ads'))).toEqual(['Connect Meta Ads']);
    // The name of the platform stands beside the button, so the button does not show it again.
    expect((await row('Meta Ads')).getByRole('button', { name: 'Connect Meta Ads' }).textContent).toBe('Connect');
    cleanup();
    setup = { zernio: 'connected', ads: [ad('google'), ad('meta')] };
    open();
    expect(await screen.findByText('No ad account is connected yet.')).toBeTruthy();
    expect(buttons(await row('Google Ads'))).toEqual(['Connect Google Ads']);
  });
  it('gives a member the same information with no button, and only the connected accounts', async () => {
    setup = { zernio: 'connected', ads: [google({ state: 'reconnect' }), ad('meta')] };
    open(false);
    const shown = await row('Google Ads');
    expect(await shown.findByText('Europe/Madrid')).toBeTruthy();
    expect(shown.getByText('Connection ended')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('group', { name: 'Meta Ads' })).toBeNull();
    cleanup();
    setup = { zernio: 'connected', ads: [ad('google'), ad('meta')] };
    open(false);
    expect(await screen.findByText('No ad account is connected yet. The owner of the workspace connects them.')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
  it.each([
    [true, 'no_key', 'Madison has no Zernio key yet.', 'Open the set-up', '/setup'],
    [true, 'wrong_key', 'Zernio refuses the key of this Madison.', 'Open Settings', '/settings#key-zernio'],
    [false, 'no_key', 'Madison is not connected to Zernio.', 'Open the set-up', '/setup'],
    [false, 'wrong_key', 'Zernio does not accept this Madison any more.', 'Open Settings', '/settings'],
  ] as const)('leads an owner to Zernio when it is the problem: cloud %s, %s', async (cloud, zernio, text, link, href) => {
    setup = { ...(cloud ? { cloud } : {}), zernio, ads: [ad('google', { state: 'unknown' }), ad('meta', { state: 'unknown' })] };
    open();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('link', { name: link }).getAttribute('href')).toBe(href);
    expect(screen.queryByRole('group', { name: 'Google Ads' })).toBeNull();
    cleanup();
    open(false);
    expect(await screen.findByText(notice(new RegExp(`${text} The owner`)))).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('keeps the accounts in view when only its own details, or Zernio, do not answer', async () => {
    details = null;
    open();
    expect(await screen.findByText(/The last checks and the spend are missing/)).toBeTruthy();
    expect((await row('Google Ads')).getByText('Acme Shop')).toBeTruthy();
    details = [detail()];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Europe/Madrid')).toBeTruthy();
    cleanup();
    setup = { zernio: 'unknown', ads: [google({ state: 'unknown', adAccountName: null, name: null }), ad('meta', { state: 'unknown' })] };
    open();
    expect(await screen.findByText(/Zernio does not answer/)).toBeTruthy();
    expect(await (await row('Google Ads')).findByText('Europe/Madrid')).toBeTruthy();
  });
  it('in the cloud finds a new login when the person comes back to the tab, and has Check again only for a look that failed', async () => {
    const comeBack = () => fireEvent(window, new Event('visibilitychange'));
    const failed = 'Madison could not check your ad accounts.';
    setup = { cloud: true, zernio: 'connected', ads: [google(), ad('meta')] };
    open();
    expect((await row('Meta Ads')).getByRole('button', { name: 'Connect Meta Ads' })).toBeTruthy();
    expect(screen.queryByText(failed)).toBeNull();
    setup = null;
    comeBack();
    expect(await screen.findByText(failed)).toBeTruthy();
    setup = { cloud: true, zernio: 'connected', ads: [google(), ad('meta', { state: 'not_chosen' })] };
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByText(failed)).toBeNull());
    expect((await row('Meta Ads')).getByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    cleanup();
    // Zernio answers for one platform only.
    setup = { cloud: true, zernio: 'connected', ads: [google(), ad('meta', { state: 'unknown' })] };
    open();
    expect(await screen.findByText(failed)).toBeTruthy();
    cleanup();
    open(false);
    await row('Google Ads');
    expect(screen.queryByText(failed)).toBeNull();
  });
  it('has Check again while no ad account is connected and the page does not look often any more', async () => {
    setup = { attention: true, zernio: 'connected', ads: [ad('google'), ad('meta')] };
    open();
    expect(await screen.findByText('No ad account is connected yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(11 * 60 * 1000));
    setup = { attention: true, zernio: 'connected', ads: [ad('google', { state: 'not_chosen' }), ad('meta')] };
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('button', { name: 'Choose ad account' })).toBeTruthy();
    expect(screen.queryByText('Madison could not check your ad accounts.')).toBeNull();
  });
  it('says that it checks, and not that Zernio gives no answer, while the first look did not wait for Zernio', async () => {
    const checking = { state: 'unknown' as const, checking: true as const };
    setup = { cloud: true, zernio: 'unknown', ads: [google(checking), ad('meta', checking)] };
    open();
    expect((await row('Google Ads')).getByText('Checking…')).toBeTruthy();
    expect(screen.queryByText(/does not answer/)).toBeNull();
    expect(screen.queryByRole('button', { name: /again/i })).toBeNull();
  });
  it('says so when the ad accounts cannot be read at all', async () => {
    setup = null;
    open();
    expect(await screen.findByText('Madison could not load your ad accounts. (Error ID: AB12CD34)')).toBeTruthy();
  });
});
