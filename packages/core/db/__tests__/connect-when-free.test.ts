import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

import { connectWhenFree, isNoFreeConnection, NoFreeConnectionError } from '../connect-when-free';
import { readConnectionRoom } from '../connection-room';

const full = () =>
  Object.assign(new Error('remaining connection slots are reserved for roles with the SUPERUSER attribute'), { code: '53300' });

/** A client whose connect gives the next outcome; each try is a new client, as a pg.Client connects once. */
function clients(outcomes: Array<Error | 'ok'>) {
  const made: Array<{ ended: boolean }> = [];
  const open = () => {
    const outcome = outcomes[made.length] ?? 'ok';
    const client = { ended: false, on: vi.fn(), connect: vi.fn(), end: vi.fn() };
    client.connect.mockImplementation(async () => {
      if (outcome !== 'ok') throw outcome;
    });
    client.end.mockImplementation(async () => {
      client.ended = true;
    });
    made.push(client);
    return client as unknown as pg.Client;
  };
  return { open, made };
}

describe('connectWhenFree', () => {
  it('waits while the database has no free slot, then connects with a new client', async () => {
    const { open, made } = clients([full(), full(), 'ok']);
    const waits: number[] = [];
    const client = await connectWhenFree(open, { waits: [5, 10, 20], sleep: async (ms) => void waits.push(ms), log: () => {} });
    expect(client).toBe(made[2]);
    expect(waits).toEqual([5, 10]);
    expect(made.slice(0, 2).every((one) => one.ended)).toBe(true);
  });

  it('gives up with a message of its own, never a refused check', async () => {
    const { open } = clients([full(), full(), full()]);
    const tried = connectWhenFree(open, { waits: [5, 10], sleep: async () => {}, log: () => {} });
    await expect(tried).rejects.toBeInstanceOf(NoFreeConnectionError);
    await expect(connectWhenFree(clients([full()]).open, { waits: [], sleep: async () => {}, log: () => {} })).rejects.toThrow(
      /has no free connection.*stayed taken/,
    );
  });

  it('throws any other error at once', async () => {
    const { open, made } = clients([new Error('password authentication failed')]);
    await expect(connectWhenFree(open, { waits: [5], sleep: async () => {}, log: () => {} })).rejects.toThrow(/password authentication/);
    expect(made).toHaveLength(1);
  });

  it('knows the refusal by its code or its words', () => {
    expect(isNoFreeConnection({ code: '53300' })).toBe(true);
    expect(isNoFreeConnection(new Error('sorry, too many clients already'))).toBe(true);
    expect(isNoFreeConnection(new Error('connection refused'))).toBe(false);
    expect(isNoFreeConnection(null)).toBe(false);
  });
});

describe('readConnectionRoom', () => {
  it('reads max_connections, the reserved slots and the sessions by login and state', async () => {
    const query = vi.fn(async (text: string) =>
      text.includes('max_connections')
        ? { rows: [{ max_connections: 100, reserved: 3 }] }
        : {
            rows: [
              { login: 'madison_web', state: 'idle', count: 40 },
              { login: '?', state: '?', count: 2 },
            ],
          },
    );
    expect(await readConnectionRoom(query)).toEqual({
      maxConnections: 100,
      reserved: 3,
      sessions: [
        { login: 'madison_web', state: 'idle', count: 40 },
        { login: '?', state: '?', count: 2 },
      ],
    });
  });
});
