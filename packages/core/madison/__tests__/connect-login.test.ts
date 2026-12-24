import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { logger } from '@madison/core/logger';
import { fakeProviderError, leaksIn } from '@madison/errors/leaks';
import * as activeWorkspace from '../active-workspace';
import { readAdsLogin, startAdsLogin } from '../setup/connect-login';
import { ask } from '../setup/zernio-ask';
import * as context from '../workspace-context';

const KEY = 'sk_fake_key';
const id = (letter: string) => letter.repeat(24);
const page = (data: object[]) => ({ data, pagination: { nextCursor: null, hasMore: false } });
const connection = (over: object = {}) => ({
  id: id('d'),
  platform: 'googleads',
  profileId: id('1'),
  status: 'awaiting_authorization',
  accountIds: [],
  options: null,
  error: null,
  createdAt: '2026-12-16T10:00:00.000Z',
  expiresAt: '2026-12-16T11:00:00.000Z',
  authUrl: 'https://login.example/start',
  ...over,
});
const failure = (status: number, code: string, message: string, details?: object) =>
  Response.json({ error: { code, type: 'x', message, ...(details ? { details } : {}) } }, { status });

type Handler = (body: unknown, query: URLSearchParams) => unknown;
const calls: { method: string; path: string; body: unknown; auth: string | null }[] = [];
/** The `Idempotency-Key` of each profile that Madison asked for. Zernio refuses the call without it. */
const profileKeys: (string | null)[] = [];
let routes: Record<string, Handler>;
/** A fake Zernio. A route that is not set is a test failure, not an empty answer. */
const fakeZernio = vi.fn<typeof fetch>(async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const name = `${init?.method} ${url.pathname.replace('/v2', '')}`;
  calls.push({ method: String(init?.method), path: name, body, auth: new Headers(init?.headers).get('authorization') });
  if (name === 'POST /profiles') {
    const key = new Headers(init?.headers).get('idempotency-key');
    profileKeys.push(key);
    if (!key) return failure(400, 'idempotency_key_required', 'Send an Idempotency-Key header with this request');
  }
  const handler = routes[name];
  if (!handler) throw new Error(`no fake for ${name}`);
  const answer = handler(body, url.searchParams);
  return answer instanceof Response ? answer : Response.json(answer);
});

const NOT_FINISHED = expect.stringMatching(/^Google or Zernio did not finish the login\. Try again\. \(Error ID: [A-Z0-9]{8}\)$/);
const RETURN = 'http://127.0.0.1:3000/ad-accounts?connect=' + 'a'.repeat(32);

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  profileKeys.length = 0;
  routes = { 'GET /account-health': () => page([]), 'GET /profiles': () => page([{ id: id('2'), isDefault: true }]) };
  vi.stubGlobal('fetch', fakeZernio);
  vi.stubEnv('ZERNIO_API_KEY', KEY);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the login of an ad platform in Zernio', () => {
  it('asks for the Google Ads login with the return address, in the default profile, and gives the link and the connection', async () => {
    routes['POST /connections'] = () => connection();
    expect(await startAdsLogin('google', RETURN)).toEqual({ url: 'https://login.example/start', connectionId: id('d') });
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: 'POST /connections',
      body: { platform: 'googleads', profileId: id('2'), redirectUrl: RETURN },
      auth: `Bearer ${KEY}`,
    });
  });
  it('asks for the Facebook Login for Business of Meta Ads, which is the login that needs no Facebook account in Zernio', async () => {
    routes['POST /connections'] = () => connection({ platform: 'metaads' });
    await startAdsLogin('meta', RETURN);
    expect(calls.at(-1)?.body).toEqual({ platform: 'metaads', loginMode: 'business', profileId: id('2'), redirectUrl: RETURN });
  });
  it('uses the profile of a connection of the platform that the key already has, so a login that ended is made again where it was', async () => {
    routes['GET /account-health'] = (_body, query) => {
      expect(query.get('platform')).toBe('googleads');
      return page([{ profileId: id('3') }]);
    };
    routes['POST /connections'] = () => connection();
    await startAdsLogin('google', RETURN);
    expect(calls.map(({ path }) => path)).toEqual(['GET /account-health', 'POST /connections']);
    expect(calls.at(-1)?.body).toMatchObject({ profileId: id('3') });
  });
  it('takes the oldest profile when none is the default', async () => {
    routes['GET /profiles'] = () => page([{ id: id('4') }, { id: id('5') }]);
    routes['POST /connections'] = () => connection();
    await startAdsLogin('google', RETURN);
    expect(calls.at(-1)?.body).toMatchObject({ profileId: id('4') });
  });
  describe('a Zernio workspace with no profile', () => {
    const LINK = { url: 'https://login.example/start', connectionId: id('d') };
    const taken = (existingProfileId?: string) =>
      failure(
        409,
        'profile_name_conflict',
        'A profile with this name already exists',
        existingProfileId ? { existingProfileId } : undefined,
      );
    const names = () => calls.filter(({ path }) => path === 'POST /profiles').map(({ body }) => (body as { name: string }).name);
    beforeEach(() => {
      routes['GET /profiles'] = () => page([]);
      routes['POST /connections'] = () => connection();
    });

    it('gets the profile that a new workspace has, and the login goes in it', async () => {
      routes['POST /profiles'] = () => ({ id: id('6') });
      expect(await startAdsLogin('google', RETURN)).toEqual(LINK);
      expect(names()).toEqual(['Default']);
      expect(profileKeys).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
      expect(calls.at(-1)?.body).toMatchObject({ profileId: id('6') });
    });
    it('uses the one that a second press made in the same moment', async () => {
      routes['POST /profiles'] = () => taken(id('7'));
      expect(await startAdsLogin('google', RETURN)).toEqual(LINK);
      expect(names()).toEqual(['Default']);
      expect(calls.at(-1)?.body).toMatchObject({ profileId: id('7') });
    });
    it('reads the list again when the name is taken, and takes another name when it is still empty', async () => {
      const lists = [page([]), page([{ id: id('8') }])];
      routes['GET /profiles'] = () => lists.shift();
      routes['POST /profiles'] = () => taken();
      expect(await startAdsLogin('google', RETURN)).toEqual(LINK);
      expect(names()).toEqual(['Default']);
      expect(calls.at(-1)?.body).toMatchObject({ profileId: id('8') });
      calls.length = 0;
      routes['GET /profiles'] = () => page([]);
      routes['POST /profiles'] = (body) => ((body as { name: string }).name === 'Default' ? taken() : { id: id('9') });
      expect(await startAdsLogin('google', RETURN)).toEqual(LINK);
      expect(names()).toEqual(['Default', 'Madison']);
      expect(calls.at(-1)?.body).toMatchObject({ profileId: id('9') });
    });
    it.each([
      ['this login may not make one', () => failure(403, 'insufficient_permissions', 'No'), 1],
      ['both names are taken', () => taken(), 2],
    ])('sends the person to the profiles of Zernio when %s', async (_name, refuses, asked) => {
      routes['POST /profiles'] = refuses;
      await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409, details: { zernioPage: 'profiles' } });
      expect(names()).toHaveLength(asked);
      expect(calls.map(({ path }) => path)).not.toContain('POST /connections');
    });
  });
  it.each([
    ['a link that is a script', { authUrl: 'javascript:alert(1)' }],
    ['a link that is a file', { authUrl: 'file:///etc/passwd' }],
    ['no link', { authUrl: undefined }],
    ['a login that is already over', { status: 'connected' }],
  ])('does not give %s to the browser', async (_name, over) => {
    routes['POST /connections'] = () => connection(over);
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 502 });
  });
  it('says a missing right and a refused key in our words, with the way to connect again', async () => {
    routes['POST /connections'] = () => failure(403, 'insufficient_permissions', 'You may not connect accounts');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({
      status: 409,
      // The reason is known, so it has no id for support.
      message: 'Zernio did not allow this for your Zernio login. Ask an owner of your Zernio workspace.',
      details: { zernioPage: 'settingsRights' },
    });
    routes['POST /connections'] = () => failure(401, 'unauthorized', 'bad key');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({
      status: 409,
      message: 'Zernio does not accept Madison’s connection any more. Connect Zernio again, or change its key.',
      details: { zernioPage: 'settings' },
    });
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.spyOn(context, 'workspaceContext').mockReturnValue({ workspaceId: 'w', zernioKey: 'k', zernioLogin: 'connected' } as never);
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({
      message: 'Your Zernio connection has ended. Connect again: your settings stay.',
      details: { zernioPage: 'connection' },
    });
    routes['POST /connections'] = () => failure(403, 'insufficient_permissions', 'You may not connect accounts');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409, details: { zernioPage: 'rights' } });
    vi.restoreAllMocks();
  });
  it.each([
    ['unavailable', 'Madison cannot use its connection with Zernio right now. Try again in a minute.', undefined],
    ['reconnect', 'Your Zernio connection has ended. Connect again: your settings stay.', { zernioPage: 'connection' }],
    [null, 'Madison is not connected to Zernio yet. Connect Zernio first.', { zernioPage: 'connection' }],
  ] as const)(
    'with no key and the login "%s" a hosted Madison says what is so, and asks Zernio nothing',
    async (zernioLogin, message, details) => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      vi.stubEnv('ZERNIO_API_KEY', '');
      vi.spyOn(context, 'workspaceContext').mockReturnValue({ workspaceId: 'w', zernioKey: null, zernioLogin } as never);
      const refused = await startAdsLogin('google', RETURN).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 503, message });
      expect((refused as { details?: unknown }).details ?? undefined).toEqual(details);
      expect(calls).toEqual([]);
      vi.restoreAllMocks();
    },
  );
  it('a self-hosted Madison with no key does not know why, and says where to look', async () => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({
      status: 503,
      message: 'Madison cannot use its connection with Zernio now. Check the connection, then try again.',
      details: { zernioPage: 'settings' },
    });
  });
  const PLAN = 'This plan has no Ads. Choose another plan in Billing.';
  const NO_ADS = 'This Zernio workspace has no ads in its plan. Change the plan in Zernio billing, or use another Zernio workspace.';
  const SHOP = 'A shop pays for this workspace. Ads need a workspace of their own.';
  const card = (canAddCard: boolean) => ({ paymentReason: 'card_verification_required', canAddCard });
  it.each([
    [403, 'ads_addon_required', PLAN, undefined, NO_ADS, 'billing'],
    [403, 'ads_addon_required', SHOP, undefined, NO_ADS, 'billing'],
    [
      402,
      'payment_required',
      'Your card needs a charge',
      card(true),
      /^Zernio needs a card check first\. Do it in Zernio billing/,
      'cardCheck',
    ],
    [402, 'payment_required', 'The card needs a charge', card(false), /Ask the owner of your Zernio workspace/, undefined],
    [
      402,
      'payment_required',
      'Pay first.',
      { paymentReason: null, canAddCard: false },
      /something in its billing first\. Ask the owner/,
      undefined,
    ],
    [402, 'payment_required', 'Account paused: payment required.', {}, /something in its billing first\. Look there/, 'billing'],
    [
      402,
      'payment_required',
      'Add a payment method.',
      { paymentReason: 'free_tier_exceeded', canAddCard: true },
      'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.',
      'addCard',
    ],
    [
      402,
      'payment_required',
      'Add a payment method to connect more than 2 accounts.',
      { paymentReason: 'free_tier_exceeded', canAddCard: true, freeTierAccountLimit: 2, hasPaymentMethod: false },
      'Your 2 free Zernio accounts are in use. Add a card in Zernio billing to connect more.',
      'addCard',
    ],
    [
      402,
      'payment_required',
      'You have 9 connected accounts, which reaches the 9-account limit on your contract. Contact us to raise it.',
      { paymentReason: 'enterprise_required', dashboardUrl: 'https://other.example' },
      'Your Zernio contract has no room for more accounts. Contact Zernio to add more, then connect again.',
      'contact',
    ],
  ])('says what to do in Zernio first, and names its page: %s %s, %s', async (status, code, said, details, message, zernioPage) => {
    routes['POST /connections'] = () => failure(status, code, said, details);
    const refused = await startAdsLogin('google', RETURN).catch((error: unknown) => error as { message: string; details?: unknown });
    expect(refused).toMatchObject({ status: 409, message: typeof message === 'string' ? message : expect.stringMatching(message) });
    expect((refused as { details?: unknown }).details).toEqual(zernioPage && { zernioPage });
  });
  describe('a failure that passes', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const busy = (seconds?: number) =>
      new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'Limit of 60 requests per minute reached.' } }), {
        status: 429,
        headers: seconds ? { 'Retry-After': String(seconds) } : {},
      });
    /** The first answers of the route, then the good one. */
    const first = (route: string, bad: (() => Response)[], good: () => unknown) => {
      const left = [...bad];
      routes[route] = () => (left.shift() ?? good)();
    };
    const asked = (route: string) => calls.filter(({ path }) => path === route).length;
    const start = async () => {
      const outcome = startAdsLogin('google', RETURN).then(
        ({ url }) => url,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(20_000);
      return outcome;
    };
    const LINK = 'https://login.example/start';

    it.each([
      ['the login is refused once because Zernio is busy', 'POST /connections', () => busy(2), () => connection()],
      ['a read meets an error of Zernio', 'GET /account-health', () => failure(503, 'temporarily_unavailable', 'x'), () => page([])],
      [
        'a read is not answered',
        'GET /profiles',
        () => {
          throw new TypeError('fetch failed');
        },
        () => page([{ id: id('2') }]),
      ],
    ])('is over by itself: %s', async (_name, route, bad, good) => {
      routes['POST /connections'] = () => connection();
      first(route, [bad as () => Response], good);
      expect(await start()).toBe(LINK);
      expect(asked(route)).toBe(2);
    });
    it('is tried a second time and not more, then says that Zernio is busy', async () => {
      routes['POST /connections'] = () => busy();
      expect(await start()).toMatchObject({ status: 503, message: 'Zernio is busy. Try again later.' });
      expect(asked('POST /connections')).toBe(2);
    });
    it('is not tried again before the time that Zernio gives', async () => {
      routes['POST /connections'] = () => busy(30);
      expect(await start()).toMatchObject({ status: 503 });
      expect(asked('POST /connections')).toBe(1);
    });
    it('says the time that Zernio gives when it is longer than a minute', async () => {
      routes['POST /connections'] = () => busy(900);
      expect(await start()).toMatchObject({ status: 503, message: 'Zernio is busy. Try again in 15 minutes.' });
    });
    it.each([
      [401, 'invalid_credentials'],
      [402, 'payment_required'],
      [403, 'ads_addon_required'],
      // Zernio may have opened the login before the error.
      [500, 'internal_error'],
    ])('does not ask for the login again after %s', async (status, code) => {
      routes['POST /connections'] = () => failure(status, code, 'No');
      expect(await start()).toBeInstanceOf(Error);
      expect(asked('POST /connections')).toBe(1);
    });
    it('gives the link after an answer that takes ten seconds', async () => {
      routes['POST /connections'] = () => connection();
      fakeZernio.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        return Response.json(page([]));
      });
      expect(await start()).toBe(LINK);
    });
    it('ends all calls together in words, before the 60 s of the route', async () => {
      const limits = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const limit = new AbortController();
        setTimeout(() => limit.abort(new DOMException('no time left', 'TimeoutError')), ms);
        return limit.signal;
      });
      const slow = (ms: number) => (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          setTimeout(() => resolve(Response.json(page([]))), ms);
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
      fakeZernio.mockImplementationOnce(slow(44_000)).mockImplementationOnce(slow(44_000));
      const started = Date.now();
      let took = 0;
      const outcome = startAdsLogin('google', RETURN).catch((error: unknown) => {
        took = Date.now() - started;
        return error;
      });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(took).toBe(50_000);
      expect(await outcome).toMatchObject({ status: 502, message: 'Zernio did not answer in time. Try again.' });
      limits.mockRestore();
    });
  });
  it('says what went wrong at Zernio, and to try again, after a write too: a start of a login changed nothing that a reload shows', async () => {
    const textAfter = async (method: 'GET' | 'POST', bad: () => Response) => {
      routes[`${method} /probe`] = bad;
      const call = ask((zernio) => (method === 'GET' ? zernio.get('/probe', {}, z.string()) : zernio.post('/probe', {}, z.string())));
      return call.catch((error: Error) => error.message);
    };
    const dropped = () => {
      throw new TypeError('fetch failed');
    };
    expect(await textAfter('GET', () => failure(500, 'internal_error', 'No'))).toBe('Zernio has a problem now. Try again.');
    expect(await textAfter('POST', () => failure(503, 'x', 'No'))).toBe('Zernio has a problem now. Try again.');
    expect(await textAfter('GET', () => Response.json({}))).toBe("Madison did not understand Zernio's answer. Try again.");
    expect(await textAfter('POST', dropped)).toBe('Madison did not reach Zernio. Try again.');
  });
  it('says that nothing is changed only when no earlier call of the same run can have changed something', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    routes['POST /last'] = () => failure(400, 'x', 'No');
    routes['GET /read'] = () => 'ok';
    const first = async (method: 'GET' | 'POST', path: string) => {
      const call = ask(async (zernio) => {
        await (method === 'GET' ? zernio.get(path, {}, z.string()) : zernio.post(path, {}, z.string())).catch(() => {});
        await zernio.post('/last', {}, z.string());
      });
      return call.catch((error: Error) => error.message.replace(/ \(Error ID.*/, ''));
    };
    const [unchanged, unsaid] = [
      'Zernio did not take this, and Madison does not know why. Nothing is changed.',
      'Zernio did not take this, and Madison does not know why.',
    ];
    expect(await first('GET', '/read')).toBe(unchanged);
    const answers: [unknown, string][] = [
      [() => 'ok', unsaid],
      [() => failure(400, 'x', 'No'), unchanged],
      [() => failure(503, 'x', 'No'), unsaid],
      [
        () => {
          throw new TypeError('fetch failed');
        },
        unsaid,
      ],
    ];
    for (const [answer, text] of answers) {
      routes['POST /write'] = answer as Handler;
      expect(await first('POST', '/write')).toBe(text);
    }
    routes['POST /last'] = () => failure(408, 'x', 'Too slow');
    expect(await first('GET', '/read')).toBe(unsaid);
    log.mockRestore();
  });
  it('does not say that nothing is changed when it cannot read how a login ended: that login can have connected', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    routes['GET /connections/c-new'] = () => failure(400, 'x', 'No');
    const refused = await readAdsLogin('google', 'c-new').catch((error: Error) => error.message);
    expect(refused).toMatch(/^Zernio did not take this, and Madison does not know why\. \(Error ID: /);
    log.mockRestore();
  });
  it('answers 503 and asks Zernio nothing with no key', async () => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    vi.stubEnv('ZERNIO_STAFF_API_KEY', '');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 503 });
    expect(fakeZernio).not.toHaveBeenCalled();
  });
  it('shows no raw text of Zernio, in a refusal and in a login that failed', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    routes['POST /connections'] = () => failure(400, 'x', fakeProviderError());
    const refused = await startAdsLogin('google', RETURN).catch((error: Error) => error.message);
    expect(refused).toMatch(/^Zernio did not take this, and Madison does not know why\. Nothing is changed\. \(Error ID: /);
    routes[`GET /connections/${id('d')}`] = () => connection({ status: 'failed', error: { code: 'x', message: fakeProviderError() } });
    const { message } = await readAdsLogin('google', id('d'));
    expect(message).toMatch(/^Google or Zernio did not finish the login\. Try again\. \(Error ID: /);
    expect(leaksIn(`${String(refused)} ${message}`)).toEqual([]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
  it('writes one line for each refusal: the call, the answer and the time, and nothing of the person or of the text of Zernio', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    routes['POST /connections'] = () => failure(402, 'payment_required', 'Pay for person@example.com first');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409 });
    routes['GET /profiles'] = () => page([]);
    routes['POST /profiles'] = () => failure(403, 'insufficient_permissions', 'person@example.com may not');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409 });
    await expect(readAdsLogin('google', 'd1'.repeat(12))).rejects.toThrow();
    routes[`GET /connections/${'d1'.repeat(12)}`] = () => failure(404, `gone ${id('e')}`, 'gone');
    await expect(readAdsLogin('google', 'd1'.repeat(12))).rejects.toMatchObject({ status: 404 });
    const lines = warn.mock.calls.map(([, fields]) => fields);
    expect(lines[0]).toEqual({ route: 'POST /connections', ms: expect.any(Number), status: 402, code: 'payment_required', reason: 'http' });
    expect(lines[1]).toEqual({ route: 'POST /profiles', status: 403, code: 'insufficient_permissions' });
    expect(lines.at(-1)).toEqual({ route: 'GET /connections/{id}', ms: expect.any(Number), status: 404, code: undefined, reason: 'http' });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/example\.com|d1d1|eeee/);
    warn.mockRestore();
  });
  it.each([
    [{ status: 'connected' }, { status: 'connected', message: null }],
    [{ status: 'awaiting_authorization' }, { status: 'pending', message: null }],
    [{ status: 'awaiting_selection' }, { status: 'pending', message: null }],
    [
      { status: 'failed', error: { code: 'access_denied', message: 'You have read-only access' } },
      {
        status: 'failed',
        message: expect.stringMatching(/^Zernio did not allow this for your Zernio login/),
        zernioPage: 'settingsRights',
      },
    ],
    [
      { status: 'failed', error: { code: 'google_ads_access_denied', message: 'google_ads_access_denied' } },
      {
        status: 'failed',
        message: expect.stringMatching(/^Zernio did not allow this for your Zernio login/),
        zernioPage: 'settingsRights',
      },
    ],
    [
      { status: 'failed', error: { code: 'meta_ads_authorization_denied', message: 'No' } },
      { status: 'failed', message: 'Access was not allowed.', denied: true },
    ],
    [
      { status: 'failed', error: { code: 'google_ads_auth_failed', message: 'access_denied' } },
      { status: 'failed', message: 'Access was not allowed.', denied: true },
    ],
    // Only a whole code: a word that has it inside says something else.
    [
      { status: 'failed', error: { code: 'x', message: 'access_denied_retry_later' } },
      { status: 'failed', message: NOT_FINISHED },
    ],
    [
      { status: 'failed', error: { code: 'google_ads_auth_failed', message: 'The code was used before' } },
      { status: 'failed', message: NOT_FINISHED },
    ],
    [
      { status: 'failed', error: null },
      { status: 'failed', message: NOT_FINISHED },
    ],
    [{ status: 'expired' }, { status: 'failed', message: 'The login took too long. Try again.' }],
  ])('reads how a login ended from Zernio: %j', async (zernio, outcome) => {
    routes[`GET /connections/${id('d')}`] = () => connection(zernio);
    expect(await readAdsLogin('google', id('d'))).toEqual(outcome);
  });
  it.each([
    ['the one of the chosen ad account', [id('a')], { ofChosen: true }],
    ['one of several', [id('b'), id('a')], { ofChosen: true }],
    ['another one', [id('b')], { ofChosen: false }],
    ['not named', [], {}],
    ['not in the answer', undefined, {}],
  ])('says whether a login that worked is the one of the chosen ad account: %s', async (_name, accountIds, says) => {
    const accounts = [{ platform: 'google', socialAccountId: id('a') }];
    vi.spyOn(activeWorkspace, 'activeCompanyConfig').mockReturnValue({ accounts } as never);
    routes[`GET /connections/${id('d')}`] = () => connection({ status: 'connected', accountIds });
    expect(await readAdsLogin('google', id('d'))).toEqual({ status: 'connected', message: null, ...says });
    // No ad account of this platform is chosen: there is nothing to say.
    expect(await readAdsLogin('meta', id('d'))).toEqual({ status: 'connected', message: null });
    vi.mocked(activeWorkspace.activeCompanyConfig).mockRestore();
  });
  it('takes the reason of the way back only for a login that Zernio refused for its billing', async () => {
    const words = { reason: 'free_tier_exceeded', canAddCard: true } as const;
    routes[`GET /connections/${id('d')}`] = () =>
      connection({ status: 'failed', error: { code: 'payment_required', message: 'payment_required' } });
    expect(await readAdsLogin('google', id('d'), words)).toEqual({
      status: 'failed',
      message: 'Zernio needs a card to connect more accounts. Add one in Zernio billing, then connect again.',
      zernioPage: 'addCard',
    });
    expect(await readAdsLogin('google', id('d'))).toMatchObject({
      message: expect.stringMatching(/something in its billing/),
      zernioPage: 'billing',
    });
    routes[`GET /connections/${id('d')}`] = () => connection({ status: 'connected' });
    expect(await readAdsLogin('google', id('d'), words)).toEqual({ status: 'connected', message: null });
    routes[`GET /connections/${id('d')}`] = () =>
      connection({ status: 'failed', error: { code: 'google_ads_auth_failed', message: 'The code was used before' } });
    expect(await readAdsLogin('google', id('d'), words)).toEqual({ status: 'failed', message: NOT_FINISHED });
  });
  it.each([
    ['google', 'missing_google_permissions', {}, /tick the Google Ads box/],
    ['google', 'google_ads_no_ad_accounts', {}, /has no Google Ads account that Madison can use/],
    ['google', 'google_ads_no_ad_accounts', { loginReason: 'google_ads_account_not_enabled' }, /is not active/],
    ['google', 'google_ads_quota_exhausted', {}, /Try again later/],
    ['google', 'account_already_connected', {}, /in another profile/],
    ['meta', 'invalid_field_value', { loginReason: 'ad_accounts_not_granted' }, /choose your ad accounts on Meta’s page/],
    ['meta', 'invalid_field_value', { loginReason: 'no_pages_granted' }, /make one if you have none.*tick the Page/],
    // The code alone says nothing, and a reason beside another code is only a word in an address.
    ['meta', 'invalid_field_value', {}, /^Meta or Zernio did not finish the login\. Try again\. /],
    ['meta', 'reconnect_required', { loginReason: 'no_pages_granted' }, /^Meta or Zernio did not finish the login\. Try again\. /],
  ] as const)('has a sentence for each failure that Zernio names: %s, %s %j', async (platform, code, words, text) => {
    routes[`GET /connections/${id('d')}`] = () => connection({ status: 'failed', error: { code, message: 'Words of Zernio' } });
    const { status, message } = await readAdsLogin(platform, id('d'), words);
    expect(status).toBe('failed');
    expect(message).toMatch(text);
    expect(message).not.toContain('Words of Zernio');
  });
});
