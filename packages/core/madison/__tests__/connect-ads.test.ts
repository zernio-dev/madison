import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  undo: vi.fn(),
  adopt: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  after: vi.fn(),
  active: vi.fn(async () => {}),
  sweep: vi.fn(),
  setupDone: vi.fn(async () => true),
  firstCheck: vi.fn(),
  again: vi.fn(),
  slot: vi.fn(async (): Promise<(() => Promise<void>) | null> => async () => {}),
  wait: vi.fn(async () => async () => {}),
  accounts: undefined as unknown,
  /** The Zernio login on file, look by look; the last one stays. */
  sources: [] as unknown[],
  load: vi.fn(),
}));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('../services/request-sweep', () => ({ requestSweep: h.sweep }));
vi.mock('../services/sweep-queue', () => ({ queueFirstCheck: h.firstCheck }));
vi.mock('../repositories/rules-setup.repository', () => ({ tryLeftOutRulesAgain: h.again }));
// The slots of the workspace, on a real database: apps/web/app/api/__tests__/list-slots.test.ts.
vi.mock('../setup/list-slots', () => ({ takeListSlot: h.slot, waitForListSlot: h.wait, LET_OTHERS_MS: 0 }));
vi.mock('../setup/setup-done', () => ({ wasSetupDone: h.setupDone }));
vi.mock('../workspace-active', () => ({ requireActiveWorkspace: h.active }));
vi.mock('../setup/setup-rules', () => ({ adoptRulesAfterChoice: h.adopt, startRulesAfterChoice: h.start, readRulesStatus: h.status }));
vi.mock('../services/agent-client', () => ({
  saveCompanyAdAccount: h.save,
  removeCompanyAdAccount: h.remove,
  undoCompanyAdAccount: h.undo,
}));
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

import { ApiError } from '../../api/errors';
import { ErrorCodes } from '../../api/error-codes';
import { setStoredZernioKey } from '../../zernio-api';
import { adAccountName, forgetAdAccountNames } from '../setup/ad-account-list';
import { LISTS_ARE_BUSY } from '../setup/connect-contract';
import { chooseAdAccount, hasAdAccountToChoose, listAdAccounts, readAdAccountList, tryFailedRulesAgain } from '../setup/connect-ads';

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
const answerOf: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const name = `${init?.method} ${url.pathname.replace('/v2', '')}`;
  calls.push({ method: String(init?.method), path: url.pathname, body });
  const handler = routes[name];
  if (!handler) throw new Error(`no fake for ${name}`);
  const answer = await handler(body, url.searchParams);
  return answer instanceof Response ? answer : Response.json(answer);
};
const fakeZernio = vi.fn<typeof fetch>(answerOf);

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
    h.undo.mockResolvedValue(true);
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
    await expect(choose()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Reload the page and choose it again') });
    expect(h.save).not.toHaveBeenCalled();
    expect(h.adopt).not.toHaveBeenCalled();
  });

  it.each([[undefined], [[{ platform: 'google', customerId: '999' }]]])(
    'has the choice taken back when another workspace came during the save: %j',
    async (accounts) => {
      h.accounts = accounts;
      h.sources = [ONE, ONE, TWO];
      await expect(choose()).rejects.toMatchObject({ status: 409 });
      expect(h.undo).toHaveBeenCalledExactlyOnceWith(
        'google',
        expect.objectContaining({ customerId: '1234567890', socialAccountId: id('a') }),
      );
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(h.remove).not.toHaveBeenCalled();
      expect(h.adopt).not.toHaveBeenCalled();
    },
  );

  it('looks at the login also after a save that gave no answer, and gives the reason of the save', async () => {
    h.save.mockRejectedValue(new Error('no answer in time'));
    h.undo.mockRejectedValue(new Error('no answer to the undo'));
    h.sources = [ONE];
    await expect(choose()).rejects.toThrow('no answer in time');
    expect(h.undo).not.toHaveBeenCalled();
    h.sources = [ONE, ONE, TWO];
    await expect(choose()).rejects.toThrow('no answer in time');
    expect(h.undo).toHaveBeenCalledExactlyOnceWith(
      'google',
      expect.objectContaining({ customerId: '1234567890', socialAccountId: id('a') }),
    );
  });

  it('says it when the undo fails', async () => {
    h.undo.mockRejectedValue(new Error('the company folder did not take the change'));
    h.sources = [ONE, ONE, TWO];
    await expect(choose()).rejects.toThrow('could not take this ad account out again');
    expect(h.adopt).not.toHaveBeenCalled();
  });

  it('takes the ad account away itself when the service does not know what was there before', async () => {
    h.undo.mockResolvedValue(false);
    h.sources = [ONE, ONE, TWO];
    await expect(choose()).rejects.toMatchObject({ status: 409 });
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith('google', { undo: true });
    expect(h.adopt).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });

  it('puts the ad account of before back itself, when there was one', async () => {
    h.undo.mockResolvedValue(false);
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
      'readAdAccountList',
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
    // The ad account with its rules gets the tries of its left-out rules again.
    expect(h.again.mock.calls).toEqual([[{}, expect.objectContaining({ customerId: '1' })]]);
    // Another try holds the last one.
    expect(h.after.mock.calls).toEqual([[expect.any(Promise)]]);
    h.start.mockClear();
    h.active.mockRejectedValueOnce(new Error('suspended'));
    await expect(tryFailedRulesAgain()).rejects.toThrow('suspended');
    expect(h.start).not.toHaveBeenCalled();
  });

  it('then asks for one hourly check of the ad account whose rules are made, after they are, and only with the set-up behind', async () => {
    const google = { platform: 'google', customerId: '2' };
    const tried = async (state: 'ready' | 'failed') => {
      vi.clearAllMocks();
      let end = () => {};
      h.start.mockResolvedValueOnce({ done: new Promise<void>((resolve) => (end = resolve)) });
      h.status.mockResolvedValueOnce([{ ...google, state: 'failed' }]).mockResolvedValue([{ ...google, state }]);
      await tryFailedRulesAgain();
      await Promise.resolve();
      expect(h.sweep).not.toHaveBeenCalled();
      end();
      await h.after.mock.calls[0]![0];
      return h.sweep.mock.calls;
    };
    expect(await tried('ready')).toEqual([[{ kind: 'hourly', platform: 'google' }]]);
    expect(await tried('failed')).toEqual([]);
    h.setupDone.mockResolvedValueOnce(false);
    expect(await tried('ready')).toEqual([]);
    // The queue refuses it: the next hour runs the check, and nothing is thrown after the answer.
    h.sweep.mockRejectedValueOnce(new Error('no queue'));
    expect(await tried('ready')).toHaveLength(1);
    // In the cloud, the order that also runs when a check ended in this hour.
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect(await tried('ready')).toEqual([]);
    expect(h.firstCheck.mock.calls).toEqual([[google]]);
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
    expect((await readAdAccountList('google')).missing).toBeNull();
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
    expect((await readAdAccountList('google')).missing).toBe('ended');
    routes['GET /ad-accounts'] = (body, query) =>
      query.get('connectionId') === id('b') ? works(body, query) : failure(400, 'platform_error', 'Not now');
    expect((await readAdAccountList('google')).missing).toBe('some');
    // More pages than Madison reads.
    routes['GET /ad-accounts'] = () => page([adAccount()], 'more');
    expect((await readAdAccountList('google')).missing).toBe('some');
    routes['GET /ad-accounts'] = (body, query) =>
      query.get('connectionId') === id('b') ? failure(400, 'platform_error', 'The login ended') : works(body, query);
    expect(await hasAdAccountToChoose(google)).toBe(true);
    routes['GET /ad-accounts'] = () => failure(400, 'platform_error', 'The login ended');
    await expect(listAdAccounts('google')).rejects.toMatchObject({ status: 409 });
  });
  it('gives a list one end for all its calls, and shows what it has read by then', async () => {
    const limits = vi.spyOn(AbortSignal, 'timeout');
    routes['GET /account-health'] = () => page([health('a'), health('c')]);
    await listAdAccounts('google');
    // The limit of one call, and the one of all calls together.
    expect(new Set(limits.mock.calls.map(([ms]) => ms))).toEqual(new Set([45_000, 40_000]));
    const end = new AbortController();
    limits.mockImplementation((ms) => (ms === 40_000 ? end.signal : new AbortController().signal));
    fakeZernio.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v2/account-health') return Response.json(page([health('a'), health('c')]));
      if (url.searchParams.get('connectionId') === id('a')) return Response.json(page([adAccount()]));
      return new Promise((_, reject) => {
        const stop = init!.signal!;
        stop.addEventListener('abort', () => reject(stop.reason));
        setTimeout(() => end.abort(new DOMException('x', 'TimeoutError')), 5);
      });
    });
    try {
      expect(await readAdAccountList('google')).toMatchObject({ adAccounts: [{ connectionId: id('a') }], missing: 'some' });
    } finally {
      limits.mockRestore();
      fakeZernio.mockImplementation(answerOf);
    }
  });
  it.each([401, 429, 503])(
    'asks for no other connection after an answer that meets the next one too (%i), and keeps what it has',
    async (status) => {
      routes['GET /account-health'] = () => page(['a', 'c', 'd', 'e', 'f', '1', '2'].map((letter) => health(letter)));
      const asked = new Set<string | null>();
      routes['GET /ad-accounts'] = (_body, query) => {
        asked.add(query.get('connectionId'));
        return query.get('connectionId') === id('a') ? page([adAccount()]) : failure(status, 'x', 'Not now');
      };
      expect(await readAdAccountList('google')).toMatchObject({ adAccounts: [{ customerId: '1234567890' }], missing: 'some' });
      // The ones that ran already, and the one after the first.
      expect(asked.size).toBeLessThanOrEqual(4);
    },
    15_000,
  );
  it('reads one connection at a time when no other slot is free', async () => {
    h.slot.mockResolvedValue(null);
    let now = 0;
    let most = 0;
    routes['GET /account-health'] = () => page([health('a'), health('c'), health('d')]);
    fakeZernio.mockImplementation(async (input, init) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 2));
      now -= 1;
      return answerOf(input, init);
    });
    try {
      expect(await listAdAccounts('google')).toHaveLength(2);
      expect(most).toBe(1);
    } finally {
      fakeZernio.mockImplementation(answerOf);
      h.slot.mockResolvedValue(async () => {});
    }
  });
  it('sends nothing before the time that a busy Zernio gives, from none of its calls', async () => {
    routes['GET /account-health'] = () => page([health('a'), health('c'), health('d'), health('e')]);
    const at: number[] = [];
    let until = 0;
    routes['GET /ad-accounts'] = (_body, query) => {
      if (until === 0 && query.get('connectionId') === id('c')) {
        until = Date.now() + 1000;
        return new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });
      }
      if (until > 0) at.push(Date.now());
      return page([adAccount({ platformAdAccountId: query.get('connectionId')!.charCodeAt(0).toString() })]);
    };
    fakeZernio.mockImplementation(async (input, init) => {
      const answer = await answerOf(input, init);
      // The others answer after the refusal: their lanes go on then.
      if (!String(input).includes(id('c'))) await new Promise((resolve) => setTimeout(resolve, 10));
      return answer;
    });
    try {
      expect((await readAdAccountList('google')).adAccounts).toHaveLength(4);
      expect(at.filter((time) => time < until - 20).length).toBeLessThanOrEqual(1); // the one that was on its way
      expect(at.filter((time) => time >= until - 20)).toHaveLength(2);
    } finally {
      fakeZernio.mockImplementation(answerOf);
    }
  });
  it('shows the pages of a connection that came before one that failed', async () => {
    routes['GET /account-health'] = () => page([health('a')]);
    routes['GET /ad-accounts'] = (_body, query) =>
      query.get('cursor') ? failure(400, 'platform_error', 'Not now') : page([adAccount()], 'next');
    expect(await readAdAccountList('google')).toMatchObject({ adAccounts: [{ customerId: '1234567890' }], missing: 'some' });
  });
  it('takes a choice of the pages that it shows when a later page fails', async () => {
    const asked: (string | null)[] = [];
    routes['GET /ad-accounts'] = (_body, query) => {
      asked.push(query.get('cursor'));
      return query.get('cursor') ? failure(500, 'x', 'Not now') : page([adAccount()], 'next');
    };
    expect(await chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' })).toMatchObject({ ok: true });
    expect(asked).toEqual([null]);
    // One that is on no page that was read says why.
    routes['GET /ad-accounts'] = (_body, query) =>
      query.get('cursor') ? failure(400, 'platform_error', 'Not now') : page([adAccount()], 'next');
    await expect(chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '222' })).rejects.not.toMatchObject({
      status: 404,
    });
  });
  it('asks for no other connection after a later page that says the next one fails too', async () => {
    h.slot.mockResolvedValue(null);
    routes['GET /account-health'] = () => page([health('a'), health('c')]);
    const asked = new Set<string | null>();
    routes['GET /ad-accounts'] = (_body, query) => {
      asked.add(query.get('connectionId'));
      return query.get('cursor') ? failure(401, 'x', 'Not now') : page([adAccount()], 'next');
    };
    try {
      expect(await readAdAccountList('google')).toMatchObject({ adAccounts: [{ customerId: '1234567890' }], missing: 'some' });
      expect([...asked]).toEqual([id('a')]);
    } finally {
      h.slot.mockResolvedValue(async () => {});
    }
  });
  it('starts the time of a list after the wait for its slot', async () => {
    const limits = vi.spyOn(AbortSignal, 'timeout');
    h.wait.mockImplementationOnce(async () => {
      expect(limits).not.toHaveBeenCalled();
      return async () => {};
    });
    await readAdAccountList('google');
    expect(limits).toHaveBeenCalledWith(40_000);
    limits.mockRestore();
  });
  it('goes on with the slot that it has when the database gives no other', async () => {
    h.slot.mockRejectedValue(new Error('no connection to the database'));
    try {
      expect(await readAdAccountList('google')).toMatchObject({ adAccounts: [{}, {}], missing: null });
    } finally {
      h.slot.mockResolvedValue(async () => {});
    }
  });
  it('does not say that there is none to choose when Madison did not read a list', async () => {
    const connected = [
      { platform: 'google', state: 'not_chosen' },
      { platform: 'meta', state: 'not_chosen' },
    ] as const;
    const busy = new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 503, message: 'x', details: { reason: LISTS_ARE_BUSY } });
    h.wait.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    await expect(hasAdAccountToChoose(connected)).rejects.toMatchObject({ status: 503, details: { reason: LISTS_ARE_BUSY } });
    // The other list has one.
    h.wait.mockRejectedValueOnce(busy);
    expect(await hasAdAccountToChoose(connected)).toBe(true);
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
  it('asks for the connection and its ad accounts at the same time', async () => {
    const asked: string[] = [];
    let answer = () => {};
    const wait = new Promise<void>((resolve) => (answer = resolve));
    const [connection, list] = [routes[`GET /accounts/${id('a')}/health`]!, routes['GET /ad-accounts']!];
    routes[`GET /accounts/${id('a')}/health`] = async (...args) => {
      asked.push('connection');
      await wait;
      return connection(...args);
    };
    routes['GET /ad-accounts'] = (...args) => {
      asked.push('list');
      return list(...args);
    };
    const choice = chooseAdAccount({ platform: 'google', connectionId: id('a'), customerId: '1234567890' });
    await vi.waitFor(() => expect(asked.sort()).toEqual(['connection', 'list']));
    answer();
    await expect(choice).resolves.toMatchObject({ ok: true });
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
