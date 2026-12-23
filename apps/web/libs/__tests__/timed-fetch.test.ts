import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LONG_LIMIT_MS, NoAnswerError, READ_LIMIT_MS, timedFetch } from '../timed-fetch';

const h = { fetch: vi.fn<typeof fetch>() };
/** A server that never answers; it only sees the page give up. */
const silent: typeof fetch = (_url, init) =>
  new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));

beforeEach(() => {
  vi.useFakeTimers();
  h.fetch.mockReset();
  vi.stubGlobal('fetch', h.fetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('timedFetch', () => {
  it('gives the answer as it is, and asks with what the caller gave', async () => {
    h.fetch.mockResolvedValue(Response.json({ ok: true }, { status: 201, headers: { 'x-a': 'b' } }));
    const response = await timedFetch('/api/x', { method: 'POST', body: '{}', limitMs: 5, next: 'Look first.' });
    expect([response.status, response.headers.get('x-a'), await response.json()]).toEqual([201, 'b', { ok: true }]);
    expect(h.fetch.mock.calls[0]![1]).toEqual({ method: 'POST', body: '{}', signal: expect.any(AbortSignal) });
  });

  it('takes an answer that has no body', async () => {
    h.fetch.mockResolvedValue(new Response(null, { status: 204 }));
    expect((await timedFetch('/api/x', { method: 'DELETE' })).status).toBe(204);
  });

  it('a read ends at its limit, in plain words', async () => {
    h.fetch.mockImplementation(silent);
    const failed = timedFetch('/api/x').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    const error = (await failed) as NoAnswerError;
    expect(error).toBeInstanceOf(NoAnswerError);
    expect([error.message, error.late]).toEqual(['Madison did not answer in time. Try again.', true]);
  });

  it('a write with no answer never says that it failed', async () => {
    h.fetch.mockImplementation(silent);
    const failed = timedFetch('/api/x', { method: 'PUT', limitMs: LONG_LIMIT_MS }).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(LONG_LIMIT_MS);
    expect(await failed).toBe('Madison did not answer in time. It may still be done: look before you try again.');
  });

  it('an answer that stops half way ends too', async () => {
    h.fetch.mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({ start: (body) => init?.signal?.addEventListener('abort', () => body.error(new Error('aborted'))) }),
        ),
    );
    const failed = timedFetch('/api/x').catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(await failed).toMatch(/did not answer in time/);
  });

  it('a 504 of the host is no answer; a 504 with the words of a route keeps them', async () => {
    h.fetch.mockResolvedValueOnce(new Response('An error occurred', { status: 504 }));
    await expect(timedFetch('/api/x', { method: 'PUT' })).rejects.toMatchObject({
      message: 'Madison did not answer in time. It may still be done: look before you try again.',
      late: true,
    });
    h.fetch.mockResolvedValueOnce(Response.json({ error: 'The agent is slow. (Error ID: err_1)' }, { status: 504 }));
    const response = await timedFetch('/api/x', { method: 'PUT' });
    expect(await response.json()).toEqual({ error: 'The agent is slow. (Error ID: err_1)' });
  });

  it('puts a dropped connection in words, and not the text of the browser', async () => {
    h.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(timedFetch('/api/x')).rejects.toMatchObject({ message: 'The connection to Madison dropped. Try again.', late: false });
  });
});
