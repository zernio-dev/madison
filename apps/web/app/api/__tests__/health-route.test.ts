import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn(), warn: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ execute: h.execute }) }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn } }));

describe('GET /api/health', () => {
  let GET: () => Promise<Response>;

  // A new instance for each test: it keeps its last answer.
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.resetModules();
    ({ GET } = await import('../health/route'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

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

  it('asks the database once in 5 seconds, for a good and for a bad answer', async () => {
    h.execute.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ rows: [] });
    expect((await GET()).status).toBe(503);
    vi.advanceTimersByTime(4_900);
    const again = await GET();
    expect(again.status).toBe(503);
    expect(await again.json()).toEqual({ status: 'unavailable' });
    expect(h.execute).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(200);
    expect((await GET()).status).toBe(200);
    expect((await GET()).status).toBe(200);
    expect(h.execute).toHaveBeenCalledTimes(2);
  });
});
