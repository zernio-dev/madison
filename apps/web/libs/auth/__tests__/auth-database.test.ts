import { describe, expect, it, vi } from 'vitest';

// The login instance is built once and kept. On Workers each request has its own database pool, so the instance
// must reach the database of the request it serves, never the one of the request that built it.
const h = vi.hoisted(() => ({ current: { pool: 'first request' } }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.current }));
vi.mock('../config', () => ({ isLocalAuth: () => false, readAuthConfig: () => ({}) }));
vi.mock('../madison-auth', () => ({ createMadisonAuth: (_config: unknown, db: unknown) => ({ db }) }));

import { getAuth } from '../index';

describe('the kept login instance', () => {
  it('uses the database of the current request, not the one it was built in', () => {
    const kept = getAuth() as unknown as { db: { pool: string } };
    expect(kept.db.pool).toBe('first request');
    h.current = { pool: 'next request' };
    expect((getAuth() as unknown as { db: { pool: string } }).db.pool).toBe('next request');
  });
});
