import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn(), warn: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ execute: h.execute }) }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn } }));

import { GET } from '../health/route';

describe('GET /api/health', () => {
  afterEach(() => vi.resetAllMocks());

  it('answers 200 when the database answers, and is never cached', async () => {
    h.execute.mockResolvedValue({ rows: [{ now: new Date() }] });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('answers 503 with no detail when the database does not answer, and logs why', async () => {
    const error = new Error('connect ECONNREFUSED');
    h.execute.mockRejectedValue(error);
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'unavailable' });
    expect(h.warn).toHaveBeenCalledWith('Health check: the database did not answer', { error });
  });
});
