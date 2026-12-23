import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

/** A query that finds nothing: no user, no rule and no audit row. */
const nothing = vi.hoisted(() => () => {
  const query = Object.assign(Promise.resolve([]), {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    limit: () => query,
  }) as Record<'from' | 'where' | 'orderBy' | 'limit', () => unknown>;
  return query;
});
const h = vi.hoisted(() => ({
  db: {
    select: nothing,
    transaction: (run: (tx: object) => unknown) => run({ select: nothing, execute: async () => ({ rows: [{ held: 'zernio' }] }) }),
  },
  requireStaffApi: vi.fn(),
  endOtherSessions: vi.fn(),
  refreshOwnerName: vi.fn(),
  rows: new Map<string, { sealed: string; last4: string }>(),
  put: vi.fn(),
  tellAgent: vi.fn(),
  log: vi.fn(),
  accounts: [] as object[],
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));
vi.mock('@madison/core/madison/active-workspace', async (original) => ({
  ...(await original<object>()),
  activeCompanyConfig: () => ({ accounts: h.accounts }),
}));
vi.mock('@/libs/auth', () => ({
  requireStaffApi: h.requireStaffApi,
  endOtherSessions: h.endOtherSessions,
  refreshOwnerName: h.refreshOwnerName,
}));
// A transaction with the lock of the Zernio login; there is no login here.
vi.mock('@madison/core/db', () => ({
  getDb: () => h.db,
}));
vi.mock('@madison/core/madison/repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null,
  putSecret: h.put,
  deleteSecret: async (_db: unknown, { name }: { name: string }) => void h.rows.delete(name),
  secretSavedAt: async () => null,
  NO_WORKSPACE_ID: '*',
  OWNER_OPEN: 'zernio-owner-open',
}));
vi.mock('@madison/core/madison/services/agent-client', () => ({ tellAgentZernioKeyChanged: h.tellAgent }));
// The real services, without the rest of the index.
vi.mock('@madison/core/madison', async () => ({
  ...(await import('@madison/core/madison/secrets/zernio-key')),
}));

import { setStoredZernioKey, zernioApiKey } from '@madison/core/zernio-api';
import { GET as FOR_AGENT } from '../../internal/madison/zernio-key/route';
import * as keyRoute from '../zernio-key/route';

const { PUT } = keyRoute;

const KEY = 'sk_typed_by_a_person_wxyz';
const TOKEN = 'callback-token-of-the-agent-service';
const SITE = 'http://127.0.0.1:3000';
const zernio = vi.fn<typeof fetch>();
const request = (method: string, { body = { key: KEY }, origin = SITE }: { body?: unknown; origin?: string } = {}) =>
  new Request(`${SITE}/api/setup/zernio-key`, {
    method,
    headers: { host: '127.0.0.1:3000', origin },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
const forAgent = (token = TOKEN) =>
  FOR_AGENT(new Request('http://web:3000/api/internal/madison/zernio-key', { headers: { authorization: `Bearer ${token}` } }));
const refusal =
  (status: number, code = 'x') =>
  async () =>
    Response.json({ error: { code, message: 'refused' } }, { status });

beforeEach(() => {
  vi.resetAllMocks();
  h.rows.clear();
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', TOKEN);
  for (const name of ['ZERNIO_API_KEY', 'ZERNIO_STAFF_API_KEY', 'ZERNIO_URL']) vi.stubEnv(name, '');
  vi.stubGlobal('fetch', zernio);
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.tellAgent.mockResolvedValue(true);
  h.put.mockImplementation(
    async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
      void h.rows.set(name, { sealed, last4 }),
  );
  zernio.mockImplementation(async (input) =>
    Response.json(
      String(input instanceof Request ? input.url : input).endsWith('/auth/verify')
        ? {
            user: { id: 'u1' },
            workspace: { id: 'zw-1', name: 'Acme' },
            key: { permission: 'read-write', scope: 'full', disabledResourceGroups: [] },
            access: { restricted: false },
          }
        : { data: [] },
    ),
  );
});
afterEach(() => {
  // Whatever happened: the key is in no log line.
  expect(
    JSON.stringify(
      h.log.mock.calls.map((call) =>
        call.map((part: unknown) =>
          JSON.stringify(part, (_name, value) =>
            value instanceof Error ? { ...value, message: value.message, stack: value.stack } : value,
          ),
        ),
      ),
    ),
  ).not.toContain(KEY);
  setStoredZernioKey(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the Zernio key that a person types', () => {
  it('is tried at Zernio, stored sealed, used at once, and told to the agent service', async () => {
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"ok":true}');
    expect(new Headers(zernio.mock.calls[0][1]?.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify([...h.rows.values()])).not.toContain(KEY);
    expect(zernioApiKey({})).toBe(KEY);
    expect(h.tellAgent).toHaveBeenCalledOnce();
    expect(await (await forAgent()).json()).toEqual({ key: KEY });
  });
  it('reads the name of the owner again with the new key, and a failure of that never fails the change', async () => {
    expect((await PUT(request('PUT'))).status).toBe(200);
    expect(h.refreshOwnerName).toHaveBeenCalledWith(h.db, KEY);
    h.refreshOwnerName.mockResolvedValue(null);
    expect((await PUT(request('PUT'))).status).toBe(200);
  });
  it('does not read the name when Zernio does not accept the key', async () => {
    zernio.mockImplementation(refusal(401));
    expect((await PUT(request('PUT'))).status).toBe(400);
    expect(h.refreshOwnerName).not.toHaveBeenCalled();
  });
  it('ends every other session when it is replaced, and only then', async () => {
    expect((await PUT(request('PUT'))).status).toBe(200);
    expect(h.endOtherSessions).toHaveBeenCalledOnce();
    h.endOtherSessions.mockClear();
    zernio.mockImplementation(refusal(401));
    expect((await PUT(request('PUT'))).status).toBe(400);
    expect(h.endOtherSessions).not.toHaveBeenCalled();
  });
  it('is stored when Zernio knows it and it may not read accounts, but not while no ad account is chosen', async () => {
    zernio.mockImplementation(refusal(403, 'insufficient_permissions'));
    h.accounts = [];
    const refused = await PUT(request('PUT'));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain('Use a key with access to accounts');
    expect(h.put).not.toHaveBeenCalled();
    h.accounts = [{ customerId: '123' }];
    expect((await PUT(request('PUT'))).status).toBe(200);
  });
  it.each([
    ['Zernio refuses it', 400, () => zernio.mockImplementation(refusal(401))],
    ['Zernio does not answer', 502, () => zernio.mockRejectedValue(new Error(`offline ${KEY}`))],
    [
      'a 403 with a code that Zernio does not give to a known key',
      502,
      () => zernio.mockImplementation(refusal(403, 'blocked_by_firewall')),
    ],
    ['something in between refuses', 502, () => zernio.mockImplementation(async () => new Response('<html>', { status: 403 }))],
    ['there is no secret', 503, () => vi.stubEnv('MADISON_SECRET_KEY', '')],
    ['the secret is not a good one', 503, () => vi.stubEnv('MADISON_SECRET_KEY', 'short')],
    ['the settings have a key, which wins', 409, () => vi.stubEnv('ZERNIO_API_KEY', 'sk_from_the_settings')],
    ['the database does not take it', 503, () => h.put.mockRejectedValue(new Error(`insert failed, params: ${KEY}`))],
  ])('is not stored when %s', async (_name, status, set) => {
    set();
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain(KEY);
    expect(h.rows.size).toBe(0);
    expect(h.tellAgent).not.toHaveBeenCalled();
  });
  it.each([{}, { key: '' }, { key: 5 }, { key: 'with space in the middle' }, { key: 'kéy_with_an_accent_wxyz' }, { key: KEY, more: 1 }])(
    'refuses %j without a call to Zernio',
    async (body) => {
      const response = await PUT(request('PUT', { body }));
      expect(response.status).toBe(400);
      expect(await response.text()).not.toMatch(/accent|middle/);
      expect(zernio).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['does not answer', () => h.tellAgent.mockRejectedValue(new Error('down'))],
    ['did not get it', () => h.tellAgent.mockResolvedValue(false)],
  ])('is stored also when the agent service %s, and the log says so', async (_why, setUp) => {
    setUp();
    expect((await PUT(request('PUT'))).status).toBe(200);
    expect(h.rows.size).toBe(1);
    expect(h.log.mock.calls.flat().join(' ')).toContain('did not take the changed Zernio key');
  });
  it('has no way to remove it: the key is how the owner logs in', () => {
    expect(Object.keys(keyRoute).filter((name) => ['DELETE', 'PATCH', 'POST'].includes(name))).toEqual([]);
  });
  it.each([['PUT', PUT]] as const)('%s: only a logged-in person, in a page of a self-hosted Madison', async (method, route) => {
    expect((await route(request(method, { origin: 'https://evil.example' }))).status).toBe(403);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await route(request(method))).status).toBe(404);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await route(request(method))).status).toBe(401);
    expect(h.rows.size).toBe(0);
    expect(zernio).not.toHaveBeenCalled();
  });
});

describe('the key for the agent service', () => {
  it('needs the callback token, and is not there on a hosted install', async () => {
    await PUT(request('PUT'));
    const wrong = await forAgent('wrong');
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).not.toContain(KEY);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await forAgent()).status).toBe(404);
  });
  it('is never the one of the settings', async () => {
    await PUT(request('PUT'));
    vi.stubEnv('ZERNIO_API_KEY', 'sk_from_the_settings');
    expect(await (await forAgent()).json()).toEqual({ key: null });
  });
});
