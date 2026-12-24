import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ readAgentState: vi.fn(), hadModel: vi.fn(), company: { accounts: undefined as unknown } }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../services/agent-client', () => ({ readAgentState: h.readAgentState }));
vi.mock('../setup/had-model', async (original) => ({ ...(await original<object>()), hadModel: h.hadModel }));
vi.mock('../../db', () => ({ getDb: vi.fn() }));
vi.mock('../company-config', async (original) => ({
  ...(await original<typeof import('../company-config')>()),
  companyConfig: () => ({ workspace: { id: 'zernio' }, schedules: {}, accounts: h.company.accounts }),
}));

import { isSetupProven } from '../setup/contract';
import { logger } from '@madison/core/logger';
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
    it('is not shown for a login that ended', async () => {
      zernio([health('conn-google', { needsReconnect: true })]);
      withAdAccounts([{ platformAdAccountId: '123-456-7890', name: 'Example Shop' }]);
      expect((await readSetup({ ZERNIO_API_KEY: KEY })).ads[0]).toMatchObject({ state: 'reconnect', adAccountName: null });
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
  it('asks for no attention while nobody gave it a model yet, and asks for it when a login was lost, refused or cannot be made', async () => {
    zernio([health('conn-google')]);
    const read = async (login: object, model?: object) => {
      h.readAgentState.mockResolvedValue({ login, model, claudeCode: null, zernioKey: true });
      const { modelNone, attention } = await readSetup({ ZERNIO_API_KEY: KEY });
      return { none: modelNone === true, attention };
    };
    const out = { ...claude, state: 'needed', kind: null };
    const codex = { runtime: 'codex', needed: true, signedIn: false, how: null };
    const quiet = { none: true, attention: false };
    const loud = { none: false, attention: true };
    h.hadModel.mockResolvedValue(false);
    expect(await read(out)).toEqual(quiet);
    expect(await read(out, codex)).toEqual(quiet);
    expect(await read(out, { runtime: 'gemini', needed: true, signedIn: false, how: null })).toEqual(quiet);
    // A login that is refused, an endpoint with no key, no Codex program.
    expect(await read({ ...out, kind: 'api_key' })).toEqual(loud);
    expect(await read(out, { ...codex, refused: 'login' })).toEqual(loud);
    expect(await read(out, { ...codex, endpoint: true, endpointKeyMissing: true })).toEqual(loud);
    expect(await read(out, { ...codex, programMissing: true })).toEqual(loud);
    h.hadModel.mockResolvedValue(true);
    expect(await read(out)).toEqual(loud);
    // It is asked only when there is no login.
    h.hadModel.mockClear();
    expect(await read(claude)).toEqual({ none: false, attention: false });
    expect(h.hadModel).not.toHaveBeenCalled();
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

  describe('with a Zernio that is slow', () => {
    /** Each answer comes after its time, or never within the limit of the call. */
    const slowly = (msOf: (path: string) => number) => {
      const base = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(
        (url, init) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve(base(url, init)), msOf(new URL(String(url)).pathname));
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(init.signal!.reason);
            });
          }),
      );
    };
    const isHealth = (path: string) => path.endsWith('/health');
    const read = async (look: Parameters<typeof readSetup>[1]) => {
      const from = Date.now();
      const answer = readSetup({ ZERNIO_API_KEY: KEY }, look).then((setup) => ({ setup, ms: Date.now() - from }));
      await vi.advanceTimersByTimeAsync(15_000);
      return answer;
    };
    beforeEach(() => {
      vi.useFakeTimers();
      // The limit of a call, on the clock of the test.
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(new DOMException('late', 'TimeoutError')), ms);
        return stop.signal;
      });
      zernio([health('conn-google')]);
      withAdAccounts([{ platformAdAccountId: '123-456-7890', name: 'Example Shop' }]);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('opens the page after 3 seconds, says which platform is not checked yet, and never that it works', async () => {
      slowly((path) => (isHealth(path) ? 9_000 : 10));
      const quick = await read('quick');
      expect(quick.ms).toBe(3_000);
      expect(quick.setup).toMatchObject({
        later: true,
        zernio: 'connected',
        ads: [{ state: 'unknown', checking: true }, { state: 'missing' }],
      });
      expect(quick.setup.ads[1].checking).toBeUndefined();
      const full = await read('all');
      expect(full.ms).toBe(9_000);
      expect(full.setup.ads[0]).toMatchObject({ state: 'connected', adAccountName: 'Example Shop' });
      expect(full.setup.later).toBeUndefined();
    });
    it('opens the page after 3 seconds also when the model gives no answer, and says that more comes', async () => {
      h.readAgentState.mockReturnValue(new Promise(() => {}));
      const quick = await read('quick');
      expect(quick.ms).toBe(3_000);
      expect(quick.setup).toMatchObject({ later: true, zernio: 'connected', claude: null, agentDown: false });
      expect(quick.setup).not.toHaveProperty('modelNone');
    });
    it('waits for nobody after a full read with no answer', async () => {
      slowly(() => 60_000);
      const { setup, ms } = await read('all');
      expect(ms).toBe(10_000);
      expect(setup).toMatchObject({ zernio: 'unknown', ads: [{ state: 'unknown' }, { state: 'unknown' }] });
      expect(JSON.stringify(setup)).not.toMatch(/checking|later/);
    });
    it('says at once that a login ended or that the key is refused', async () => {
      zernio([health('conn-google', { needsReconnect: true })]);
      const ended = (await read('quick')).setup;
      expect(states(ended)).toEqual(['reconnect', 'missing']);
      expect(ended.later).toBeUndefined();
      zernio([], () => 401);
      const refusedKey = (await read('quick')).setup;
      expect(refusedKey.zernio).toBe('wrong_key');
      expect(refusedKey.later).toBeUndefined();
    });
    it('asks for the name next to the state, and leaves it out of a quick look that does not know it', async () => {
      slowly(() => 2_000);
      const quick = await read('quick');
      expect(quick.setup).toMatchObject({ later: true, ads: [{ state: 'connected', name: 'Acme Ads', adAccountName: null }, {}] });
      expect(adAccountCalls()).toBe(0);
      expect((await read('all')).ms).toBe(2_000);
      const known = (await read('quick')).setup;
      expect(known.ads[0].adAccountName).toBe('Example Shop');
      expect(known.later).toBeUndefined();
    });
    it('reads the states with no names for a press, and asks nothing for one that needs nothing', async () => {
      expect(states((await read('states')).setup)).toEqual(['connected', 'missing']);
      expect(adAccountCalls()).toBe(0);
      fetchMock.mockClear();
      const { setup, ms } = await read('nothing');
      expect([ms, setup.zernio, states(setup)]).toEqual([0, 'unknown', ['unknown', 'unknown']]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await readSetup({}, 'nothing')).zernio).toBe('no_key');
    });
    it('logs the time of each call once, with no id and no name', async () => {
      slowly((path) => (isHealth(path) ? 60_000 : 20));
      vi.mocked(logger.info).mockClear();
      await read('all');
      expect(vi.mocked(logger.info).mock.calls).toEqual([
        [
          '[madison/setup] the calls to Zernio',
          { look: 'all', calls: ['/accounts/:id/health 10000 ms, timeout', '/ad-accounts 20 ms', '/account-health 20 ms'] },
        ],
      ]);
    });
  });
});
