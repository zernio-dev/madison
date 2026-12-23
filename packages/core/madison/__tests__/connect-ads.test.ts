import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  adopt: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  after: vi.fn(),
  active: vi.fn(async () => {}),
  accounts: undefined as unknown,
  /** The Zernio login on file, look by look; the last one stays. */
  sources: [] as unknown[],
  load: vi.fn(),
}));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('../workspace-active', () => ({ requireActiveWorkspace: h.active }));
vi.mock('../setup/setup-rules', () => ({ adoptRulesAfterChoice: h.adopt, startRulesAfterChoice: h.start, readRulesStatus: h.status }));
vi.mock('../services/agent-client', () => ({ saveCompanyAdAccount: h.save, removeCompanyAdAccount: h.remove }));
vi.mock('../../db', async (original) => ({ ...(await original<object>()), getDb: () => ({}) }));
vi.mock('../zernio-login/known-workspace', async (original) => ({
  ...(await original<object>()),
  readZernioSource: async () => (h.sources.length > 1 ? h.sources.shift() : (h.sources[0] ?? null)),
}));
vi.mock('../secrets/zernio-key', async (original) => ({ ...(await original<object>()), loadZernioKey: h.load }));
vi.mock('../company-config', async (original) => ({
  ...(await original<typeof import('../company-config')>()),
  companyConfig: () => ({ workspace: { id: 'zernio' }, schedules: {}, accounts: h.accounts }),
}));

import { setStoredZernioKey } from '../../zernio-api';
import { adAccountName, forgetAdAccountNames } from '../setup/ad-account-list';
import { chooseAdAccount, hasAdAccountToChoose, listAdAccounts, tryFailedRulesAgain } from '../setup/connect-ads';

const KEY = 'sk_fake_key';
const id = (letter: string) => letter.repeat(24);
const adAccount = (over: object = {}) => ({
  id: 'x',
  platform: 'google',
  platformAdAccountId: '123-456-7890',
  name: 'Acme',
  businessName: null,
  currency: 'EUR',
  timezone: 'Europe/Madrid',
  ...over,
});
const page = (data: object[], nextCursor: string | null = null) => ({ data, pagination: { nextCursor, hasMore: nextCursor !== null } });
const health = (letter: string, over: object = {}) => ({
  id: id(letter),
  platform: 'googleads',
  profileId: id('1'),
  username: null,
  displayName: null,
  needsReconnect: false,
  ...over,
});
const failure = (status: number, code: string, message: string, details?: object) =>
  Response.json({ error: { code, type: 'x', message, details } }, { status });

type Handler = (body: unknown, query: URLSearchParams) => unknown;
const calls: { method: string; path: string; body: unknown }[] = [];
let routes: Record<string, Handler>;
/** A fake Zernio. A route that is not set is a test failure, not an empty answer. */
const fakeZernio = vi.fn<typeof fetch>(async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const name = `${init?.method} ${url.pathname.replace('/v2', '')}`;
  calls.push({ method: String(init?.method), path: url.pathname, body });
  const handler = routes[name];
  if (!handler) throw new Error(`no fake for ${name}`);
  const answer = handler(body, url.searchParams);
  return answer instanceof Response ? answer : Response.json(answer);
});

beforeEach(() => {
  vi.clearAllMocks();
  forgetAdAccountNames();
  calls.length = 0;
  h.accounts = undefined;
  h.sources = [];
  routes = {};
  vi.stubGlobal('fetch', fakeZernio);
  vi.stubEnv('ZERNIO_API_KEY', KEY);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('self-hosted, when the Zernio login changes in another tab', () => {
  const login = (zernioWorkspaceId: string | null, since: string) => ({ zernioWorkspaceId, since });
  const [ONE, TWO] = [login('zw-1', '2026-12-01'), login('zw-2', '2026-12-02')];
  const choose = () => chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
  beforeEach(() => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    setStoredZernioKey('token-of-a-login');
    routes = {
      [`GET /accounts/${id('a')}/health`]: () => health('a'),
      'GET /ad-accounts': () => page([adAccount()]),
    };
    h.save.mockResolvedValue({ ok: true, agentKnows: true });
  });
  afterEach(() => setStoredZernioKey(null));

  it('saves with the same login, and with a new one of the same Zernio workspace', async () => {
    for (const sources of [[ONE], [ONE, login('zw-1', '2026-12-02')]]) {
      h.sources = sources;
      await expect(choose()).resolves.toEqual({ ok: true, agentKnows: true });
    }
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.load).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another workspace', [ONE, TWO]],
    ['no login any more', [ONE, null]],
    ['a login that names no workspace', [login(null, '2026-12-01'), login(null, '2026-12-02')]],
  ])('saves nothing when there is %s before the save', async (_name, sources) => {
    h.sources = sources;
    await expect(choose()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Reload the page and choose again') });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.adopt).not.toHaveBeenCalled();
  });

  it('takes the ad account away again when another workspace came during the save', async () => {
    h.sources = [ONE, ONE, TWO];
    await expect(choose()).rejects.toMatchObject({ status: 409 });
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith('google', { undo: true });
    expect(h.adopt).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });

  it('puts the ad account of before back, when there was one', async () => {
    const before = { customerId: '999', socialAccountId: id('c'), profileId: id('1'), currency: 'EUR', timeZone: 'Europe/Madrid' };
    h.accounts = [{ platform: 'google', ...before }];
    h.sources = [ONE, ONE, TWO];
    await expect(choose()).rejects.toMatchObject({ status: 409 });
    expect(h.save).toHaveBeenLastCalledWith('google', before);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.remove).not.toHaveBeenCalled();
  });
});

describe('with no Zernio key', () => {
  it('answers 503 and asks Zernio nothing', async () => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    vi.stubEnv('ZERNIO_STAFF_API_KEY', '');
    await expect(listAdAccounts('google')).rejects.toMatchObject({ status: 503 });
    expect(fakeZernio).not.toHaveBeenCalled();
  });
});

describe('connecting an ad platform', () => {
  it('is not here: this module lists and chooses ad accounts, and the login is in connect-login.ts', async () => {
    const module = await import('../setup/connect-ads');
    expect(Object.keys(module).sort()).toEqual([
      'chooseAdAccount',
      'forgetAdAccount',
      'hasAdAccountToChoose',
      'listAdAccounts',
      'tryFailedRulesAgain',
    ]);
  });

  it('tries only the rules that failed again, after the answer', async () => {
    const done = Promise.resolve();
    h.start.mockResolvedValueOnce({ done }).mockResolvedValueOnce(null);
    h.status.mockResolvedValue([
      { platform: 'google', customerId: '1', state: 'ready' },
      { platform: 'google', customerId: '2', state: 'failed' },
      { platform: 'meta', customerId: '3', state: 'making' },
      { platform: 'meta', customerId: '4', state: 'failed' },
    ]);
    await tryFailedRulesAgain();
    expect(h.start.mock.calls).toEqual([[{ platform: 'google', customerId: '2' }], [{ platform: 'meta', customerId: '4' }]]);
    // Another try holds the last one.
    expect(h.after.mock.calls).toEqual([[done]]);
    h.start.mockClear();
    h.active.mockRejectedValueOnce(new Error('suspended'));
    await expect(tryFailedRulesAgain()).rejects.toThrow('suspended');
    expect(h.start).not.toHaveBeenCalled();
  });
});

describe('the ad accounts', () => {
  beforeEach(() => {
    routes['GET /account-health'] = () => page([health('b', { profileId: id('2'), needsReconnect: true }), health('a')]);
    routes['GET /ad-accounts'] = (_body, query) => {
      // Zernio refuses the name of a connection here.
      if (!['google', 'facebook'].includes(query.get('platform') ?? ''))
        return failure(400, 'invalid_field_value', 'platform is not one of facebook, google');
      if (query.get('connectionId') !== id('a')) return page([adAccount({ name: 'The same one' })]);
      return query.get('cursor') ? page([adAccount({ platformAdAccountId: '222', currency: null })]) : page([adAccount()], 'next');
    };
    routes[`GET /accounts/${id('a')}/health`] = () => health('a');
  });
  it('lists every page of every connection, each ad account once and with a connection that works', async () => {
    expect((await listAdAccounts('google')).map(({ customerId, name, connectionId }) => [customerId, name, connectionId])).toEqual([
      ['1234567890', 'Acme', id('a')],
      ['222', 'Acme', id('a')],
    ]);
  });
  it('has one to choose only when Madison can work on it: not one with no currency, and not a list that Zernio does not give', async () => {
    const google = [{ platform: 'google', state: 'not_chosen' }] as const;
    expect(await hasAdAccountToChoose(google)).toBe(true);
    expect(await hasAdAccountToChoose([{ platform: 'google', state: 'missing' }])).toBe(false);
    for (const list of [
      () => page([adAccount({ currency: null })]),
      () => page([adAccount({ timezone: null })]),
      () => page([]),
      () => failure(400, 'platform_error', 'The login ended'),
    ]) {
      routes['GET /ad-accounts'] = list;
      expect(await hasAdAccountToChoose(google)).toBe(false);
    }
  });
  it('lists the ad accounts of a connection that works when another one gives no list, and fails only with nothing to show', async () => {
    const google = [{ platform: 'google', state: 'not_chosen' }] as const;
    const works = routes['GET /ad-accounts']!;
    routes['GET /ad-accounts'] = (body, query) =>
      query.get('connectionId') === id('b') ? failure(400, 'platform_error', 'The login ended') : works(body, query);
    expect((await listAdAccounts('google')).map(({ customerId }) => customerId)).toEqual(['1234567890', '222']);
    expect(await hasAdAccountToChoose(google)).toBe(true);
    routes['GET /ad-accounts'] = () => failure(400, 'platform_error', 'The login ended');
    await expect(listAdAccounts('google')).rejects.toMatchObject({ status: 409 });
  });
  it('asks for no other connection after a refused key, a rate limit or no answer, and keeps what it has', async () => {
    const google = () => page([health('a'), health('c'), health('d')]);
    routes['GET /account-health'] = google;
    for (const status of [401, 429, 503]) {
      calls.length = 0;
      routes['GET /ad-accounts'] = (_body, query) =>
        query.get('connectionId') === id('a') ? page([adAccount()]) : failure(status, 'x', 'Not now');
      expect(await listAdAccounts('google')).toHaveLength(1);
      expect(calls.filter(({ path }) => path === '/v2/ad-accounts')).toHaveLength(2);
    }
  });
  it('has none to choose when only a login that has ended reaches it: the list still shows it', async () => {
    routes['GET /account-health'] = () => page([health('b', { needsReconnect: true })]);
    routes['GET /ad-accounts'] = () => page([adAccount()]);
    expect(await listAdAccounts('google')).toMatchObject([{ customerId: '1234567890', loginEnded: true }]);
    expect(await hasAdAccountToChoose([{ platform: 'google', state: 'reconnect' }])).toBe(false);
  });
  it('saves the chosen one with the facts that Zernio gives', async () => {
    await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
    expect(h.save).toHaveBeenCalledWith('google', {
      customerId: '1234567890',
      socialAccountId: id('a'),
      profileId: id('1'),
      currency: 'EUR',
      timeZone: 'Europe/Madrid',
    });
  });
  it('keeps the name of the chosen ad account, so the set-up page shows it at once with no new look-up', async () => {
    await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
    const noLookUp = {
      get: vi.fn(() => {
        throw new Error('asked Zernio again');
      }),
    } as unknown as Parameters<typeof adAccountName>[0];
    expect(await adAccountName(noLookUp, 'google', id('a'), '1234567890')).toBe('Acme');
  });
  it("takes the rules of the chosen ad account as Madison's right after the save, starts to make them, and does neither for a choice that was refused", async () => {
    const order: string[] = [];
    h.save.mockImplementation(async () => {
      order.push('save');
      return { ok: true, agentKnows: true };
    });
    h.adopt.mockImplementation(async () => {
      order.push('adopt');
    });
    h.start.mockImplementation(async () => {
      order.push('start');
      return { done: new Promise(() => undefined) };
    });
    expect(await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' })).toEqual({
      ok: true,
      agentKnows: true,
    });
    // The answer does not wait for the rules: their try never ends here.
    expect(order).toEqual(['save', 'adopt', 'start']);
    expect(h.adopt).toHaveBeenCalledWith({ platform: 'google', customerId: '1234567890' });
    expect(h.start).toHaveBeenCalledWith({ platform: 'google', customerId: '1234567890' });
    h.adopt.mockClear();
    h.start.mockClear();
    await expect(chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '999' })).rejects.toMatchObject({ status: 404 });
    expect(h.adopt).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });
  it("hands the try of Madison's rules to `after`, so that a Worker keeps it going after the answer", async () => {
    const done = new Promise<void>(() => undefined);
    h.start.mockResolvedValue({ done });
    await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
    expect(h.after).toHaveBeenCalledExactlyOnceWith(done);
  });
  it('saves the choice when no try started, or when `after` has no request to hold it', async () => {
    h.start.mockResolvedValue(null);
    await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
    expect(h.after).not.toHaveBeenCalled();
    h.start.mockResolvedValue({ done: Promise.resolve() });
    h.after.mockImplementation(() => {
      throw new Error('`after()` was called outside a request scope');
    });
    expect(await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' })).toEqual({
      ok: true,
      agentKnows: true,
    });
  });
  it.each([
    ['one that the connection does not reach', 'google', '999', 404],
    ['one with no currency yet', 'google', '222', 409],
    ['a connection of another platform', 'meta', '1234567890', 404],
  ] as const)('refuses %s', async (_name, platform, customerId, status) => {
    await expect(chooseAdAccount({ platform, connectionId: id('a'), customerId })).rejects.toMatchObject({ status });
    expect(h.save).not.toHaveBeenCalled();
  });
});

it('chooses no ad account in a suspended workspace: a choice makes rules in Zernio', async () => {
  h.active.mockRejectedValueOnce(new Error('suspended'));
  await expect(chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' })).rejects.toThrow('suspended');
  expect([calls, h.save.mock.calls, h.start.mock.calls]).toEqual([[], [], []]);
});
