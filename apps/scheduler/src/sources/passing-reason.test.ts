import { ZernioApiError } from '@madison/core/zernio-api/client';
import { describe, expect, it } from 'vitest';
import { allPassing, passingReason } from './passing-reason';

const answer = (status: number, more: object = {}) => passingReason(new ZernioApiError('x', 'http', { status, ...more }));
const limited = (retryAfterSeconds?: number) => passingReason(new ZernioApiError('x', 'rate-limited', { status: 429, retryAfterSeconds }));

describe('passingReason', () => {
  it('names an answer that can be another one some hours later', () => {
    expect([500, 502, 503, 504].map((status) => answer(status))).toEqual(['answer 500', 'answer 502', 'answer 503', 'answer 504']);
    expect(answer(422, { code: 'query_too_large' })).toBe('query too large');
    expect(passingReason(new ZernioApiError('x', 'timeout'))).toBe('timeout');
    expect(passingReason(new ZernioApiError('x', 'network'))).toBe('network');
    expect(limited(600)).toBe('rate limit');
  });

  it('is null for what only a person can repair, and for a limit that can be the one of a day', () => {
    expect([400, 401, 402, 403, 404, 422, 501].map((status) => answer(status))).toEqual(Array(7).fill(null));
    expect([limited(), limited(20 * 3600)]).toEqual([null, null]);
    expect(passingReason(new ZernioApiError('x', 'shape', { status: 200 }))).toBeNull();
    expect(passingReason(new ZernioApiError('x', 'request'))).toBeNull();
  });
});

describe('allPassing', () => {
  const failed = (passing?: string | null) => ({ status: 'failed', passing });
  it('wants every answer of Zernio to be one that passes, and at least one', () => {
    expect(allPassing([failed('answer 503'), failed('answer 502')])).toBe('answer 503');
    // The economics fail when the campaigns were not read: that says nothing of its own.
    expect(allPassing([failed('timeout'), failed()])).toBe('timeout');
    expect(allPassing([failed('answer 503'), failed(null)])).toBeNull();
    expect(allPassing([failed()])).toBeNull();
    expect(allPassing([])).toBeNull();
  });
});
