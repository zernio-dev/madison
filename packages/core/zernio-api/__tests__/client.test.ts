import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { tryAgainText } from '../client';
import { createZernioApi, zernioApiFromEnv, ZernioApiError, zernioApiKey } from '../index';

const okSchema = z.object({ ok: z.literal(true) });

function fakeFetch(response: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(async () => response());
}

/** The error a call fails with; the test fails if the call succeeds. */
async function failure(call: Promise<unknown>): Promise<ZernioApiError> {
  const error = await call.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ZernioApiError)) throw new Error(`expected a ZernioApiError, got ${String(error)}`);
  return error;
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });

describe('tryAgainText', () => {
  it.each([
    [undefined, 'Try again later.'],
    [5, 'Try again in a minute.'],
    [61, 'Try again in 2 minutes.'],
    [900, 'Try again in 15 minutes.'],
    [3600, 'Try again in an hour.'],
    [3601, 'Try again in 2 hours.'],
    [86_400, 'Try again in 24 hours.'],
  ])('says after %s seconds: %s', (seconds, text) => expect(tryAgainText(seconds)).toBe(text));
});

describe('createZernioApi', () => {
  it('sends the key and the query, lists comma-separated and undefined left out', async () => {
    const fetchImpl = fakeFetch(() => json({ ok: true }));
    const api = createZernioApi({ baseUrl: 'https://zernio.test/', apiKey: 'sk_staff', fetchImpl });
    await expect(
      api.get('/api/v1/ads/ad-sets', { adSetId: ['1', '2'], view: 'summary', page: 2, live: false, campaignId: undefined }, okSchema),
    ).resolves.toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://zernio.test/api/v1/ads/ad-sets?adSetId=1%2C2&view=summary&page=2&live=false');
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({ Authorization: 'Bearer sk_staff', Accept: 'application/json' });
    expect(init?.body).toBeUndefined();
  });

  it('posts a JSON body', async () => {
    const fetchImpl = fakeFetch(() => json({ ok: true }));
    await createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).post(
      '/api/v1/ads/changes/c1/reject',
      { reason: 'no' },
      okSchema,
    );
    const [, init] = fetchImpl.mock.calls[0];
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"reason":"no"}');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it("reads Zernio's error envelope on an HTTP error", async () => {
    const fetchImpl = fakeFetch(() =>
      json({ error: 'Invalid accountId format', type: 'invalid_request_error', code: 'invalid_parameter' }, { status: 400 }),
    );
    const error = await failure(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).get('/api/v1/ads', {}, okSchema),
    );
    expect(error).toMatchObject({
      reason: 'http',
      message: 'GET /api/v1/ads: 400 Invalid accountId format',
      details: { status: 400, code: 'invalid_parameter' },
    });
  });

  it('quotes a body that is not the envelope, cut short', async () => {
    const fetchImpl = fakeFetch(() => new Response('x'.repeat(1000), { status: 502 }));
    const error = await failure(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).get('/api/v1/ads', {}, okSchema),
    );
    expect(error.reason).toBe('http');
    expect(error.message).toBe(`GET /api/v1/ads: 502 ${'x'.repeat(300)}`);
  });

  it('marks a 429 as rate limited, with its Retry-After', async () => {
    const fetchImpl = fakeFetch(() => json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '30' } }));
    const error = await failure(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).get('/api/v1/changelog', {}, okSchema),
    );
    expect(error).toMatchObject({ reason: 'rate-limited', details: { status: 429, retryAfterSeconds: 30 } });
  });

  it('refuses an answer of another shape, naming the field', async () => {
    const fetchImpl = fakeFetch(() => json({ ok: 'yes' }));
    const error = await failure(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).get('/api/v1/ads', {}, okSchema),
    );
    expect(error.reason).toBe('shape');
    expect(error.message).toMatch(/^GET \/api\/v1\/ads: unexpected answer \(ok: /);
  });

  it('refuses an answer that is not JSON', async () => {
    const fetchImpl = fakeFetch(() => new Response('<html>', { status: 200 }));
    const error = await failure(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl }).get('/api/v1/ads', {}, okSchema),
    );
    expect(error.reason).toBe('shape');
  });

  it('tells a network failure from a timeout', async () => {
    const network = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    await expect(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl: network }).get('/api/v1/ads', {}, okSchema),
    ).rejects.toMatchObject({ reason: 'network', message: 'GET /api/v1/ads: fetch failed' });
    const slow = fakeFetch(() => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    await expect(
      createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', timeoutMs: 5, fetchImpl: slow }).get('/api/v1/ads', {}, okSchema),
    ).rejects.toMatchObject({ reason: 'timeout', message: 'GET /api/v1/ads: no answer in 5 ms' });
  });
});

describe('what the client refuses or reports', () => {
  const api = (fetchImpl: typeof fetch) => createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'k', fetchImpl });

  it('refuses an empty list, a comma inside an item and a path without a leading slash, before any call', async () => {
    const fetchImpl = fakeFetch(() => json({ ok: true }));
    expect(await failure(api(fetchImpl).get('/api/v1/ads/ad-sets', { adSetId: [] }, okSchema))).toMatchObject({
      reason: 'request',
      message: expect.stringContaining('adSetId is an empty list'),
    });
    expect(await failure(api(fetchImpl).get('/api/v1/ads/ad-sets', { adSetId: ['1,2'] }, okSchema))).toMatchObject({
      reason: 'request',
      message: expect.stringContaining('comma'),
    });
    expect(await failure(api(fetchImpl).get('api/v1/ads', {}, okSchema))).toMatchObject({ reason: 'request' });
    expect(
      await failure(createZernioApi({ baseUrl: 'zernio.com', apiKey: 'k', fetchImpl }).get('/api/v1/ads', {}, okSchema)),
    ).toMatchObject({ reason: 'request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not follow a redirect, and says where it pointed', async () => {
    const fetchImpl = fakeFetch(() => new Response(null, { status: 308, headers: { Location: 'https://www.zernio.test/api/v1/ads' } }));
    const error = await failure(api(fetchImpl).get('/api/v1/ads', {}, okSchema));
    expect(fetchImpl.mock.calls[0][1]?.redirect).toBe('manual');
    expect(error).toMatchObject({ reason: 'http', details: { status: 308 } });
    expect(error.message).toContain('redirect to https://www.zernio.test/api/v1/ads');
  });

  it('reads an empty answer as undefined', async () => {
    const fetchImpl = fakeFetch(() => new Response(null, { status: 204 }));
    await expect(api(fetchImpl).request({ method: 'DELETE', path: '/api/v1/x', schema: z.undefined() })).resolves.toBeUndefined();
  });

  it('reports a body that stops arriving as a timeout, not a wrong shape', async () => {
    const stalled = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new DOMException('The operation timed out.', 'TimeoutError'));
        },
      }),
    );
    const error = await failure(api(fakeFetch(() => stalled)).get('/api/v1/ads', {}, okSchema));
    expect(error.reason).toBe('timeout');
  });

  it('ends a call when its caller has no time left, and says so', async () => {
    const stop = new AbortController();
    const hangs: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        stop.abort();
      });
    const error = await failure(api(hangs).request({ method: 'GET', path: '/api/v1/ads', schema: okSchema, stop: stop.signal }));
    expect(error).toMatchObject({ reason: 'timeout', message: 'GET /api/v1/ads: stopped, no time left' });
  });

  it("keeps Zernio's message on a 429, and reads Retry-After as a date", async () => {
    const at = new Date(Date.now() + 90_000).toUTCString();
    const fetchImpl = fakeFetch(() => json({ error: 'Daily quota exceeded' }, { status: 429, headers: { 'Retry-After': at } }));
    const error = await failure(api(fetchImpl).get('/api/v1/ads', {}, okSchema));
    expect(error.message).toBe('GET /api/v1/ads: rate limited Daily quota exceeded');
    expect(error.details.retryAfterSeconds).toBeGreaterThan(80);
    expect(error.details.retryAfterSeconds).toBeLessThanOrEqual(90);
  });
});

describe('zernioApiFromEnv', () => {
  it('needs the key, and an http(s) ZERNIO_URL', () => {
    expect(() => zernioApiFromEnv({})).toThrow('ZERNIO_API_KEY');
    expect(zernioApiKey({ ZERNIO_API_KEY: 'new', ZERNIO_STAFF_API_KEY: 'old' })).toBe('new');
    expect(zernioApiKey({ ZERNIO_API_KEY: '', ZERNIO_STAFF_API_KEY: 'old' })).toBe('old');
    expect(() => zernioApiFromEnv({ ZERNIO_STAFF_API_KEY: 'k', ZERNIO_URL: 'zernio.com' })).toThrow('ZERNIO_URL');
    expect(() => zernioApiFromEnv({ ZERNIO_STAFF_API_KEY: 'k', ZERNIO_URL: 'ftp://zernio.com' })).toThrow('ZERNIO_URL');
  });

  it('defaults to zernio.com', async () => {
    const fetchImpl = fakeFetch(() => json({ ok: true }));
    vi.stubGlobal('fetch', fetchImpl);
    try {
      await zernioApiFromEnv({ ZERNIO_STAFF_API_KEY: 'k' }).get('/api/v1/changelog', {}, okSchema);
      await zernioApiFromEnv({ ZERNIO_STAFF_API_KEY: 'k', ZERNIO_URL: 'https://preview.zernio.test' }).get(
        '/api/v1/changelog',
        {},
        okSchema,
      );
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'https://zernio.com/api/v1/changelog',
      'https://preview.zernio.test/api/v1/changelog',
    ]);
  });
});
