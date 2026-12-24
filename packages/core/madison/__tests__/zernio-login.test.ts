import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A transaction of the fake database: what it wrote shows to others only after its commit. */
type Tx = { wrote: Map<string, { sealed: string; last4: string } | null> };
// The committed rows by workspace and name, as madison_secrets keys them.
const h = vi.hoisted(() => ({ rows: new Map<string, { sealed: string; last4: string }>() }));
vi.mock('../repositories/secrets.repository', () => {
  const keyOf = ({ workspaceId, name }: { workspaceId: string; name: string }) => `${workspaceId}|${name}`;
  return {
    findSecret: async ({ wrote }: Tx, row: { workspaceId: string; name: string }) =>
      wrote.has(keyOf(row)) ? wrote.get(keyOf(row)) : (h.rows.get(keyOf(row)) ?? null),
    putSecret: async ({ wrote }: Tx, row: { workspaceId: string; name: string; sealed: string; last4: string }) =>
      void wrote.set(keyOf(row), { sealed: row.sealed, last4: row.last4 }),
    deleteSecret: async ({ wrote }: Tx, row: { workspaceId: string; name: string }) => void wrote.set(keyOf(row), null),
  };
});
// The choice of "Read only", which has a row of its own: with the rows above, so a commit that is lost loses both.
vi.mock('../repositories/read-only-choice.repository', () => {
  const keyOf = (workspaceId: string) => `${workspaceId}|read-only-choice`;
  return {
    readReadOnlyChoice: async ({ wrote }: Tx, workspaceId: string, of: string | null) => {
      const key = keyOf(workspaceId);
      const row = wrote.has(key) ? wrote.get(key) : h.rows.get(key);
      const choice = row && (JSON.parse(row.sealed) as { since: string; zernioWorkspaceId: string | null });
      return choice && choice.zernioWorkspaceId === of ? choice.since : null;
    },
    saveReadOnlyChoice: async ({ wrote }: Tx, workspaceId: string, choice: object) =>
      void wrote.set(keyOf(workspaceId), { sealed: JSON.stringify(choice), last4: '' }),
    removeReadOnlyChoice: async ({ wrote }: Tx, workspaceId: string) => void wrote.set(keyOf(workspaceId), null),
  };
});

const audited = vi.hoisted(() => [] as unknown[]);
vi.mock('../audit-log', () => ({ recordAudit: async (_db: unknown, entry: unknown) => void audited.push(entry) }));

import { WorkspaceDeletedError } from '../../db/workspace-deleted';
import { readReadOnlyChoice, saveReadOnlyChoice } from '../repositories/read-only-choice.repository';
import {
  exchangeZernioCode,
  refreshZernioTokens,
  revokeZernioToken,
  ZERNIO_IDENTITY_SCOPES,
  ZERNIO_LOGIN_SCOPES,
  ZERNIO_READ_SCOPES,
  type ZernioOAuthClient,
} from '../zernio-login/client';
import { type ConnectIntent, connectZernioLogin, disconnectZernioLogin, newZernioLogin } from '../zernio-login/connect';
import { freshZernioToken } from '../zernio-login/fresh-token';
import { readZernioIdentity } from '../zernio-login/identity';
import { type LockingDb, takeLoginLock } from '../zernio-login/lock';
import {
  mayRead,
  mayWrite,
  readZernioLogin,
  readZernioLoginStatus,
  removeZernioLogin,
  storeZernioLogin,
  type ZernioLogin,
} from '../zernio-login/login';

const WS = 'ws-a';
const settings = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
const NOW = new Date('2026-12-21T12:00:00.000Z');
const inMinutes = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const client: ZernioOAuthClient = { zernioUrl: 'https://zernio.test', clientId: 'madison', clientSecret: 'a secret' };
const login = (overrides: Partial<ZernioLogin> = {}): ZernioLogin => ({
  consent: 'consent-1',
  clientId: 'madison',
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  accessExpiresAt: inMinutes(60),
  refreshedAt: inMinutes(0),
  scope: 'accounts:read ads:read email',
  zernioUserId: 'a'.repeat(24),
  zernioWorkspaceId: 'zw-1',
  zernioWorkspaceName: 'Acme',
  connectedBy: 'user-1',
  connectedAt: inMinutes(-600),
  reconnectSince: null,
  failure: null,
  renewingUntil: null,
  ...overrides,
});

beforeEach(() => {
  h.rows.clear();
  audited.length = 0;
});

/** The database of several processes: a lock per workspace that a transaction holds to its end, and commits that can go wrong. */
function processes() {
  const holders = new Map<string, symbol>();
  const waiting: Array<() => void> = [];
  const state = {
    opened: 0,
    open: 0,
    locks: [] as string[],
    /** `lost`: nothing is written. `answer`: it is written, and the process does not hear it. `late`: the same, and it is written only after that. */
    commit: 'good' as 'good' | 'lost' | 'answer' | 'late',
  };
  /** The audit log of this test is empty for a query: `audited` has what is written. */
  const noRows = () => {
    const query: object = Object.assign(Promise.resolve([]), {
      from: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
    });
    return query;
  };
  const transaction = async <T>(run: (tx: LockingDb) => Promise<T>): Promise<T> => {
    const me = Symbol('transaction');
    state.opened++;
    state.open++;
    const wrote: Tx['wrote'] = new Map();
    const settingsOf = new Map<string, string>();
    const execute = async (query: { queryChunks: unknown[] }) => {
      const text = query.queryChunks.map((chunk) => (chunk as { value?: string[] }).value?.join('') ?? '?').join('');
      const params = query.queryChunks.filter((chunk) => typeof chunk === 'string') as string[];
      if (text.includes('set_config')) {
        expect(params[0]).toBe('5s');
        settingsOf.set(params[1]!, params[2]!);
        return { rows: [] };
      }
      const lock = `${params[1]}|${params[2]}`;
      while (holders.has(lock) && holders.get(lock) !== me) await new Promise<void>((resolve) => waiting.push(resolve));
      holders.set(lock, me);
      state.locks.push(lock);
      return { rows: [{ held: settingsOf.get(params[0]!) ?? null }] };
    };
    const write = () => {
      for (const [key, row] of wrote)
        if (row) h.rows.set(key, row);
        else h.rows.delete(key);
    };
    const end = () => {
      state.open--;
      for (const [lock, holder] of holders) if (holder === me) holders.delete(lock);
      for (const go of waiting.splice(0)) go();
    };
    let late = false;
    try {
      const result = await run({ execute, wrote, select: noRows } as unknown as LockingDb);
      if (wrote.size > 0 && state.commit === 'lost') throw new Error('the commit failed');
      if (wrote.size > 0 && state.commit === 'late') {
        late = true;
        setTimeout(() => (write(), end()), 5);
        throw new Error('the answer of the commit was lost');
      }
      write();
      if (wrote.size > 0 && state.commit === 'answer') throw new Error('the answer of the commit was lost');
      return result;
    } finally {
      if (!late) end();
    }
  };
  return { state, transaction };
}
const { transaction } = processes();
const put = (row: ZernioLogin, workspaceId = WS, keys: Record<string, string> = settings) =>
  transaction((tx) => storeZernioLogin(tx, workspaceId, row, keys));
const readRow = (workspaceId = WS, keys: Record<string, string> = settings) => transaction((tx) => readZernioLogin(tx, workspaceId, keys));
const readStatus = () => transaction((tx) => readZernioLoginStatus(tx, WS, settings));

/** A fake Zernio that answers in order, and keeps what it was asked. */
function zernio(...answers: Array<[status: number, body: unknown] | Error>) {
  const asked: Array<{ url: string; headers: Record<string, string>; form: Record<string, string>; redirect: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const form = Object.fromEntries(new URLSearchParams(String(init.body)));
    asked.push({ url, headers: init.headers as Record<string, string>, form, redirect: init.redirect });
    const answer = answers[asked.length - 1];
    if (!answer) throw new Error('not expected');
    if (answer instanceof Error) throw answer;
    return typeof answer[1] === 'string' ? new Response(answer[1], { status: answer[0] }) : Response.json(answer[1], { status: answer[0] });
  }) as unknown as typeof fetch;
  return { asked, fetch: fetchImpl };
}
const pair = (n: number) => ({
  access_token: `access-${n}`,
  refresh_token: `refresh-${n}`,
  expires_in: 3600,
  scope: 'accounts:read ads:read email',
});

describe("Zernio's token endpoint", () => {
  it('swaps a code with the verifier, and names the client by Basic when it has a secret', async () => {
    const { asked, fetch } = zernio([200, pair(1)]);
    const answer = await exchangeZernioCode(
      client,
      { code: 'c1', redirectUri: 'https://app.test/back', codeVerifier: 'v1' },
      { fetch, now: () => NOW },
    );
    expect(answer).toEqual({
      ok: true,
      tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', accessExpiresAt: new Date(inMinutes(60)), scope: pair(1).scope },
    });
    expect(asked[0]).toMatchObject({
      url: 'https://zernio.test/api/oauth/token',
      redirect: 'manual',
      form: { grant_type: 'authorization_code', code: 'c1', redirect_uri: 'https://app.test/back', code_verifier: 'v1' },
    });
    expect(asked[0]!.headers.Authorization).toBe(`Basic ${btoa('madison:a%20secret')}`);
    expect(asked[0]!.form).not.toHaveProperty('client_id');
    // One token opens the API and the MCP server only when it is bound to neither.
    expect(asked[0]!.form).not.toHaveProperty('resource');
  });

  it('names a client without a secret in the form', async () => {
    const { asked, fetch } = zernio([200, pair(2)], [200, null]);
    const own = { ...client, clientSecret: null };
    await refreshZernioTokens(own, 'refresh-1', { fetch });
    await revokeZernioToken(own, 'refresh-2', { fetch });
    expect(asked[0]!.form).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'madison' });
    expect(asked[1]).toMatchObject({ url: 'https://zernio.test/api/oauth/revoke', form: { token: 'refresh-2', client_id: 'madison' } });
    for (const { headers } of asked) expect(headers).not.toHaveProperty('Authorization');
  });

  it.each([
    ['a client that Zernio does not know', [401, { error: 'invalid_client' }], 'client'],
    ['another no', [400, { error: 'invalid_request' }], 'unavailable'],
    ['a rate limit, whatever it says', [429, { error: 'invalid_grant' }], 'unavailable'],
    ['an error of Zernio, whatever it says', [503, { error: 'invalid_grant' }], 'unavailable'],
    ['a page in place of JSON', [200, '<html>'], 'unavailable'],
    ['tokens without a refresh token', [200, { ...pair(1), refresh_token: undefined }], 'unavailable'],
    ['a redirect', [302, null], 'unavailable'],
    ['no answer', new Error('ECONNRESET'), 'unavailable'],
  ] as Array<[string, [number, unknown] | Error, string]>)('%s is told apart', async (_name, answer, why) => {
    expect(await refreshZernioTokens(client, 'refresh-1', { fetch: zernio(answer).fetch })).toEqual({ ok: false, why });
  });

  it.each([
    ['Refresh token expired. Start a new authorization.', 'expired'],
    ['Refresh token reused. Use your newest refresh token, or start a new authorization.', 'reused'],
    ['Refresh token is no longer valid', 'no longer valid'],
    ['client_id mismatch. Send the client_id this refresh token was issued to.', 'other client'],
    ['Refresh token expired for mia@example.com', 'other'],
    ['Unknown token refresh-1', 'other'],
    [undefined, 'other'],
    [{ text: 'Refresh token expired' }, 'other'],
  ])('a login that is over, with "%s", is of the kind "%s"', async (error_description, kind) => {
    const { fetch } = zernio([400, { error: 'invalid_grant', error_description }]);
    expect(await refreshZernioTokens(client, 'refresh-1', { fetch })).toEqual({ ok: false, why: 'refused', kind });
  });

  it('gives up after its time limit', async () => {
    const never = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
      )) as unknown as typeof fetch;
    expect(await refreshZernioTokens(client, 'refresh-1', { fetch: never, timeoutMs: 20 })).toEqual({ ok: false, why: 'unavailable' });
  });

  it('says whether a revoke was confirmed', async () => {
    expect(await revokeZernioToken(client, 't', { fetch: zernio([200, null]).fetch })).toBe(true);
    expect(await revokeZernioToken(client, 't', { fetch: zernio([500, null]).fetch })).toBe(false);
  });
});

describe('the stored login', () => {
  it('may read and write with all that a connect asks for, and nothing with what a login asks for', () => {
    expect([mayRead({ scope: ZERNIO_LOGIN_SCOPES }), mayWrite({ scope: ZERNIO_LOGIN_SCOPES })]).toEqual([true, true]);
    expect([mayRead({ scope: ZERNIO_IDENTITY_SCOPES }), mayWrite({ scope: ZERNIO_IDENTITY_SCOPES })]).toEqual([false, false]);
  });

  it('is sealed, and a page gets no token of it', async () => {
    await put(login());
    const row = h.rows.get(`${WS}|zernio-login`)!;
    expect(row.last4).toBe('');
    expect(row.sealed).not.toMatch(/access-1|refresh-1|Acme/);
    const status = await readStatus();
    expect(status).toMatchObject({ state: 'connected', zernioWorkspaceId: 'zw-1', zernioWorkspaceName: 'Acme', connectedBy: 'user-1' });
    expect(JSON.stringify(status)).not.toMatch(/access-1|refresh-1/);
    await transaction((tx) => removeZernioLogin(tx, WS));
    expect((await readStatus()).state).toBe('none');
  });

  it('does not open in another workspace, nor with another key', async () => {
    await put(login());
    h.rows.set('ws-b|zernio-login', h.rows.get(`${WS}|zernio-login`)!);
    expect(await readRow('ws-b')).toEqual({ state: 'unreadable' });
    expect(await readRow(WS, { MADISON_SECRET_KEY: 'cd'.repeat(32) })).toEqual({ state: 'unreadable' });
    expect(await readRow(WS, {})).toEqual({ state: 'unreadable' });
  });
});

describe('freshZernioToken', () => {
  const ask = (world: ReturnType<typeof processes>, fetchImpl: typeof fetch, overrides = {}) =>
    freshZernioToken({
      workspaceId: WS,
      transaction: world.transaction,
      clientOf: () => client,
      settings,
      now: () => NOW,
      fetch: fetchImpl,
      ...overrides,
    });
  const stored = async () => {
    const read = await readRow();
    if (!('login' in read)) throw new Error(read.state);
    return read.login;
  };

  it('gives the stored token while it has more than 20 minutes, with no lock and no call', async () => {
    await put(login({ accessExpiresAt: inMinutes(21) }));
    const world = processes();
    expect(await ask(world, zernio().fetch)).toEqual({ kind: 'token', token: 'access-1' });
    expect(world.state).toMatchObject({ opened: 1, locks: [] });
  });

  it('renews an older one, and stores the new pair before it gives the token', async () => {
    await put(login({ accessExpiresAt: inMinutes(19) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    expect(await ask(processes(), fetch)).toEqual({ kind: 'token', token: 'access-2' });
    expect(asked[0]!.form.refresh_token).toBe('refresh-1');
    expect(await stored()).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      accessExpiresAt: inMinutes(60),
      connectedBy: 'user-1',
    });
  });

  it('renews once when many ask at the same time: the others go on with the present token', async () => {
    await put(login({ accessExpiresAt: inMinutes(5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const world = processes();
    // Zernio answers only when the others have their token: they do not wait for it, and nobody holds a connection meanwhile.
    let answerNow = () => {};
    const held = new Promise<void>((resolve) => (answerNow = resolve));
    const slow = (async (...args: Parameters<typeof globalThis.fetch>) => {
      await held;
      return fetch(...args);
    }) as typeof globalThis.fetch;
    const first = ask(world, slow);
    await vi.waitFor(async () => expect((await stored()).renewingUntil).not.toBeNull());
    const others = await Promise.all(Array.from({ length: 7 }, () => ask(world, slow)));
    expect(others).toEqual(Array.from({ length: 7 }, () => ({ kind: 'token', token: 'access-1' })));
    expect(world.state.open).toBe(0);
    answerNow();
    expect(await first).toEqual({ kind: 'token', token: 'access-2' });
    expect(asked).toHaveLength(1);
  });

  it('with an ended token the others wait for the one that renews, and all get the new token', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const world = processes();
    const got = await Promise.all(Array.from({ length: 8 }, () => ask(world, fetch)));
    expect(asked).toHaveLength(1);
    expect(got).toEqual(Array.from({ length: 8 }, () => ({ kind: 'token', token: 'access-2' })));
    expect(new Set(world.state.locks)).toEqual(new Set([`madison_zernio_login|${WS}`]));
  });

  it('a wait for a process that died has an end, holds no connection, and its lease goes to the next one', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5), renewingUntil: new Date(NOW.getTime() + 20_000).toISOString() }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const world = processes();
    let waited = 0;
    const pause = async (ms: number) => {
      expect(world.state.open).toBe(0);
      waited += ms;
    };
    expect(await ask(world, fetch, { pause })).toEqual({ kind: 'unavailable' });
    expect(waited).toBe(15_000);
    expect(asked).toEqual([]);
    expect(await ask(world, fetch, { now: () => new Date(NOW.getTime() + 21_000) })).toEqual({ kind: 'token', token: 'access-2' });
    expect((await stored()).renewingUntil).toBeNull();
  });

  it('gives nobody a token whose commit failed, and the next try sends the stored refresh token again', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)], [200, pair(2)]);
    const world = processes();
    const answers = (async (...args: Parameters<typeof globalThis.fetch>) => {
      const answer = await fetch(...args);
      // The lease is written by now; the commit of the new pair is the one that fails.
      if (asked.length === 1) world.state.commit = 'lost';
      return answer;
    }) as typeof globalThis.fetch;
    await expect(ask(world, answers)).rejects.toThrow('the commit failed');
    world.state.commit = 'good';
    // Nobody asks again before the lease of the failed one ends.
    const later = { now: () => new Date(NOW.getTime() + 21_000) };
    expect(await ask(world, answers, later)).toEqual({ kind: 'token', token: 'access-2' });
    expect(asked.map(({ form }) => form.refresh_token)).toEqual(['refresh-1', 'refresh-1']);
  });

  it('writes one line with the kind of a clear no, and nothing of its text, the token or the workspace', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const refused = async (error_description: string) => {
        await put(login({ accessExpiresAt: inMinutes(10) }));
        const { fetch } = zernio([400, { error: 'invalid_grant', error_description }]);
        // The second look asks Zernio nothing, and writes nothing.
        for (const _look of [1, 2]) expect(await ask(processes(), fetch)).toEqual({ kind: 'reconnect' });
      };
      await refused('Refresh token revoked. Start a new authorization.');
      await refused('No login of mia@example.com for refresh-1 in ws-a');
      expect(warn.mock.calls).toEqual([
        ['[zernio-login] Zernio refused to renew a login: revoked'],
        ['[zernio-login] Zernio refused to renew a login: other'],
      ]);
      warn.mockClear();
      await put(login({ accessExpiresAt: inMinutes(10) }));
      await ask(processes(), zernio([503, {}]).fetch);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('asks a person to connect again only after a clear no, and then does not ask Zernio any more', async () => {
    await put(login({ accessExpiresAt: inMinutes(10) }));
    const { asked, fetch } = zernio([400, { error: 'invalid_grant' }]);
    expect(await ask(processes(), fetch)).toEqual({ kind: 'reconnect' });
    expect((await stored()).reconnectSince).toBe(inMinutes(0));
    expect(await ask(processes(), fetch)).toEqual({ kind: 'reconnect' });
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['Zernio does not answer', [503, {}], {}, 'unavailable'],
    ['Zernio does not know this Madison', [401, { error: 'invalid_client' }], {}, 'client'],
    ['this install has not the client of the login', [200, pair(2)], { clientOf: () => null }, 'client'],
  ] as Array<[string, [number, unknown], object, string]>)(
    '%s: the login stays, and its token is used while it lives',
    async (_name, answer, overrides, kind) => {
      await put(login({ accessExpiresAt: inMinutes(10) }));
      expect(await ask(processes(), zernio(answer).fetch, overrides)).toEqual({ kind: 'token', token: 'access-1' });
      await put(login({ accessExpiresAt: inMinutes(0.5) }));
      expect(await ask(processes(), zernio(answer).fetch, overrides)).toEqual({ kind });
      expect(await stored()).toMatchObject({ refreshToken: 'refresh-1', reconnectSince: null });
    },
  );

  it('asks Zernio once for many requests while Zernio is down, and again after 30 seconds', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([503, {}], [200, pair(2)]);
    const world = processes();
    const got = await Promise.all(Array.from({ length: 6 }, () => ask(world, fetch)));
    expect(got).toEqual(Array.from({ length: 6 }, () => ({ kind: 'unavailable' })));
    // One that comes after takes no lock.
    const locks = world.state.locks.length;
    expect(await ask(world, fetch)).toEqual({ kind: 'unavailable' });
    expect(world.state.locks).toHaveLength(locks);
    expect(asked).toHaveLength(1);
    expect(await ask(world, fetch, { now: () => new Date(NOW.getTime() + 31_000) })).toEqual({ kind: 'token', token: 'access-2' });
    expect((await stored()).failure).toBeNull();
  });

  it('tells each caller, not only the first, that Zernio does not know this Madison', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { fetch } = zernio([401, { error: 'invalid_client' }]);
    const world = processes();
    expect(await ask(world, fetch)).toEqual({ kind: 'client' });
    expect(await ask(world, fetch)).toEqual({ kind: 'client' });
  });

  it('keeps the scopes that Zernio gives with the new pair, also when they are fewer', async () => {
    await put(login({ accessExpiresAt: inMinutes(5), scope: 'accounts:read accounts:write ads:read ads:write email' }));
    await ask(processes(), zernio([200, pair(2)]).fetch);
    expect((await stored()).scope).toBe(pair(2).scope);
    expect(mayWrite(await stored())).toBe(false);
  });

  it.each([
    ['removed', () => transaction((tx) => removeZernioLogin(tx, WS)), { kind: 'none' }, null],
    [
      'replaced by a person',
      () => put(login({ consent: 'consent-own', accessToken: 'access-own', refreshToken: 'refresh-own' })),
      { kind: 'token', token: 'access-own' },
      'refresh-own',
    ],
  ] as Array<[string, () => Promise<void>, object, string | null]>)(
    'a login that is %s while Zernio answers stays so, and the new pair ends',
    async (_name, meanwhile, result, left) => {
      await put(login({ accessExpiresAt: inMinutes(-5) }));
      const { asked, fetch } = zernio([200, pair(2)], [200, null]);
      const during = (async (...args: Parameters<typeof globalThis.fetch>) => {
        const answer = await fetch(...args);
        if (asked.length === 1) await meanwhile();
        return answer;
      }) as typeof globalThis.fetch;
      expect(await ask(processes(), during)).toEqual(result);
      const row = await readRow();
      expect('login' in row ? row.login.refreshToken : null).toBe(left);
      expect(asked[1]).toMatchObject({ url: 'https://zernio.test/api/oauth/revoke', form: { token: 'refresh-2' } });
    },
  );

  it('a workspace that is deleted while Zernio answers keeps no pair: the new one ends', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)], [200, null]);
    const world = processes();
    const transaction = (async (run: never) => {
      if (asked.length > 0) throw new WorkspaceDeletedError();
      return world.transaction(run);
    }) as typeof world.transaction;
    await expect(ask({ ...world, transaction }, fetch)).rejects.toThrow('This workspace is being deleted.');
    expect(asked[1]).toMatchObject({ url: 'https://zernio.test/api/oauth/revoke', form: { token: 'refresh-2' } });
  });

  it('a workspace that refuses to open because it is deleted asks Zernio for no new pair', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const transaction = async () => Promise.reject(new WorkspaceDeletedError());
    await expect(ask({ ...processes(), transaction }, fetch)).rejects.toThrow('This workspace is being deleted.');
    expect(asked).toEqual([]);
  });

  it('an answer that comes after the lease leaves the pair of the process that renewed meanwhile alone', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const late = (async (...args: Parameters<typeof globalThis.fetch>) => {
      const answer = await fetch(...args);
      // The lease ended, and another process sent the same refresh token: Zernio gave it the next pair of the same grant.
      await ask(processes(), zernio([200, pair(3)]).fetch, { now: () => new Date(NOW.getTime() + 21_000) });
      return answer;
    }) as typeof globalThis.fetch;
    expect(await ask(processes(), late)).toEqual({ kind: 'token', token: 'access-3' });
    expect(await stored()).toMatchObject({ refreshToken: 'refresh-3', renewingUntil: null });
    // No revoke: it would end the pair that is in use.
    expect(asked.map(({ url }) => url)).toEqual(['https://zernio.test/api/oauth/token']);
  });

  it.each([
    ['good', [200, pair(2)]],
    ['no', [400, { error: 'invalid_grant' }]],
    ['missing', [503, null]],
  ] as Array<[string, [number, unknown]]>)(
    'a %s answer that comes while another process has the lease changes nothing',
    async (_name, answer) => {
      await put(login({ accessExpiresAt: inMinutes(-5) }));
      const { asked, fetch } = zernio(answer);
      const theirs = login({ accessExpiresAt: inMinutes(-5), renewingUntil: inMinutes(1) });
      const late = (async (...args: Parameters<typeof globalThis.fetch>) => {
        const given = await fetch(...args);
        await put(theirs);
        return given;
      }) as typeof globalThis.fetch;
      expect(await ask(processes(), late)).toEqual({ kind: 'unavailable' });
      expect(await stored()).toEqual(theirs);
      expect(asked).toHaveLength(1);
    },
  );

  it('a good answer does not undo that another process found the login over', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const late = (async (...args: Parameters<typeof globalThis.fetch>) => {
      const given = await fetch(...args);
      const { renewingUntil } = await stored();
      await put(login({ accessExpiresAt: inMinutes(-5), renewingUntil, reconnectSince: inMinutes(0) }));
      return given;
    }) as typeof globalThis.fetch;
    expect(await ask(processes(), late)).toEqual({ kind: 'reconnect' });
    expect((await readRow()).state).toBe('reconnect');
    expect(asked).toHaveLength(1);
  });

  it('a row that this process cannot open after the call ends nothing at Zernio', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio([200, pair(2)]);
    const during = (async (...args: Parameters<typeof globalThis.fetch>) => {
      const answer = await fetch(...args);
      await put(login(), WS, { MADISON_SECRET_KEY: 'cd'.repeat(32) });
      return answer;
    }) as typeof globalThis.fetch;
    expect(await ask(processes(), during)).toEqual({ kind: 'unavailable' });
    expect(asked).toHaveLength(1);
  });

  it('a process that was stopped after it took the lease does not send the refresh token any more', async () => {
    await put(login({ accessExpiresAt: inMinutes(-5) }));
    const { asked, fetch } = zernio();
    let reads = 0;
    // The two looks at the clock of the first transaction, then a long stop.
    const now = () => new Date(NOW.getTime() + (++reads > 2 ? 12_000 : 0));
    expect(await ask(processes(), fetch, { now, pause: async () => {} })).toEqual({ kind: 'unavailable' });
    expect(asked).toEqual([]);
  });

  it('refuses a caller that gives no transaction: a lock would guard nothing', async () => {
    const plain = { execute: async () => ({ rows: [{ held: '' }] }) } as unknown as LockingDb;
    await expect(takeLoginLock(plain, WS)).rejects.toThrow('takeLoginLock needs a transaction');
  });

  it('says none without a login, and unavailable for one that does not open', async () => {
    expect(await ask(processes(), zernio().fetch)).toEqual({ kind: 'none' });
    await put(login());
    expect(await ask(processes(), zernio().fetch, { settings: { MADISON_SECRET_KEY: 'cd'.repeat(32) } })).toEqual({ kind: 'unavailable' });
  });
});

describe('whose token it is', () => {
  const USERINFO = { sub: 'u-1', email: ' Ana@Example.org ', email_verified: true, name: 'Ana', picture: null };
  const VERIFY = { user: { id: 'u-1' }, workspace: { id: 'zw-1', name: 'Acme' }, access: {} };
  const answers = (userinfo: [number, unknown], verify: [number, unknown]) =>
    (async (url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
      const answer = { 'https://zernio.test/api/oauth/userinfo': userinfo, 'https://zernio.test/v2/auth/verify': verify }[url];
      return Response.json(answer![1], { status: answer![0] });
    }) as unknown as typeof fetch;
  const read = (userinfo: [number, unknown], verify: [number, unknown]) =>
    readZernioIdentity('https://zernio.test', 'access-1', { fetch: answers(userinfo, verify) });

  it('is the person of both answers, with the verified email and the workspace', async () => {
    expect(await read([200, USERINFO], [200, VERIFY])).toEqual({
      userId: 'u-1',
      email: 'ana@example.org',
      emailVerified: true,
      name: 'Ana',
      picture: null,
      workspace: { id: 'zw-1', name: 'Acme' },
    });
    // Not verified unless Zernio says so.
    expect(await read([200, { sub: 'u-1', email: 'a@example.org' }], [200, { ...VERIFY, workspace: null }])).toMatchObject({
      emailVerified: false,
      workspace: null,
    });
  });

  it('is nobody when one answer is missing, or the two name different people', async () => {
    expect(await read([401, {}], [200, VERIFY])).toBeNull();
    expect(await read([200, USERINFO], [503, {}])).toBeNull();
    expect(await read([200, USERINFO], [200, { ...VERIFY, user: { id: 'u-2' } }])).toBeNull();
  });
});

describe('connectZernioLogin', () => {
  const WRITES = 'accounts:read accounts:write ads:read ads:write email';
  const READS = 'accounts:read ads:read email';
  let consents = 10;
  /** A new login: each one is a consent of its own. */
  const next = (overrides: Partial<ZernioLogin> = {}) =>
    login({ consent: `consent-${++consents}`, accessToken: 'access-new', refreshToken: 'refresh-new', ...overrides });
  /** Zernio says that the present token is good (`/auth/verify`), which a connect asks first of a login that works. */
  const GOOD: [number, unknown] = [200, {}];
  const other = { zernioWorkspaceId: 'zw-2' };
  const ended = { reconnectSince: inMinutes(-5) };

  it.each([
    ['nothing stored', null, next(), 'sign-in', 'stored', null],
    ['a person logs in while the stored login works', login({ scope: WRITES }), next({ scope: WRITES }), 'sign-in', 'kept', 'refresh-new'],
    ['a login that adds the right to write', login({ scope: READS }), next({ scope: WRITES }), 'sign-in', 'stored', 'refresh-1'],
    [
      'a person logs in after the stored login ended',
      login({ scope: WRITES, ...ended }),
      next({ scope: READS }),
      'sign-in',
      'stored',
      'refresh-1',
    ],
    ['a login with another Zernio workspace', login({ scope: READS }), next({ scope: WRITES, ...other }), 'sign-in', 'kept', 'refresh-new'],
    ['the same after the stored login ended', login(ended), next({ scope: WRITES, ...other }), 'sign-in', 'kept', 'refresh-new'],
    [
      'a login while neither names a workspace',
      login({ ...ended, zernioWorkspaceId: null }),
      next({ zernioWorkspaceId: null }),
      'sign-in',
      'kept',
      'refresh-new',
    ],
    ['a person who picks another workspace', login({ scope: WRITES }), next({ scope: WRITES, ...other }), 'connect', 'stored', 'refresh-1'],
    [
      'a read-only login of another workspace that Madison may take',
      login({ scope: WRITES }),
      next({ scope: READS, ...other }),
      'connect',
      'stored',
      'refresh-1',
    ],
    [
      'a read-only answer with no workspace over one that may write',
      login({ scope: WRITES }),
      next({ scope: READS, zernioWorkspaceId: null }),
      'connect',
      'kept-may-write',
      'refresh-new',
    ],
    [
      'a read-only answer over one that may write',
      login({ scope: WRITES }),
      next({ scope: READS }),
      'connect',
      'kept-may-write',
      'refresh-new',
    ],
    [
      'a read-only answer after the login ended',
      login({ scope: WRITES, ...ended }),
      next({ scope: READS }),
      'connect',
      'stored',
      'refresh-1',
    ],
    ['"Allow changes" that brings the right', login({ scope: READS }), next({ scope: WRITES }), 'allow', 'stored', 'refresh-1'],
    [
      '"Allow changes" with a read-only answer never takes the right away',
      login({ scope: WRITES }),
      next({ scope: READS }),
      'allow',
      'kept-may-write',
      'refresh-new',
    ],
  ] as Array<[string, ZernioLogin | null, ZernioLogin, ConnectIntent, string, string | null]>)(
    '%s',
    async (_name, before, given, intent, outcome, revoked) => {
      if (before) await put(before);
      const { asked, fetch } = before && !before.reconnectSince ? zernio(GOOD, [200, null]) : zernio([200, null]);
      const world = processes();
      expect(
        await connectZernioLogin({
          workspaceId: WS,
          transaction: world.transaction,
          login: given,
          intent,
          clientOf: () => client,
          settings,
          fetch,
          now: () => NOW,
          mayTake: async () => true,
        }),
      ).toBe(outcome);
      const read = await readRow();
      expect('login' in read && read.login).toEqual(outcome === 'stored' ? given : before);
      expect(asked.filter(({ url }) => url.endsWith('/revoke')).map(({ form }) => form.token)).toEqual(revoked ? [revoked] : []);
      expect(audited).toHaveLength(outcome === 'stored' ? 1 : 0);
      expect(JSON.stringify(audited)).not.toMatch(/access-|refresh-/);
      // Always under the lock of the refresh.
      expect(world.state.locks[0]).toBe(`madison_zernio_login|${WS}`);
    },
  );

  const connect = (given: ZernioLogin, options: Partial<Parameters<typeof connectZernioLogin>[0]> = {}) =>
    connectZernioLogin({
      workspaceId: WS,
      transaction,
      login: given,
      intent: 'sign-in',
      clientOf: () => client,
      settings,
      now: () => NOW,
      mayTake: async () => true,
      ...options,
    });
  const revoked = (asked: ReturnType<typeof zernio>['asked']) =>
    asked.filter(({ url }) => url.endsWith('/revoke')).map(({ form }) => form.token);

  describe('"Read only", which an owner chose in Settings', () => {
    const CHOSEN = inMinutes(-60);
    /** A login that only reads, and the choice beside it. */
    const putChosen = async (over: Partial<ZernioLogin> = {}) => {
      const before = login({ scope: READS, ...over });
      await put(before);
      await transaction((tx) => saveReadOnlyChoice(tx, WS, { since: CHOSEN, zernioWorkspaceId: before.zernioWorkspaceId }));
      return before;
    };
    const stored = async () => {
      const read = await readRow();
      return 'login' in read ? read.login : null;
    };
    /** The row itself, also where it does not count. */
    const choiceRow = (of: string | null = 'zw-1') => transaction((tx) => readReadOnlyChoice(tx, WS, of));

    it('goes down only with its own button: the login of before ends, and the choice has the time of the login', async () => {
      await put(login({ scope: WRITES }));
      const { asked, fetch } = zernio(GOOD, [200, null]);
      const given = next({ scope: READS });
      expect(await connect(given, { intent: 'read-only', fetch })).toBe('stored');
      expect(revoked(asked)).toEqual(['refresh-1']);
      expect(await stored()).toEqual(given);
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: given.connectedAt });
    });

    it.each([
      ['sign-in', false],
      ['connect', false],
      ['sign-in', true],
      ['connect', true],
    ] as const)('stays through a login of another owner that may write: %s, ended: %s', async (intent, isEnded) => {
      const before = await putChosen(isEnded ? ended : {});
      const { asked, fetch } = isEnded ? zernio([200, null]) : zernio(GOOD, [200, null]);
      expect(await connect(next({ scope: WRITES, connectedBy: 'user-2' }), { intent, fetch })).toBe('kept-read-only');
      expect(await stored()).toEqual(before);
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
      expect(revoked(asked)).toEqual(['refresh-new']);
    });

    it('stays the same choice through each later login that only reads, of any owner', async () => {
      await putChosen(ended);
      const first = next({ scope: READS, connectedBy: 'user-2', connectedAt: inMinutes(-5) });
      expect(await connect(first, { fetch: zernio([200, null]).fetch })).toBe('stored');
      expect(await stored()).toEqual(first);
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
      const second = next({ scope: READS, connectedAt: inMinutes(-1) });
      expect(await connect(second, { intent: 'connect', fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
      expect(await stored()).toEqual(second);
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
    });

    it('stays through a renewal of the tokens', async () => {
      await putChosen({ accessExpiresAt: inMinutes(0) });
      const { fetch } = zernio([200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, scope: READS }]);
      await freshZernioToken({ workspaceId: WS, transaction, clientOf: () => client, settings, now: () => NOW, fetch });
      expect(await stored()).toMatchObject({ accessToken: 'access-2' });
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
    });

    it('stays, with its first time, when "Allow changes" brings no right', async () => {
      await putChosen();
      const given = next({ scope: READS });
      expect(await connect(given, { intent: 'allow', fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
      expect(await stored()).toEqual(given);
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
      for (const intent of ['sign-in', 'connect'] as const)
        expect(await connect(next({ scope: WRITES }), { intent, fetch: zernio(GOOD, [200, null]).fetch })).toBe('kept-read-only');
    });

    it('is not there beside a login that may write, as an older Madison can store one, and does not come back after it', async () => {
      await putChosen();
      const written = login({ scope: WRITES, consent: 'consent-2', refreshToken: 'refresh-2' });
      await put(written);
      expect(await choiceRow()).toBe(CHOSEN);
      expect(await readStatus()).toMatchObject({ mayWrite: true, readOnlyChosen: false, rightMark: 'consent-2' });
      await put({ ...written, ...ended });
      expect(await connect(next({ scope: READS }), { intent: 'connect', fetch: zernio([200, null]).fetch })).toBe('stored');
      expect(await choiceRow()).toBeNull();
      expect(await readStatus()).toMatchObject({ mayWrite: false, readOnlyChosen: false });
      expect(await connect(next({ scope: WRITES }), { fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
    });

    it('goes with Disconnect, and both stay when the commit fails', async () => {
      const world = processes();
      const install = { workspaceId: WS, transaction: world.transaction, clientOf: () => client, settings, actorUserId: 'user-2' };
      await putChosen();
      world.state.commit = 'lost';
      await expect(disconnectZernioLogin(install)).rejects.toThrow('the commit failed');
      expect(await readStatus()).toMatchObject({ state: 'connected', readOnlyChosen: true });
      world.state.commit = 'good';
      expect(await disconnectZernioLogin({ ...install, fetch: zernio([200, null]).fetch })).toBe('ended');
      expect(await choiceRow()).toBeNull();
      const given = next({ scope: WRITES });
      expect(await connect(given, { intent: 'connect' })).toBe('stored');
      expect(await stored()).toEqual(given);
    });

    it('is of the login of one Zernio workspace, also of one that Zernio did not name', async () => {
      await putChosen();
      await put(login({ scope: READS, zernioWorkspaceId: 'zw-2' }));
      expect(await readStatus()).toMatchObject({ readOnlyChosen: false });
      await putChosen({ zernioWorkspaceId: null });
      expect(await readStatus()).toMatchObject({ readOnlyChosen: true, rightMark: CHOSEN });
      // The next login has the name: the choice goes on with it.
      expect(await connect(next({ scope: READS }), { intent: 'connect', fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
      expect(await readStatus()).toMatchObject({ zernioWorkspaceId: 'zw-1', readOnlyChosen: true, rightMark: CHOSEN });
    });

    it('ends with the right that "Allow changes" brings, whichever owner presses it', async () => {
      await putChosen();
      const given = next({ scope: WRITES, connectedBy: 'user-2' });
      expect(await connect(given, { intent: 'allow', fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
      expect(await stored()).toEqual(given);
      expect(await choiceRow()).toBeNull();
      // And the next login may write again with no question.
      const later = next({ scope: WRITES });
      expect(await connect(later, { intent: 'connect', fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
      expect(await stored()).toEqual(later);
    });

    it('asks Zernio for no right to write', () => {
      expect(ZERNIO_READ_SCOPES.split(' ')).toEqual(ZERNIO_LOGIN_SCOPES.split(' ').filter((scope) => !scope.endsWith(':write')));
    });
  });

  it('ends the new login when it cannot be stored, and keeps the one before', async () => {
    await put(login(ended));
    const { asked, fetch } = zernio([200, null]);
    const world = processes();
    world.state.commit = 'lost';
    await expect(connect(next(), { intent: 'connect', transaction: world.transaction, fetch })).rejects.toThrow('the commit failed');
    expect(revoked(asked)).toEqual(['refresh-new']);
    expect(await readRow()).toMatchObject({ state: 'reconnect', login: { refreshToken: 'refresh-1' } });
  });

  it('ends a login that this Madison may not take, and the one before works on, also when it had ended', async () => {
    for (const before of [login({ scope: WRITES }), login({ scope: WRITES, ...ended })]) {
      await put(before);
      const { asked, fetch } = before.reconnectSince ? zernio([200, null]) : zernio(GOOD, [200, null]);
      const onStored = vi.fn();
      const given = next({ scope: WRITES, ...other });
      expect(await connect(given, { intent: 'connect', fetch, onStored, mayTake: async () => false })).toBe('other-workspace');
      expect(revoked(asked)).toEqual(['refresh-new']);
      expect(await readRow()).toMatchObject({ login: before });
      expect(onStored).not.toHaveBeenCalled();
    }
    expect(audited).toEqual([]);
  });

  it('ends the new login when the workspace was deleted meanwhile', async () => {
    const { asked, fetch } = zernio([200, null]);
    const deleted = () => Promise.reject(new WorkspaceDeletedError());
    await expect(connect(next(), { intent: 'connect', transaction: deleted, fetch })).rejects.toThrow('This workspace is being deleted.');
    expect(revoked(asked)).toEqual(['refresh-new']);
  });

  it('does not end a login that was stored after all, when only the answer of the commit was lost', async () => {
    await put(login(ended));
    const { asked, fetch } = zernio([200, null]);
    const world = processes();
    world.state.commit = 'answer';
    expect(await connect(next(), { intent: 'connect', transaction: world.transaction, fetch })).toBe('stored');
    expect(revoked(asked)).toEqual(['refresh-1']);
    expect(await readRow()).toMatchObject({ state: 'connected', login: { refreshToken: 'refresh-new' } });
  });

  it('a second try with a login that an error ended is refused, and the login of before stays', async () => {
    await put(login({ scope: WRITES }));
    const given = next({ scope: WRITES });
    const world = processes();
    world.state.commit = 'lost';
    await expect(
      connect(given, { intent: 'connect', transaction: world.transaction, fetch: zernio(GOOD, [200, null]).fetch }),
    ).rejects.toThrow('the commit failed');
    const { asked, fetch } = zernio();
    await expect(connect(given, { intent: 'connect', fetch })).rejects.toThrow('must connect again');
    expect(asked).toEqual([]);
    expect(await readRow()).toMatchObject({ state: 'connected', login: { refreshToken: 'refresh-1' } });
  });

  it('ends nothing when the row does not open after an error: it may hold this login', async () => {
    const world = processes();
    world.state.commit = 'answer';
    const sealedAnew: typeof transaction = (run) =>
      world.transaction(run).catch(async (error: unknown) => {
        await put(next(), WS, { MADISON_SECRET_KEY: 'cd'.repeat(32) });
        throw error;
      });
    const { asked, fetch } = zernio();
    await expect(connect(next(), { transaction: sealedAnew, fetch })).rejects.toThrow('the answer of the commit was lost');
    expect(asked).toEqual([]);
  });

  it('waits for a commit that is still on its way before it says that the login was not stored', async () => {
    const world = processes();
    world.state.commit = 'late';
    const { asked, fetch } = zernio();
    expect(await connect(next(), { transaction: world.transaction, fetch })).toBe('stored');
    expect(asked).toEqual([]);
    expect((await readRow()).state).toBe('connected');
  });

  it('says stored when an earlier call stored it, and this one could not look', async () => {
    const given = next();
    await put(given);
    let calls = 0;
    // The look at the present token (two transactions) works, then the lock wait of the store ends in an error.
    const busy: typeof transaction = (run) => (++calls === 3 ? Promise.reject(new Error('lock wait')) : transaction(run));
    expect(await connect(given, { transaction: busy, fetch: zernio(GOOD).fetch })).toBe('stored');
    expect(calls).toBe(4);
  });

  it.each(['sign-in', 'connect'] as const)(
    'a login that was not taken is over: a second call with it on a %s is refused',
    async (intent) => {
      await put(login({ scope: WRITES }));
      const given = next({ scope: READS });
      expect(await connect(given, { fetch: zernio(GOOD, [200, null]).fetch })).toBe('kept-may-write');
      await expect(connect(given, { intent, replaceableKey: 'a sealed key', fetch: zernio(GOOD).fetch })).rejects.toThrow(
        'must connect again',
      );
      expect(await readRow()).toMatchObject({ login: { refreshToken: 'refresh-1' } });
    },
  );

  it('while the login that stays waits for a lost answer, nothing of the same person is revoked', async () => {
    const waits = login({ scope: WRITES, accessExpiresAt: inMinutes(10) });
    await put(waits);
    // The renewal gets no answer: Zernio may have replaced the refresh token.
    const { asked, fetch } = zernio([503, null], GOOD);
    const given = next({ scope: WRITES });
    expect(await connect(given, { fetch })).toBe('kept');
    expect(revoked(asked)).toEqual([]);
    await expect(connect(given)).rejects.toThrow('must connect again');
    // Another person's login ends at once: Zernio looks at the person.
    const other = zernio(GOOD, [200, null]);
    expect(await connect(next({ scope: WRITES, zernioUserId: 'b'.repeat(24) }), { fetch: other.fetch })).toBe('kept');
    expect(revoked(other.asked)).toEqual(['refresh-new']);
  });

  it('the same for a login without ads, and for one whose store failed', async () => {
    await put(login({ scope: WRITES, failure: { at: new Date().toISOString(), why: 'unavailable' } }));
    const noAds = zernio();
    expect(await connect(next({ scope: 'email' }), { fetch: noAds.fetch })).toBe('no-ads');
    expect(revoked(noAds.asked)).toEqual([]);
    const failed = zernio(GOOD);
    const onStored = () => Promise.reject(new Error('no'));
    await expect(connect(next({ scope: WRITES }), { intent: 'connect', onStored, fetch: failed.fetch })).rejects.toThrow('no');
    expect(revoked(failed.asked)).toEqual([]);
    expect(await readRow()).toMatchObject({ state: 'connected', login: { refreshToken: 'refresh-1' } });
  });

  it('a login that has ended waits for no answer: what is not taken beside it ends', async () => {
    const at = new Date().toISOString();
    await put(login({ failure: { at, why: 'unavailable' }, reconnectSince: at }));
    const { asked, fetch } = zernio([200, null]);
    expect(await connect(next({ zernioWorkspaceId: 'other' }), { fetch })).toBe('kept');
    expect(revoked(asked)).toEqual(['refresh-new']);
  });

  it('a login that was stored and then disconnected is not stored by a second call', async () => {
    const given = next();
    expect(await connect(given, { fetch: zernio().fetch })).toBe('stored');
    const install = { workspaceId: WS, transaction, clientOf: () => client, settings, actorUserId: 'user-2' };
    expect(await disconnectZernioLogin({ ...install, fetch: zernio([200, null]).fetch })).toBe('ended');
    await expect(connect(given)).rejects.toThrow('must connect again');
    expect((await readRow()).state).toBe('none');
  });

  it('two calls at once with one login: when the first does not take it, the second does not store it', async () => {
    const world = processes();
    await put(login({ scope: WRITES }));
    const given = next({ scope: WRITES });
    const call = (intent: 'sign-in' | 'connect') =>
      connect(given, { intent, transaction: world.transaction, fetch: zernio(GOOD, [200, null], [200, null]).fetch });
    const [first, second] = await Promise.allSettled([call('sign-in'), call('connect')]);
    expect(first).toMatchObject({ status: 'fulfilled', value: 'kept' });
    expect(second).toMatchObject({ status: 'rejected' });
    expect(await readRow()).toMatchObject({ login: { refreshToken: 'refresh-1' } });
  });

  it('shows no token of a login that took the place of the one it asked about', async () => {
    const theirs = login({ clientId: 'older', accessToken: 'access-theirs', refreshToken: 'refresh-theirs', consent: 'consent-theirs' });
    await put(login());
    let calls = 0;
    const between: typeof transaction = async (run) => {
      if (++calls === 2) await put(theirs);
      return transaction(run);
    };
    const { asked, fetch } = zernio([200, null]);
    expect(await connect(next(), { transaction: between, fetch })).toBe('kept');
    expect(asked.map(({ url }) => new URL(url).pathname)).toEqual(['/api/oauth/revoke']);
  });

  it('a disconnect whose answer was lost ends its login, also when another person connected since', async () => {
    await put(login());
    const world = processes();
    world.state.commit = 'answer';
    const since: typeof transaction = (run) =>
      world.transaction(run).catch(async (error: unknown) => {
        world.state.commit = 'good';
        await put(next());
        throw error;
      });
    const { asked, fetch } = zernio([200, null]);
    const install = { workspaceId: WS, transaction: since, clientOf: () => client, settings, actorUserId: 'user-2' };
    expect(await disconnectZernioLogin({ ...install, fetch })).toBe('ended');
    expect(revoked(asked)).toEqual(['refresh-1']);
    expect(await readRow()).toMatchObject({ login: { refreshToken: 'refresh-new' } });
  });

  it('ends nothing when the database cannot say whether the login was stored', async () => {
    const { asked, fetch } = zernio();
    const broken = async () => {
      throw new Error('no database');
    };
    await expect(connect(next(), { transaction: broken, fetch })).rejects.toThrow('no database');
    expect(asked).toEqual([]);
  });

  it.each(['connect', 'sign-in'] as const)('a login with no access to ads is not stored on a %s, and ends', async (intent) => {
    for (const scope of ['accounts:read email', 'ads:read email']) {
      expect(mayRead({ scope })).toBe(false);
      await put(login(ended));
      const { asked, fetch } = zernio([200, null]);
      expect(await connect(next({ scope }), { intent, fetch })).toBe('no-ads');
      expect(revoked(asked)).toEqual(['refresh-new']);
      expect((await readRow()).state).toBe('reconnect');
    }
  });

  it('a login does not take the place of an API key, unless it is of the same Zernio workspace and may write', async () => {
    h.rows.set(`${WS}|zernio-api-key`, { sealed: 'a sealed key', last4: 'abcd' });
    const { asked, fetch } = zernio([200, null]);
    expect(await connect(next(), { fetch })).toBe('kept-key');
    expect(revoked(asked)).toEqual(['refresh-new']);
    expect(await readRow()).toEqual({ state: 'none' });
    // Zernio's page leaves "write" off: a person who only logs in must not stop the automations of a key that may write.
    const readOnly = zernio([200, null]);
    expect(await connect(next({ scope: READS }), { replaceableKey: 'a sealed key', fetch: readOnly.fetch })).toBe('kept-key');
    expect(revoked(readOnly.asked)).toEqual(['refresh-new']);
    expect(await connect(next({ scope: WRITES }), { fetch: zernio([200, null]).fetch })).toBe('kept-key');
    // A key that was saved after the caller looked is another one.
    expect(await connect(next({ scope: WRITES }), { replaceableKey: 'an older key', fetch: zernio([200, null]).fetch })).toBe('kept-key');
    expect(await connect(next({ scope: WRITES }), { replaceableKey: 'a sealed key' })).toBe('stored');
    await transaction((tx) => removeZernioLogin(tx, WS));
    // A person who presses Connect asks for it.
    expect(await connect(next(), { intent: 'connect' })).toBe('stored');
  });

  it('a key beside a login that ended holds nothing back: it is not in use, and only a login heals the workspace', async () => {
    await put(login(ended));
    h.rows.set(`${WS}|zernio-api-key`, { sealed: 'a sealed key', last4: 'abcd' });
    expect(await connect(next(), { fetch: zernio([200, null]).fetch })).toBe('stored');
    expect((await readRow()).state).toBe('connected');
  });

  it('a key beside a login that works holds nothing back: it is not in use', async () => {
    await put(login({ scope: READS }));
    h.rows.set(`${WS}|zernio-api-key`, { sealed: 'a sealed key', last4: 'abcd' });
    expect(await connect(next({ scope: WRITES }), { fetch: zernio(GOOD, [200, null]).fetch })).toBe('stored');
  });

  it('shows the present token only to the Zernio that gave it', async () => {
    await put(login({ clientId: 'older' }));
    const clientOf = (id: string) => (id === 'older' ? { ...client, clientId: 'older', zernioUrl: 'https://older.test' } : client);
    const { asked, fetch } = zernio(GOOD, [200, null]);
    expect(await connect(next(), { clientOf, fetch })).toBe('kept');
    expect(new URL(asked[0]!.url).origin).toBe('https://older.test');
  });

  it('a no to a token that was renewed meanwhile says nothing about the login', async () => {
    await put(login({ scope: WRITES }));
    const { fetch } = zernio([401, {}], [200, null]);
    let first = true;
    const during = (async (...args: Parameters<typeof globalThis.fetch>) => {
      const answer = await fetch(...args);
      if (first) await put(login({ scope: WRITES, accessToken: 'access-2', refreshToken: 'refresh-2' }));
      first = false;
      return answer;
    }) as typeof globalThis.fetch;
    expect(await connect(next({ scope: WRITES }), { fetch: during })).toBe('kept');
  });

  it('a login that is over at Zernio, and does not read so here, gives its place to a new login', async () => {
    await put(login({ scope: WRITES, accessExpiresAt: inMinutes(-60 * 24 * 31) }));
    const { asked, fetch } = zernio([400, { error: 'invalid_grant' }], [200, null]);
    expect(await connect(next({ scope: READS }), { fetch })).toBe('stored');
    expect(revoked(asked)).toEqual(['refresh-1']);
  });

  it.each([
    ['this install has not its client', { clientId: 'an older client' }],
    ['Zernio does not know its client', { failure: { at: inMinutes(-0.2), why: 'client' as const } }],
  ])('the same for a login that nobody can renew: %s', async (_name, dead) => {
    await put(login({ scope: WRITES, accessExpiresAt: inMinutes(-5), ...dead }));
    const clientOf = (id: string) => (id === client.clientId ? client : null);
    expect(await connect(next({ scope: READS }), { clientOf, fetch: zernio([200, null]).fetch })).toBe('stored');
  });

  it('writes what the install adds in the same transaction, only with a stored login', async () => {
    const onStored = vi.fn(async () => {});
    await connect(next(), { onStored });
    expect(onStored).toHaveBeenCalledTimes(1);
    await connect(next({ consent: 'consent-3', refreshToken: 'refresh-3' }), { onStored, fetch: zernio(GOOD, [200, null]).fetch });
    expect(onStored).toHaveBeenCalledTimes(1);
    const failing = async () => {
      throw new Error('not written');
    };
    const { asked, fetch } = zernio(GOOD, [200, null]);
    await expect(
      connect(next({ consent: 'consent-4', refreshToken: 'refresh-4' }), { intent: 'connect', onStored: failing, fetch }),
    ).rejects.toThrow('not written');
    expect(revoked(asked)).toEqual(['refresh-4']);
    expect(await readRow()).toMatchObject({ login: { refreshToken: 'refresh-new' } });
  });

  it('disconnect removes the row, says who did it, and ends the login at Zernio', async () => {
    const install = { workspaceId: WS, transaction, clientOf: () => client, settings, actorUserId: 'user-2' };
    expect(await disconnectZernioLogin(install)).toBe('none');
    await put(login());
    const { asked, fetch } = zernio([200, null]);
    const onRemoved = vi.fn(async () => {});
    expect(await disconnectZernioLogin({ ...install, onRemoved, fetch })).toBe('ended');
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(revoked(asked)).toEqual(['refresh-1']);
    expect(await readRow()).toEqual({ state: 'none' });
    const detail = { name: 'zernio-login', zernioWorkspaceId: login().zernioWorkspaceId };
    expect(audited).toEqual([{ workspaceId: WS, action: 'key.removed', actorUserId: 'user-2', detail }]);
  });

  it('disconnect says when Zernio did not confirm, and does not lose the end behind an error of the commit', async () => {
    const world = processes();
    const install = { workspaceId: WS, transaction: world.transaction, clientOf: () => client, settings, actorUserId: 'user-2' };
    await put(login());
    expect(await disconnectZernioLogin({ ...install, fetch: zernio([503, null]).fetch })).toBe('not-confirmed');
    await put(login(), WS, { MADISON_SECRET_KEY: 'cd'.repeat(32) });
    expect(await disconnectZernioLogin(install)).toBe('not-confirmed');
    await put(login());
    world.state.commit = 'answer';
    const { asked, fetch } = zernio([200, null]);
    expect(await disconnectZernioLogin({ ...install, fetch })).toBe('ended');
    expect(revoked(asked)).toEqual(['refresh-1']);
    await put(login());
    world.state.commit = 'lost';
    await expect(disconnectZernioLogin(install)).rejects.toThrow('the commit failed');
    expect((await readRow()).state).toBe('connected');
  });

  it('the same login given twice stays: the second call neither ends it nor counts it as the one before', async () => {
    for (const intent of ['connect', 'sign-in'] as const) {
      const given = next();
      const { asked, fetch } = zernio(GOOD, GOOD);
      expect(await connect(given, { intent, fetch })).toBe('stored');
      expect(await connect(given, { intent, fetch })).toBe('stored');
      expect(revoked(asked)).toEqual([]);
      expect(await readRow()).toMatchObject({ state: 'connected', login: { refreshToken: 'refresh-new' } });
      await transaction((tx) => removeZernioLogin(tx, WS));
    }
  });

  it('a login whose access a person ended at Zernio gives its place to a new login at once, and no answer does not count as that', async () => {
    await put(login({ scope: WRITES }));
    expect(await connect(next({ scope: WRITES }), { fetch: zernio([503, {}], [200, null]).fetch })).toBe('kept');
    expect(await connect(next({ scope: WRITES }), { fetch: zernio([401, {}], [200, null]).fetch })).toBe('stored');
  });

  it('each consent has an id of its own', () => {
    const tokens = { accessToken: 'a', refreshToken: 'r', accessExpiresAt: NOW, scope: WRITES };
    const identity = { userId: 'z', email: null, emailVerified: false, name: null, picture: null, workspace: null };
    const one = () => newZernioLogin({ clientId: 'madison', tokens, identity, connectedBy: 'user-1' });
    expect(one().consent).not.toBe(one().consent);
  });

  it('replaces a row that does not open only when a person asks to connect', async () => {
    await put(login(), WS, { MADISON_SECRET_KEY: 'cd'.repeat(32) });
    const { asked, fetch } = zernio([200, null]);
    const run = (intent: 'sign-in' | 'connect') => connect(next(), { intent, fetch });
    expect(await run('sign-in')).toBe('kept');
    // The row may open again with the right key, and its login may wait for a lost answer: no revoke.
    expect(asked).toEqual([]);
    expect(await readRow()).toEqual({ state: 'unreadable' });
    expect(await run('connect')).toBe('stored');
    expect((await readRow()).state).toBe('connected');
  });
});
