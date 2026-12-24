import { EventEmitter } from 'node:events';
import type { PoolClient } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@madison/core/logger';
import { cloudMode } from '../../madison/install-mode';
import { createPool, currentWorkspaceId, getDb, liveDatabase, withWorkspace } from '../client';
import { withRequestDatabase } from '../request-database';

const CONNECTION_STRING = 'postgres://user:pass@localhost:5432/madison';

/** A stand-in for a pg client: an EventEmitter with the query and end that the pool's 'connect' listener wraps. */
function fakeClient(query: (...args: unknown[]) => unknown) {
  const end = vi.fn(async () => {});
  const client = Object.assign(new EventEmitter(), { query, end });
  return { client: client as unknown as PoolClient, end };
}

const timeout = () => new Error('Query read timeout');

describe('createPool', () => {
  afterEach(() => vi.restoreAllMocks());

  it('times out queries after 60 s, as Zernio does', () => {
    const pool = createPool(CONNECTION_STRING);
    expect((pool as unknown as { options: { query_timeout?: number } }).options.query_timeout).toBe(60_000);
  });

  it('logs an idle connection error on the pool as a warning instead of throwing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pool = createPool(CONNECTION_STRING);
    const error = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', error)).not.toThrow();
    expect(warn).toHaveBeenCalledWith('Postgres idle connection lost', { error });
  });

  it('logs a checked-out connection error as a warning instead of throwing', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pool = createPool(CONNECTION_STRING);
    const { client } = fakeClient(() => Promise.resolve());
    pool.emit('connect', client);
    const error = new Error('Connection terminated unexpectedly');
    expect(() => client.emit('error', error)).not.toThrow();
    expect(warn).toHaveBeenCalledWith('Postgres connection lost', { error });
  });

  it('says nothing of a closed socket on an idle connection, and still warns of it on one in use and of every other error', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pool = createPool(CONNECTION_STRING);
    const { client } = fakeClient(() => Promise.resolve());
    const closed = new TypeError('This socket has been closed.');
    // As pg-pool does it: an idle connection tells its own listener, and then the pool.
    const failIdle = (error: Error) => {
      client.emit('error', error);
      pool.emit('error', error, client);
    };
    pool.emit('connect', client);
    pool.emit('acquire', client);
    client.emit('error', closed);
    expect(warn.mock.calls).toEqual([['Postgres connection lost', { error: closed }]]);
    warn.mockClear();
    pool.emit('release', undefined as unknown as Error, client);
    expect(() => failIdle(closed)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    const other = new Error('This socket has been closed. The server went away');
    failIdle(other);
    expect(warn.mock.calls).toEqual([
      ['Postgres connection lost', { error: other }],
      ['Postgres idle connection lost', { error: other }],
    ]);
  });

  it('ends a connection whose query timed out, once, and logs why', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pool = createPool(CONNECTION_STRING);
    const { client, end } = fakeClient(() => Promise.reject(timeout()));
    pool.emit('connect', client);
    await expect(client.query('select 1')).rejects.toThrow('Query read timeout');
    await expect(client.query('rollback')).rejects.toThrow('Query read timeout');
    expect(end).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      'Postgres query timed out: connection discarded',
      expect.objectContaining({ queryTimeoutMs: 60_000 }),
    );
  });

  it('ends a connection whose callback query timed out, even when the callback throws', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pool = createPool(CONNECTION_STRING);
    const { client, end } = fakeClient((_text: unknown, callback: unknown) => (callback as (error: unknown) => void)(timeout()));
    pool.emit('connect', client);
    const callback = vi.fn(() => {
      throw new Error('caller bug');
    });
    const query = client.query as unknown as (text: string, callback: (error: unknown) => void) => void;
    expect(() => query('select 1', callback)).toThrow('caller bug');
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ message: 'Query read timeout' }));
    expect(end).toHaveBeenCalledOnce();
  });

  it('keeps a connection whose query failed for another reason', async () => {
    const pool = createPool(CONNECTION_STRING);
    const { client, end } = fakeClient(() => Promise.reject(new Error('duplicate key value')));
    pool.emit('connect', client);
    await expect(client.query('select 1')).rejects.toThrow('duplicate key value');
    expect(end).not.toHaveBeenCalled();
  });
});

// The transaction of MADISON_MODE=cloud needs a Postgres: apps/scheduler/src/row-security.test.ts runs it.
describe('withWorkspace outside cloud mode', () => {
  const selfHosted = { MADISON_AUTH: 'local' };

  afterEach(() => vi.unstubAllEnvs());

  it('names the workspace for the code under it and uses the pool, as before', async () => {
    vi.stubEnv('DATABASE_URL', CONNECTION_STRING);
    const pool = getDb();
    expect(currentWorkspaceId()).toBeNull();
    const seen = await withWorkspace('old-bikes', async (db) => ({ db, inside: getDb(), workspace: currentWorkspaceId() }), selfHosted);
    expect(seen).toEqual({ db: pool, inside: pool, workspace: 'old-bikes' });
    expect(currentWorkspaceId()).toBeNull();
  });

  it('joins the same workspace, and refuses another one or an id that is no workspace id', async () => {
    vi.stubEnv('DATABASE_URL', CONNECTION_STRING);
    const inner = await withWorkspace('a', () => withWorkspace('a', async () => currentWorkspaceId(), selfHosted), selfHosted);
    expect(inner).toBe('a');
    await expect(withWorkspace('a', () => withWorkspace('b', async () => 'leaked', selfHosted), selfHosted)).rejects.toThrow(
      'already in another workspace',
    );
    for (const id of ['', 'A', '-a', 'a b', "a'; drop table x; --", 'a'.repeat(65)])
      await expect(withWorkspace(id, async () => 'ran', selfHosted)).rejects.toThrow('not a workspace id');
  });

  it('ends the scope with withWorkspace, also for work it started and did not await', async () => {
    vi.stubEnv('DATABASE_URL', CONNECTION_STRING);
    let later: Promise<string | null> = Promise.resolve('not run');
    await withWorkspace(
      'a',
      async () => {
        later = new Promise((resolve) => setTimeout(() => resolve(currentWorkspaceId()), 5));
      },
      selfHosted,
    );
    expect(await later).toBeNull();
    // A new withWorkspace from that work starts its own scope.
    expect(await withWorkspace('b', async () => currentWorkspaceId(), selfHosted)).toBe('b');
  });

  it('is on only for MADISON_MODE=cloud (install-mode.ts), and a typo throws', () => {
    expect(cloudMode({})).toBe(false);
    expect(cloudMode({ MADISON_MODE: 'self-hosted' })).toBe(false);
    expect(cloudMode({ MADISON_MODE: 'cloud' })).toBe(true);
    expect(() => cloudMode({ MADISON_MODE: 'Cloud' })).toThrow(/MADISON_MODE/);
  });
});

describe('getDb on Workers', () => {
  type WithPool = { $client: { options: { connectionString?: string; max?: number } } };

  it('gives each request scope its own pool of at most 5 connections, on the scope connection string', () => {
    const [a, again, b] = [
      ...withRequestDatabase(CONNECTION_STRING, () => [getDb(), getDb()]),
      withRequestDatabase(CONNECTION_STRING, () => getDb()),
    ] as unknown as WithPool[];
    expect(a).toBe(again);
    expect(b).not.toBe(a);
    expect(a.$client.options).toMatchObject({ connectionString: CONNECTION_STRING, max: 5 });
  });

  it('a handle kept across requests (liveDatabase) uses the pool of the request it runs in', () => {
    const kept = liveDatabase() as unknown as WithPool;
    const first = withRequestDatabase(CONNECTION_STRING, () => [kept.$client, (getDb() as unknown as WithPool).$client]);
    const second = withRequestDatabase(CONNECTION_STRING, () => kept.$client);
    expect(first[0]).toBe(first[1]);
    expect(second).not.toBe(first[0]);
  });

  it('a kept handle calls methods on the current database, with it as this', () => {
    const current = {
      tag: 'one',
      where(this: { tag: string }) {
        return this.tag;
      },
    };
    const kept = liveDatabase(() => current as never) as unknown as typeof current;
    expect(kept.where()).toBe('one');
    current.tag = 'two';
    expect(kept.where()).toBe('two');
    expect('where' in kept).toBe(true);
  });

  it('refuses the process pool on Workers, even with DATABASE_URL set', async () => {
    // A fresh module: an earlier test may have opened the process pool already.
    vi.resetModules();
    const fresh = await import('../client');
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    vi.stubEnv('DATABASE_URL', CONNECTION_STRING);
    try {
      expect(() => fresh.getDb()).toThrow('runs only inside withRequestDatabase');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
