import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ readAgentState: vi.fn(), company: { accounts: undefined as unknown } }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../services/agent-client', () => ({ readAgentState: h.readAgentState }));
vi.mock('../company-config', async (original) => ({
  ...(await original<typeof import('../company-config')>()),
  companyConfig: () => ({ workspace: { id: 'zernio' }, schedules: {}, accounts: h.company.accounts }),
}));

import { isSetupProven } from '../setup/contract';
import { storyOf } from '../setup/story';
import { forgetAdAccountNames } from '../setup/ad-account-list';
import { readSetup } from '../setup/read-setup';

const KEY = 'sk_fake_key';
const claude = { state: 'ok', setup: 'computer', kind: 'login', setting: null };
const google = { platform: 'google', customerId: '1234567890', socialAccountId: 'conn-google', profileId: 'profile-1' };
const meta = { ...google, platform: 'meta', socialAccountId: 'fb-login' };
const health = (id: string, over: object = {}) => ({
  id,
  platform: 'googleads',
  username: 'acme',
  displayName: 'Acme Ads',
  needsReconnect: false,
  issues: [],
  ...over,
});
const fetchMock = vi.fn<typeof fetch>();
/** A fake Zernio: the ads connections of each platform, or a status that refuses. */
const refused = (status: number) => Response.json({ error: { code: 'x', message: 'refused' } }, { status });
/** A fake Zernio: the connections its key reaches, and a status for each call that it refuses. */
const zernio = (
  connections: { id: string; platform: string }[],
  refuse: (path: string, platform: string | null) => number | undefined = () => undefined,
) =>
  fetchMock.mockImplementation(async (url) => {
    const { pathname, searchParams } = new URL(String(url));
    const platform = searchParams.get('platform');
    const status = refuse(pathname, platform);
    if (status) return refused(status);
    if (pathname === '/v2/account-health')
      return Response.json({
        data: connections.filter((one) => one.platform === platform),
        pagination: { nextCursor: null, hasMore: false },
      });
    const found = connections.find(({ id }) => pathname === `/v2/accounts/${id}/health`);
    return found ? Response.json(found) : refused(404);
  });
const states = ({ ads }: Awaited<ReturnType<typeof readSetup>>) => ads.map(({ state }) => state);

beforeEach(() => {
  vi.resetAllMocks();
  forgetAdAccountNames();
  vi.stubGlobal('fetch', fetchMock);
  h.readAgentState.mockResolvedValue({ login: claude, claudeCode: { installed: true, version: '2.1.346' }, zernioKey: true });
  h.company.accounts = [google];
});
afterEach(() => vi.unstubAllGlobals());

/** A fake Zernio that also lists the ad accounts of the Google connection. */
const withAdAccounts = (rows: { platformAdAccountId: string; name: string | null }[]) => {
  const base = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) =>
    new URL(String(url)).pathname === '/v2/ad-accounts'
      ? Response.json({
          data: rows.map((row) => ({ businessName: null, currency: 'USD', timezone: 'UTC', ...row })),
          pagination: { nextCursor: null },
        })
      : base(url, init),
  );
};
const adAccountCalls = () => fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/ad-accounts').length;

describe('readSetup', () => {
  describe('the name of the chosen ad account', () => {
    it('is the name that Zernio lists for the id in the settings, apart from the name of the connection', async () => {
      zernio([health('conn-google')]);
      withAdAccounts([
        { platformAdAccountId: '987-654-3210', name: 'Example Other' },
        { platformAdAccountId: '123-456-7890', name: ' Example Shop ' },
      ]);
      const { ads } = await readSetup({ ZERNIO_API_KEY: KEY });
      expect(ads[0]).toMatchObject({ customerId: '1234567890', name: 'Acme Ads', adAccountName: 'Example Shop' });
    });
    it('is asked for one time, not at each look at the set-up page', async () => {
      zernio([health('conn-google')]);
      withAdAccounts([{ platformAdAccountId: '123-456-7890', name: 'Example Shop' }]);
      await readSetup({ ZERNIO_API_KEY: KEY });
      await readSetup({ ZERNIO_API_KEY: KEY });
      expect(adAccountCalls()).toBe(1);
    });
    it('is null, with the connection still shown, when Zernio does not list the account or does not answer', async () => {
      zernio([health('conn-google')]);
      withAdAccounts([{ platformAdAccountId: '555-555-5555', name: 'Example Other' }]);
      expect((await readSetup({ ZERNIO_API_KEY: KEY })).ads[0]).toMatchObject({
        state: 'connected',
        name: 'Acme Ads',
        adAccountName: null,
      });
      forgetAdAccountNames();
      zernio([health('conn-google')], (path) => (path === '/v2/ad-accounts' ? 500 : undefined));
      const setup = await readSetup({ ZERNIO_API_KEY: KEY });
      expect(setup.ads[0]).toMatchObject({ state: 'connected', adAccountName: null });
      expect(setup).toMatchObject({ zernio: 'connected', complete: true });
    });
    it('is not looked up for a login that ended', async () => {
      zernio([health('conn-google', { needsReconnect: true })]);
      withAdAccounts([{ platformAdAccountId: '123-456-7890', name: 'Example Shop' }]);
      expect((await readSetup({ ZERNIO_API_KEY: KEY })).ads[0]).toMatchObject({ state: 'reconnect', adAccountName: null });
      expect(adAccountCalls()).toBe(0);
    });
    it('asks the list of the connection in the settings, for the ad accounts of Google', async () => {
      zernio([health('conn-google')]);
      withAdAccounts([{ platformAdAccountId: '123-456-7890', name: 'Example Shop' }]);
      await readSetup({ ZERNIO_API_KEY: KEY });
      const asked = new URL(String(fetchMock.mock.calls.find(([url]) => new URL(String(url)).pathname === '/v2/ad-accounts')![0]));
      expect([asked.searchParams.get('connectionId'), asked.searchParams.get('platform')]).toEqual(['conn-google', 'google']);
    });
  });
  it('is complete with a Claude login, a key that works and one ad platform', async () => {
    zernio([health('conn-google')]);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(setup).toMatchObject({
      claude,
      claudeCode: { installed: true, version: '2.1.346' },
      agentDown: false,
      zernio: 'connected',
      complete: true,
      attention: false,
    });
    expect(isSetupProven(setup)).toBe(true);
    expect(setup.ads).toEqual([
      { platform: 'google', state: 'connected', customerId: '1234567890', name: 'Acme Ads', adAccountName: null, issues: [] },
      { platform: 'meta', state: 'missing', customerId: null, name: null, adAccountName: null, issues: [] },
    ]);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.zernio.com/v2/accounts/conn-google/health');
    expect(JSON.stringify(setup)).not.toContain(KEY);
  });
  it.each([['no login', { ...claude, state: 'needed', kind: null }]])('is not complete with %s', async (_name, login) => {
    zernio([health('conn-google')]);
    h.readAgentState.mockResolvedValue({ login, zernioKey: null });
    expect((await readSetup({ ZERNIO_API_KEY: KEY })).complete).toBe(false);
  });
  it('asks Zernio nothing without a key', async () => {
    const setup = await readSetup({});
    expect(setup).toMatchObject({ zernio: 'no_key', complete: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('says when Zernio refuses the key', async () => {
    zernio([], () => 401);
    expect(await readSetup({ ZERNIO_API_KEY: KEY })).toMatchObject({ zernio: 'wrong_key', complete: false });
  });
  it('says that a key must be replaced when it may not read accounts and no ad account is chosen, and never waits for an answer', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ error: { code: 'insufficient_permissions', message: 'No' } }, { status: 403 }),
    );
    h.company.accounts = [];
    expect(await readSetup({ ZERNIO_API_KEY: KEY })).toMatchObject({ zernio: 'wrong_key', complete: false });
    h.company.accounts = [google];
    expect((await readSetup({ ZERNIO_API_KEY: KEY })).zernio).not.toBe('wrong_key');
    // Something in between, such as a company proxy, says nothing about the key.
    h.company.accounts = [];
    zernio([], () => 403);
    expect((await readSetup({ ZERNIO_API_KEY: KEY })).zernio).toBe('unknown');
  });
  it.each([
    ['a connection whose login ended', [google], [health('conn-google', { needsReconnect: true, issues: ['Token expired'] })], 'reconnect'],
    ['settings that name a connection the key does not reach', [google], [health('another')], 'not_found'],
    ['settings that name a connection of another platform', [google], [health('conn-google', { platform: 'tiktok' })], 'not_found'],
    ['a connection with no ad account in the settings', undefined, [health('conn-google')], 'not_chosen'],
    ['nothing at all', undefined, [], 'missing'],
    // A new install: `accounts: []`. It is "no account chosen", never a connection that is not found.
    ['a connection with an empty list of ad accounts', [], [health('conn-google')], 'not_chosen'],
    ['nothing at all, with an empty list of ad accounts', [], [], 'missing'],
  ])('tells %s apart', async (_name, accounts, connections, state) => {
    h.company.accounts = accounts;
    zernio(connections);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)[0]).toBe(state);
    expect(setup.complete).toBe(false);
  });
  it('accepts the Facebook login that the Meta ads go through', async () => {
    h.company.accounts = [meta];
    zernio([health('fb-login', { platform: 'facebook' })]);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)).toEqual(['missing', 'connected']);
    expect(setup.complete).toBe(true);
  });
  it.each([400, 404])('shows the steps when Zernio answers %i for the ids of the example company', async (status) => {
    h.company.accounts = [google, meta];
    zernio([], () => status);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)).toEqual(['not_found', 'not_found']);
    expect(setup).toMatchObject({ zernio: 'connected', complete: false });
  });
  it('counts a chosen account as done with a key that may read ads and not accounts', async () => {
    zernio([], () => 403);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)).toEqual(['no_access', 'unknown']);
    expect(setup).toMatchObject({ zernio: 'connected', complete: true, attention: false });
    expect(isSetupProven(setup)).toBe(true);
  });
  it.each([403, 404])('takes a %i that is not from Zernio as no answer', async (status) => {
    fetchMock.mockImplementation(async () => new Response('<html>Blocked by the company</html>', { status }));
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(setup).toMatchObject({ zernio: 'unknown', complete: true });
    expect(isSetupProven(setup)).toBe(false);
  });
  it('asks for attention, and is not done, while the agent service has no key', async () => {
    h.readAgentState.mockResolvedValue({ login: claude, zernioKey: false });
    zernio([health('conn-google')]);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(setup).toMatchObject({ zernio: 'connected', agentHasKey: false, complete: true, attention: true });
    expect(isSetupProven(setup)).toBe(false);
  });
  it('asks for attention when a second platform of the settings stops working', async () => {
    h.company.accounts = [google, meta];
    zernio([health('conn-google'), health('fb-login', { platform: 'metaads', needsReconnect: true })]);
    expect(await readSetup({ ZERNIO_API_KEY: KEY })).toMatchObject({ complete: true, attention: true });
  });
  it('asks for attention, and is still done, when a chosen ad account works but Zernio lists issues for it', async () => {
    zernio([health('conn-google', { issues: ['The billing of this ad account failed.'] })]);
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(setup.ads[0]).toMatchObject({ state: 'connected', issues: ['The billing of this ad account failed.'] });
    expect(setup).toMatchObject({ complete: true, attention: true });
  });
  it('asks for no attention for a connected ad account with no issues', async () => {
    zernio([health('conn-google')]);
    expect(await readSetup({ ZERNIO_API_KEY: KEY })).toMatchObject({ complete: true, attention: false });
  });
  it('reads one platform when the other gives no answer', async () => {
    zernio([health('conn-google')], (_path, platform) => (platform === 'metaads' ? 500 : undefined));
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)).toEqual(['connected', 'unknown']);
    expect(setup).toMatchObject({ zernio: 'connected', complete: true });
  });
  it('is not complete with no ad account chosen, also while Zernio does not answer: as the set-up page', async () => {
    h.company.accounts = [];
    fetchMock.mockRejectedValue(new Error('offline'));
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(states(setup)).toEqual(['unknown', 'unknown']);
    expect(setup).toMatchObject({ zernio: 'unknown', complete: false, attention: true });
    const connect = storyOf({ record: { outcomes: {}, brainRun: null }, live: setup }).steps.find(({ id }) => id === 'connect');
    expect(connect?.ready).toBe(setup.complete);
  });
  it('does not hide the app when a service gives no answer', async () => {
    h.readAgentState.mockRejectedValue(new Error('refused'));
    fetchMock.mockRejectedValue(new Error('offline'));
    const setup = await readSetup({ ZERNIO_API_KEY: KEY });
    expect(setup).toMatchObject({ claude: null, claudeCode: null, agentDown: true, zernio: 'unknown', complete: true, attention: true });
    expect(isSetupProven(setup)).toBe(false);
    expect(states(setup)).toEqual(['unknown', 'unknown']);
  });
  it('sends the key to a test server when ZERNIO_URL names one', async () => {
    zernio([]);
    await readSetup({ ZERNIO_STAFF_API_KEY: KEY, ZERNIO_URL: 'http://127.0.0.1:4010' });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^http:\/\/127\.0\.0\.1:4010\/v2\/accounts\/conn-google\/health$/);
  });
});
