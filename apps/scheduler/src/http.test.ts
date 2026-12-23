import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sweep: vi.fn() }));
vi.mock('./run-scheduled', async (original) => ({ ...(await original<typeof import('./run-scheduled')>()), sweep: h.sweep }));

import { allAccounts, enabledAccounts } from './run-scheduled';
import { isAuthorizedBearer, parsePort, startSweepServer, type SweepClient, type SweepServer } from './http';

// Built in parts: a literal this long would look like a real secret to the secret scan.
const SECRET = ['test', 'secret'].join('-').padEnd(40, 'x');
const client = { fake: 'client' };
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const waitUntil = vi.fn();
const runtime = { env: { MADISON_SHADOW: 'off', ZERNIO_STAFF_API_KEY: 'k' }, waitUntil } as never;
let servers: SweepServer[];
let clientOf: SweepClient;
const beforeSweep = vi.fn();

async function start(...given: [] | [string | undefined]) {
  const secret = given.length === 0 ? SECRET : given[0];
  const server = await startSweepServer({
    route: { secret, runtime, client: () => clientOf(), beforeSweep, logger },
    host: '127.0.0.1',
    port: 0,
  });
  servers.push(server);
  return (path: string, { method = 'POST', body, token = SECRET }: { method?: string; body?: unknown; token?: string | null } = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method,
      headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
      body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body ?? { kind: 'hourly' })) : undefined,
    });
}

/** The answer's JSON, typed as far as these tests read it. */
const jsonOf = async (response: Response) =>
  (await response.json()) as { error?: string; sweepId?: string; status?: string; shadow?: boolean; accounts: unknown[] };

const outcomeOf = (config: { customerId: string; platform: string }, extra: object = {}) => ({
  customerId: config.customerId,
  platform: config.platform,
  sweepId: `sweep-${config.customerId}`,
  status: 'ok',
  counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 1 },
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  servers = [];
  clientOf = async () => ({ client: client as never });
  h.sweep.mockImplementation(async ({ accounts }) => accounts.map((account: never) => outcomeOf(account)));
});
afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
});

describe('POST /sweep: who may call it', () => {
  it('answers 401 with no secret, and with a wrong one, and runs no sweep', async () => {
    const call = await start();
    expect((await call('/sweep', { token: null })).status).toBe(401);
    expect((await call('/sweep', { token: 'wrong' })).status).toBe(401);
    expect((await call('/sweep', { token: `${SECRET}x` })).status).toBe(401);
    expect((await call('/sweep', { token: SECRET.slice(1) })).status).toBe(401);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('runs the sweep with the right secret', async () => {
    const call = await start();
    const response = await call('/sweep');
    expect(response.status).toBe(200);
    expect(h.sweep).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, '', 'short', 'x'.repeat(31)])(
    'refuses every request when CRON_SECRET is %j, even with that value as the token',
    async (secret) => {
      const call = await start(secret);
      for (const token of [secret ?? '', 'anything', null]) {
        const response = await call('/sweep', { token });
        expect(response.status).toBe(503);
        expect((await jsonOf(response)).error).toMatch(/CRON_SECRET/);
      }
      expect(h.sweep).not.toHaveBeenCalled();
    },
  );

  it('accepts a secret of exactly 32 characters', async () => {
    const exact = 'a'.repeat(32);
    const call = await start(exact);
    expect((await call('/sweep', { token: exact })).status).toBe(200);
  });

  it('never writes the secret in the log', async () => {
    const call = await start();
    await call('/sweep', { token: 'wrong-guess' });
    h.sweep.mockRejectedValue(new Error('boom'));
    await call('/sweep');
    expect(JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls])).not.toContain(SECRET);
  });

  it('compares the whole header in constant time over the same length', () => {
    expect(isAuthorizedBearer(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(isAuthorizedBearer(SECRET, SECRET)).toBe(false);
    expect(isAuthorizedBearer(undefined, SECRET)).toBe(false);
    expect(isAuthorizedBearer(`bearer ${SECRET}`, SECRET)).toBe(false);
  });
});

describe('other methods and paths', () => {
  it('answers 404 to everything but POST /sweep, before the secret is looked at', async () => {
    const call = await start();
    for (const [method, path] of [
      ['GET', '/sweep'],
      ['PUT', '/sweep'],
      ['POST', '/'],
      ['POST', '/routines'],
      ['POST', '/backfill-meta-changes'],
      ['POST', '/sweep/x'],
      ['GET', '/health'],
    ]) {
      for (const token of [SECRET, null]) expect((await call(path, { method, token })).status, `${method} ${path}`).toBe(404);
    }
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('answers 404, not 500, to odd request targets, and 404 to a path that only ends like /sweep', async () => {
    const call = await start();
    for (const path of ['//', '//x/sweep', '/sweep/', '/SWEEP', '/%73weep']) expect((await call(path)).status, path).toBe(404);
    expect(h.sweep).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('knows POST /sweep with a query string', async () => {
    const call = await start();
    expect((await call('/sweep?x=1')).status).toBe(200);
  });
});

describe('the sweep', () => {
  it('sweeps every enabled account, as a manual sweep, and answers like the hosted Worker', async () => {
    const call = await start();
    const response = await call('/sweep', { body: { kind: 'daily' } });
    const body = await jsonOf(response);
    expect(response.status).toBe(200);
    const [args] = h.sweep.mock.calls[0];
    expect(args).toMatchObject({ kind: 'daily', trigger: 'manual', client, runtime });
    expect(args.accounts).toEqual(enabledAccounts());
    expect(beforeSweep).toHaveBeenCalledTimes(1);
    // The process waits for it at a stop, also when the caller has left.
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({ sweepId: `sweep-${enabledAccounts()[0].customerId}`, status: 'ok', shadow: false });
    expect(body.accounts).toHaveLength(enabledAccounts().length);
  });

  it('sweeps one named account, even a disabled one, and says when Madison does not watch it', async () => {
    const call = await start();
    const [account] = allAccounts();
    expect((await call('/sweep', { body: { kind: 'hourly', customerId: account.customerId } })).status).toBe(200);
    expect(h.sweep.mock.calls[0][0].accounts).toEqual([account]);
    const unknown = await call('/sweep', { body: { kind: 'hourly', customerId: 'nope' } });
    expect(unknown.status).toBe(400);
    expect((await jsonOf(unknown)).error).toContain('nope');
  });

  it.each([{}, { kind: 'monthly' }, { kind: 'hourly', customerId: '' }, 'not json', '', '[]'])(
    'answers 400 to the body %j',
    async (body) => {
      const call = await start();
      expect((await call('/sweep', { body })).status).toBe(400);
      expect(h.sweep).not.toHaveBeenCalled();
    },
  );

  it('keeps the route up when the answer cannot be made', async () => {
    // BigInt does not go through JSON.stringify: the answer itself throws.
    h.sweep.mockImplementationOnce(async ({ accounts }) =>
      accounts.map((account: never) => outcomeOf(account, { counts: { opened: 1n } })),
    );
    const call = await start();
    expect((await call('/sweep')).status).toBe(500);
    expect(logger.error).toHaveBeenCalledWith('The sweep route failed', { error: 'TypeError' });
    expect((await call('/sweep')).status).toBe(200);
  });

  it('answers 400 to a body that is far too long, without running a sweep', async () => {
    const call = await start();
    expect((await call('/sweep', { body: JSON.stringify({ kind: 'hourly', customerId: 'x'.repeat(4_000_000) }) })).status).toBe(400);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('answers 409 when a sweep of that kind already runs, as the Worker does', async () => {
    h.sweep.mockImplementation(async ({ accounts }) =>
      accounts.map((account: never) => outcomeOf(account, { status: 'skipped', counts: null })),
    );
    const call = await start();
    const response = await call('/sweep', { body: { kind: 'weekly' } });
    expect(response.status).toBe(409);
    expect((await jsonOf(response)).error).toBe('A weekly sweep is already running');
  });

  it('answers 409 to the second request while the first one still runs (one sweep at a time)', async () => {
    // As runSweep does with its database row: the second call finds the first one running.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let running = false;
    h.sweep.mockImplementation(async ({ accounts }) => {
      if (running) return accounts.map((account: never) => outcomeOf(account, { status: 'skipped', counts: null }));
      running = true;
      await gate;
      running = false;
      return accounts.map((account: never) => outcomeOf(account));
    });
    const call = await start();
    const first = call('/sweep');
    await vi.waitFor(() => expect(h.sweep).toHaveBeenCalledTimes(1));
    expect((await call('/sweep')).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });

  it('answers 500 with the error of a failed account, and 500 when the sweep throws', async () => {
    h.sweep.mockImplementationOnce(async ({ accounts }) =>
      accounts.map((account: never, index: number) =>
        outcomeOf(account, index === 0 ? { status: 'failed', counts: null, error: 'Zernio did not answer. (Error ID: ABCD2345)' } : {}),
      ),
    );
    const call = await start();
    const failed = await call('/sweep');
    expect(failed.status).toBe(500);
    expect((await jsonOf(failed)).error).toBe('Zernio did not answer. (Error ID: ABCD2345)');
    h.sweep.mockRejectedValueOnce(new Error('database is gone'));
    const thrown = await call('/sweep');
    expect(thrown.status).toBe(500);
    expect((await jsonOf(thrown)).error).toMatch(
      /^Something went wrong in Madison, so the check did not finish\. .+ \(Error ID: [A-Z0-9]{8}\)$/,
    );
  });

  it('answers 503 with the reason while there is no Zernio key', async () => {
    clientOf = async () => ({ missing: 'No Zernio key yet' });
    const call = await start();
    const response = await call('/sweep');
    expect(response.status).toBe(503);
    expect((await jsonOf(response)).error).toMatch(/^Madison cannot use Zernio now, .+ \(Error ID: [A-Z0-9]{8}\)$/);
    expect(h.sweep).not.toHaveBeenCalled();
  });

  it('answers 500 with the reason, and goes on, when the Zernio client cannot be made', async () => {
    clientOf = async () => {
      throw new Error('no database for the key');
    };
    const call = await start();
    const failed = await call('/sweep');
    expect(failed.status).toBe(500);
    expect((await jsonOf(failed)).error).toMatch(/^Something went wrong in Madison, .+ \(Error ID: [A-Z0-9]{8}\)$/);
    clientOf = async () => ({ client: client as never });
    expect((await call('/sweep')).status).toBe(200);
  });
});

describe('parsePort', () => {
  it('has a default, takes a port, and refuses what is not one by name', () => {
    expect(parsePort(undefined, 8788)).toBe(8788);
    expect(parsePort(' ', 8788)).toBe(8788);
    expect(parsePort('9000', 8788)).toBe(9000);
    for (const bad of ['abc', '-1', '70000', '80.5']) expect(() => parsePort(bad, 8788)).toThrow(/MADISON_SCHEDULER_PORT/);
  });
});
