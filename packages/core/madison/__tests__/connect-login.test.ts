import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logger } from '@madison/core/logger';
import { fakeProviderError, leaksIn } from '@madison/errors/leaks';
import { readAdsLogin, startAdsLogin } from '../setup/connect-login';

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
const failure = (status: number, code: string, message: string) => Response.json({ error: { code, type: 'x', message } }, { status });

type Handler = (body: unknown, query: URLSearchParams) => unknown;
const calls: { method: string; path: string; body: unknown; auth: string | null }[] = [];
let routes: Record<string, Handler>;
/** A fake Zernio. A route that is not set is a test failure, not an empty answer. */
const fakeZernio = vi.fn<typeof fetch>(async (input, init) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  const name = `${init?.method} ${url.pathname.replace('/v2', '')}`;
  calls.push({ method: String(init?.method), path: name, body, auth: new Headers(init?.headers).get('authorization') });
  const handler = routes[name];
  if (!handler) throw new Error(`no fake for ${name}`);
  const answer = handler(body, url.searchParams);
  return answer instanceof Response ? answer : Response.json(answer);
});

const RETURN = 'http://127.0.0.1:3000/ad-accounts?connect=' + 'a'.repeat(32);

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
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
  it('takes the oldest profile when none is the default, and stops when the key has none', async () => {
    routes['GET /profiles'] = () => page([{ id: id('4') }, { id: id('5') }]);
    routes['POST /connections'] = () => connection();
    await startAdsLogin('google', RETURN);
    expect(calls.at(-1)?.body).toMatchObject({ profileId: id('4') });
    routes['GET /profiles'] = () => page([]);
    calls.length = 0;
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409 });
    expect(calls.map(({ path }) => path)).not.toContain('POST /connections');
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
  it("relays Zernio's refusal in its own words, and a refused key in ours", async () => {
    routes['POST /connections'] = () => failure(403, 'ads_addon_required', 'Ads add-on required');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409, message: 'Ads add-on required' });
    routes['POST /connections'] = () => failure(401, 'unauthorized', 'bad key');
    await expect(startAdsLogin('google', RETURN)).rejects.toMatchObject({ status: 409, message: expect.not.stringContaining(KEY) });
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
    expect(refused).toMatch(/^Zernio did not accept this\. Reload the page and try again\. \(Error ID: /);
    routes[`GET /connections/${id('d')}`] = () => connection({ status: 'failed', error: { code: 'x', message: fakeProviderError() } });
    const { message } = await readAdsLogin(id('d'));
    expect(message).toMatch(/^Zernio could not finish the login\. Connect again\. \(Error ID: /);
    expect(leaksIn(`${String(refused)} ${message}`)).toEqual([]);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
  it.each([
    [{ status: 'connected' }, { status: 'connected', message: null }],
    [{ status: 'awaiting_authorization' }, { status: 'pending', message: null }],
    [{ status: 'awaiting_selection' }, { status: 'pending', message: null }],
    [
      { status: 'failed', error: { code: 'access_denied', message: 'You did not allow it' } },
      { status: 'failed', message: 'Access was not allowed.', denied: true },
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
      { status: 'failed', message: 'access_denied_retry_later' },
    ],
    [
      { status: 'failed', error: { code: 'google_ads_auth_failed', message: 'The code was used before' } },
      { status: 'failed', message: 'The code was used before' },
    ],
    [
      { status: 'failed', error: null },
      { status: 'failed', message: 'Zernio could not finish the login.' },
    ],
    [{ status: 'expired' }, { status: 'failed', message: 'The login took too long. Connect again.' }],
  ])('reads how a login ended from Zernio: %j', async (zernio, outcome) => {
    routes[`GET /connections/${id('d')}`] = () => connection(zernio);
    expect(await readAdsLogin(id('d'))).toEqual(outcome);
  });
});
