import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: new Map<string, { sealed: string; last4: string }>(),
  provider: vi.fn(),
  told: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('../repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null,
  putSecret: async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
    void h.rows.set(name, { sealed, last4 }),
  deleteSecret: async (_db: unknown, { name }: { name: string }) => void h.rows.delete(name),
}));
vi.mock('../services/agent-client', () => ({ readAgentProvider: h.provider, tellAgentModelChoiceChanged: h.told }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn, info: vi.fn(), error: vi.fn() } }));

import { activeWorkspaceId } from '../active-workspace';
import {
  readModelChoice,
  readProviderKeyStatus,
  readStoredEndpointKey,
  readStoredProviderKey,
  storeModelChoice,
  storeProviderKey,
} from '../secrets/provider-key';
import { seal, sealKeys } from '../secrets/seal';
import {
  changeModelChoice,
  changeProviderKey,
  checkedLookup,
  checkProviderKey,
  geminiReasonOf,
  deleteProviderKey,
  type EndpointGet,
  isPrivateAddress,
  normalizeEndpointUrl,
  pinnedGet,
} from '../setup/change-provider';

const SECRET = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const env = { MADISON_SECRET_KEY: SECRET };
// In parts, so that the secret scan does not take a made-up key for a real one.
const OPENAI_KEY = ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123456789WXYZ'].join('-');
const GEMINI_KEY = ['AI', 'za', 'Made_up-key-abcdefghijklmnop012345'].join('');
const ENDPOINT_KEY = 'vck_endpoint_secret_9876';
const db = () => ({}) as never;
const publicLookup = vi.fn(async () => [{ address: '1.2.3.4' }]);

const answer = (status: number) => new Response(status === 200 ? '{"data":[]}' : '{"error":"x"}', { status });
const fetchOf = (status: number) => vi.fn(async (..._args: Parameters<typeof fetch>) => answer(status));
/** A fake GET of the endpoint (the real one is pinnedGet): its status only. */
const getOf = (status: number) => vi.fn(async (..._args: Parameters<EndpointGet>) => ({ status }));

beforeEach(() => {
  h.rows.clear();
  h.provider.mockResolvedValue({ provider: null, codexLogin: null });
  h.told.mockResolvedValue(true);
});
afterEach(() => vi.clearAllMocks());

describe('the sealed provider keys', () => {
  it('are stored sealed, one row each, and only the last 4 characters come back in the status', async () => {
    await storeProviderKey(db(), 'openai', OPENAI_KEY, env);
    await storeProviderKey(db(), 'gemini', GEMINI_KEY, env);
    expect([...h.rows.keys()].sort()).toEqual(['gemini-api-key', 'openai-api-key']);
    for (const row of h.rows.values()) {
      expect(row.sealed).not.toContain(OPENAI_KEY);
      expect(row.sealed).not.toContain(GEMINI_KEY);
    }
    expect(await readProviderKeyStatus(db, 'openai', env)).toEqual({ source: 'stored', last4: 'WXYZ', canStore: true });
    expect(JSON.stringify(await readProviderKeyStatus(db, 'gemini', env))).not.toContain(GEMINI_KEY);
    expect(await readStoredProviderKey(db, 'openai', env)).toBe(OPENAI_KEY);
    expect(await readStoredProviderKey(db, 'gemini', env)).toBe(GEMINI_KEY);
  });

  it('does not open a row of another key: the purpose is part of the seal', async () => {
    await storeProviderKey(db(), 'openai', OPENAI_KEY, env);
    h.rows.set('gemini-api-key', h.rows.get('openai-api-key')!);
    expect(await readProviderKeyStatus(db, 'gemini', env)).toEqual({ source: 'unreadable', last4: 'WXYZ', canStore: true });
    expect(await readStoredProviderKey(db, 'gemini', env)).toBeNull();
  });

  it('is unreadable with another MADISON_SECRET_KEY, and none without one', async () => {
    await storeProviderKey(db(), 'openai', OPENAI_KEY, env);
    expect(await readProviderKeyStatus(db, 'openai', { MADISON_SECRET_KEY: OTHER })).toEqual({
      source: 'unreadable',
      last4: 'WXYZ',
      canStore: true,
    });
    expect(await readProviderKeyStatus(db, 'openai', {})).toEqual({ source: 'none', last4: null, canStore: false });
    expect(await readStoredProviderKey(db, 'openai', { MADISON_SECRET_KEY: OTHER })).toBeNull();
    await expect(storeProviderKey(db(), 'openai', OPENAI_KEY, {})).rejects.toThrow('MADISON_SECRET_KEY is not set');
  });
});

describe('the model choice', () => {
  it('is Claude with its default model when none is stored', async () => {
    expect(await readModelChoice(db, env)).toEqual({
      choice: { provider: 'claude', model: null, endpointUrl: null },
      stored: false,
      canStore: true,
    });
  });

  it('is stored sealed and read back', async () => {
    const choice = { provider: 'codex' as const, model: 'gpt-5.2', endpointUrl: 'https://gw.example.com/v1' };
    await storeModelChoice(db(), choice, env);
    expect(h.rows.get('model-choice')!.sealed).not.toContain('gw.example.com');
    expect(await readModelChoice(db, env)).toEqual({ choice, stored: true, canStore: true });
  });

  it('is the default for a row it cannot read, and keeps no endpoint for a provider that has none', async () => {
    await storeModelChoice(db(), { provider: 'codex', model: 'gpt-5.2', endpointUrl: null }, env);
    expect((await readModelChoice(db, { MADISON_SECRET_KEY: OTHER })).stored).toBe(false);
    await storeModelChoice(db(), { provider: 'gemini', model: 'bad model;', endpointUrl: 'https://x.example.com' } as never, env);
    expect((await readModelChoice(db, env)).choice).toEqual({ provider: 'gemini', model: null, endpointUrl: null });
  });
});

describe('the address of a custom endpoint', () => {
  it('is https on a public domain name, kept without a / at the end', () => {
    expect(normalizeEndpointUrl(' https://Gateway.Example.com/v1/ ')).toBe('https://gateway.example.com/v1');
    expect(normalizeEndpointUrl('https://ai-gateway.example.org')).toBe('https://ai-gateway.example.org');
  });

  it.each([
    'http://gateway.example.com/v1',
    'gateway.example.com/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://12345/v1',
    'https://[::1]/v1',
    'https://user:pass@gateway.example.com/v1',
    'https://gateway.example.com@evil.example.com/v1',
    'https://gateway.example.com/v1?key=1',
    'https://gateway.example.com/v1#x',
    'https://intranet/v1',
    'https://gateway.example.com/ v1',
    'javascript:alert(1)',
    `https://gateway.example.com/${'a'.repeat(2100)}`,
  ])('refuses %s', (url) => expect(normalizeEndpointUrl(url)).toBeNull());

  it('knows the addresses of this computer and of private networks', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      '::127.0.0.1',
      '0:0:0:0:0:0:a00:1',
      'fec0::1',
      '64:ff9b:1::1',
      '::ffff:999.1.1.1',
      'not an address',
    ])
      expect({ address, private: isPrivateAddress(address) }).toEqual({ address, private: true });
    for (const address of ['1.2.3.4', '2606:2800:220:1:248:1893:25c8:1946'])
      expect({ address, private: isPrivateAddress(address) }).toEqual({ address, private: false });
  });
});

describe('checkProviderKey', () => {
  it('asks the list of models of OpenAI, of Gemini and of the endpoint, with the key in a header and no redirect', async () => {
    const fetchImpl = fetchOf(200);
    expect(await checkProviderKey('openai', OPENAI_KEY, { env: {}, fetchImpl })).toBe('works');
    expect(await checkProviderKey('gemini', GEMINI_KEY, { env: {}, fetchImpl })).toBe('works');
    const endpointGet = getOf(200);
    expect(
      await checkProviderKey('endpoint', ENDPOINT_KEY, { env: {}, fetchImpl, endpointGet, endpointUrl: 'https://gw.example.com/v1' }),
    ).toBe('works');
    expect(endpointGet.mock.calls.map(([url, init]) => ({ url, headers: init.headers }))).toEqual([
      { url: 'https://gw.example.com/v1/models', headers: { authorization: `Bearer ${ENDPOINT_KEY}` } },
    ]);
    const calls = fetchImpl.mock.calls.map(([url, init]) => ({ url, headers: init?.headers, redirect: init?.redirect }));
    expect(calls).toEqual([
      { url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${OPENAI_KEY}` }, redirect: 'manual' },
      {
        url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        headers: { 'x-goog-api-key': GEMINI_KEY },
        redirect: 'manual',
      },
    ]);
  });

  it('is refused only when the answer says that the key is wrong (and on 400 of Google), unclear on anything else', async () => {
    const says = (status: number, error: unknown) => vi.fn(async () => Response.json({ error }, { status }));
    const openai = (status: number, code: string | null) =>
      checkProviderKey('openai', OPENAI_KEY, { fetchImpl: says(status, { message: 'Not for you.', type: 'invalid_request_error', code }) });
    expect(await openai(401, 'invalid_api_key')).toBe('refused');
    expect(await openai(403, 'unsupported_country_region_territory')).toBe('refused');
    // A good key with limited rights, which may not read the list of models.
    expect(await openai(401, null)).toBe('unclear');
    expect(await openai(403, 'missing_scope')).toBe('unclear');
    for (const status of [401, 403]) {
      expect(await checkProviderKey('openai', OPENAI_KEY, { fetchImpl: fetchOf(status) })).toBe('unclear');
      expect(await checkProviderKey('gemini', GEMINI_KEY, { fetchImpl: fetchOf(status) })).toBe('unclear');
    }
    const gemini = (status: number, error: unknown) => checkProviderKey('gemini', GEMINI_KEY, { fetchImpl: says(status, error) });
    expect(await gemini(401, { status: 'UNAUTHENTICATED' })).toBe('unclear');
    expect(await gemini(401, { status: 'UNAUTHENTICATED', details: [{ reason: 'API_KEY_INVALID' }] })).toBe('refused');
    expect(await gemini(401, { status: 'UNAUTHENTICATED', details: [{ reason: 'ACCESS_TOKEN_TYPE_UNSUPPORTED' }] })).toBe('unclear');
    expect(await gemini(403, { status: 'PERMISSION_DENIED' })).toBe('refused');
    expect(await checkProviderKey('openai', OPENAI_KEY, { fetchImpl: fetchOf(400) })).toBe('unclear');
    expect(await checkProviderKey('gemini', GEMINI_KEY, { fetchImpl: fetchOf(400) })).toBe('refused');
    expect(await checkProviderKey('gemini', GEMINI_KEY, { fetchImpl: fetchOf(429) })).toBe('unclear');
    expect(await checkProviderKey('openai', OPENAI_KEY, { fetchImpl: fetchOf(302) })).toBe('unclear');
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await checkProviderKey('openai', OPENAI_KEY, { fetchImpl: down })).toBe('unclear');
  });

  it('is refused on 401 and 403 of the endpoint, unclear on a redirect, an error or no answer', async () => {
    const at = { endpointUrl: 'https://gw.example.com/v1' };
    expect(await checkProviderKey('endpoint', ENDPOINT_KEY, { ...at, endpointGet: getOf(401) })).toBe('refused');
    expect(await checkProviderKey('endpoint', ENDPOINT_KEY, { ...at, endpointGet: getOf(403) })).toBe('refused');
    expect(await checkProviderKey('endpoint', ENDPOINT_KEY, { ...at, endpointGet: getOf(302) })).toBe('unclear');
    expect(await checkProviderKey('endpoint', ENDPOINT_KEY, { ...at, endpointGet: getOf(500) })).toBe('unclear');
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await checkProviderKey('endpoint', ENDPOINT_KEY, { ...at, endpointGet: down })).toBe('unclear');
  });

  it('connects to the endpoint only at an address that its own lookup checked (DNS rebinding)', async () => {
    // Public for the first check, private for the connection: the request never leaves.
    let asked = 0;
    const rebinding = vi.fn(async () => [{ address: asked++ === 0 ? '1.2.3.4' : '127.0.0.1' }]);
    await storeModelChoice(db(), { provider: 'codex', model: null, endpointUrl: 'https://rebind.example.com/v1' }, env);
    const error = await caught(changeProviderKey(db, 'endpoint', { key: ENDPOINT_KEY }, { canStore: true, env, lookupImpl: rebinding }));
    expect(error).toMatchObject({ status: 400, param: 'endpointUrl' });
    expect(rebinding).toHaveBeenCalledTimes(2);
    expect(h.rows.has('model-endpoint-key')).toBe(false);
  });

  it('gives the connection only public addresses, of the family it asks for', async () => {
    const lookupOnce = (addresses: { address: string }[], options: { family?: number; all?: boolean }) =>
      new Promise<unknown>((resolve) =>
        checkedLookup(async () => addresses)(
          'gw.example.com',
          options as never,
          ((err: Error | null, address: unknown, family?: number) =>
            resolve(err ? `error: ${err.message}` : options.all ? address : { address, family })) as never,
        ),
      );
    const both = [{ address: '1.2.3.4' }, { address: '2606:2800:220:1:248:1893:25c8:1946' }];
    expect(await lookupOnce(both, { family: 0 })).toEqual({ address: '1.2.3.4', family: 4 });
    expect(await lookupOnce(both, { family: 6 })).toEqual({ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 });
    expect(await lookupOnce(both, { all: true })).toEqual([
      { address: '1.2.3.4', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
    expect(await lookupOnce([{ address: '1.2.3.4' }, { address: '10.0.0.7' }], { all: true })).toMatch(/private network/);
    expect(await lookupOnce([], { family: 0 })).toMatch(/no address/);
  });

  it('sends the GET of the endpoint with that lookup, on a fresh connection', async () => {
    const seen: Record<string, unknown>[] = [];
    const request = vi.fn((_url: URL, options: Record<string, unknown>) => {
      seen.push(options);
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => queueMicrotask(() => req.emit('error', new Error('no network in the tests')));
      return req;
    });
    const get = pinnedGet(publicLookup, request as never);
    await expect(get('https://gw.example.com/v1/models', { headers: { a: 'b' }, signal: new AbortController().signal })).rejects.toThrow(
      'no network',
    );
    expect(seen[0]).toMatchObject({ method: 'GET', headers: { a: 'b' }, agent: false });
    expect(typeof seen[0]!.lookup).toBe('function');
    await expect(get('http://gw.example.com/v1/models', { headers: {}, signal: new AbortController().signal })).rejects.toThrow('https');
  });

  it('uses the fake provider of the tests', async () => {
    const fetchImpl = fetchOf(200);
    await checkProviderKey('openai', OPENAI_KEY, { env: { MADISON_OPENAI_URL: 'http://127.0.0.1:9/' }, fetchImpl });
    expect(fetchImpl.mock.calls[0]![0]).toBe('http://127.0.0.1:9/v1/models');
  });
});

/** The ApiError that a call throws, or null. */
const caught = async (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: unknown) => error as { status: number; message: string; param?: string },
  );

describe('changeModelChoice', () => {
  it('stores the choice, and tells the agent', async () => {
    expect(await changeModelChoice(db, { provider: 'gemini', model: ' gemini-3-pro ' }, { canStore: true, env })).toEqual({
      provider: 'gemini',
      model: 'gemini-3-pro',
      endpointUrl: null,
    });
    expect((await readModelChoice(db, env)).choice.provider).toBe('gemini');
    expect(h.told).toHaveBeenCalledOnce();
  });

  it('checks an endpoint for OpenAI, and refuses one that points to a private network', async () => {
    const choice = await changeModelChoice(
      db,
      { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1/' },
      { canStore: true, env, lookupImpl: publicLookup },
    );
    expect(choice.endpointUrl).toBe('https://gw.example.com/v1');
    expect(publicLookup).toHaveBeenCalledWith('gw.example.com');
    const inside = vi.fn(async () => [{ address: '1.2.3.4' }, { address: '10.0.0.7' }]);
    const error = await caught(
      changeModelChoice(db, { provider: 'codex', endpointUrl: 'https://rebind.example.com' }, { canStore: true, env, lookupImpl: inside }),
    );
    expect(error).toMatchObject({ status: 400, param: 'endpointUrl' });
    const unknown = vi.fn(async () => {
      throw new Error('ENOTFOUND');
    });
    expect(
      await caught(
        changeModelChoice(db, { provider: 'codex', endpointUrl: 'https://none.example.com' }, { canStore: true, env, lookupImpl: unknown }),
      ),
    ).toMatchObject({ status: 400, param: 'endpointUrl' });
  });

  it('refuses a wrong provider, model or endpoint, and stores nothing then', async () => {
    for (const input of [
      { provider: 'mistral' },
      { provider: 'codex', model: 'gpt 5; rm -rf' },
      { provider: 'claude', endpointUrl: 'https://gw.example.com/v1' },
      { provider: 'codex', endpointUrl: 'http://gw.example.com/v1' },
      { provider: 'codex', extra: true },
      null,
    ])
      expect(await caught(changeModelChoice(db, input, { canStore: true, env, lookupImpl: publicLookup }))).toMatchObject({ status: 400 });
    expect(h.rows.size).toBe(0);
    expect(await caught(changeModelChoice(db, { provider: 'claude' }, { canStore: false, env }))).toMatchObject({ status: 503 });
  });

  it('takes the endpoint key away when the address changes, so that it never goes to another host', async () => {
    await changeModelChoice(
      db,
      { provider: 'codex', endpointUrl: 'https://gw.example.com/v1' },
      { canStore: true, env, lookupImpl: publicLookup },
    );
    await storeProviderKey(db(), 'endpoint', ENDPOINT_KEY, env, 'https://gw.example.com/v1');
    await changeModelChoice(
      db,
      { provider: 'codex', model: 'gpt-5.2', endpointUrl: 'https://gw.example.com/v1' },
      { canStore: true, env, lookupImpl: publicLookup },
    );
    expect(h.rows.has('model-endpoint-key')).toBe(true);
    await changeModelChoice(
      db,
      { provider: 'codex', endpointUrl: 'https://other.example.com/v1' },
      { canStore: true, env, lookupImpl: publicLookup },
    );
    expect(h.rows.has('model-endpoint-key')).toBe(false);
  });

  it('gives an endpoint key only for the address that it was checked at, in any order of the changes', async () => {
    const at = (endpointUrl: string | null) => storeModelChoice(db(), { provider: 'codex', model: null, endpointUrl }, env);
    await at('https://gw.example.com/v1');
    await storeProviderKey(db(), 'endpoint', ENDPOINT_KEY, env, 'https://gw.example.com/v1');
    expect(await readStoredProviderKey(db, 'endpoint', env)).toBe(ENDPOINT_KEY);
    expect(await readProviderKeyStatus(db, 'endpoint', env)).toMatchObject({ source: 'stored', last4: ENDPOINT_KEY.slice(-4) });
    // The address changes and the removal of the key did not happen (it failed, or a request came in between): no key for it.
    await at('https://other.example.com/v1');
    expect(await readStoredProviderKey(db, 'endpoint', env)).toBeNull();
    expect(await readProviderKeyStatus(db, 'endpoint', env)).toMatchObject({ source: 'none', last4: null });
    await at(null);
    expect(await readStoredProviderKey(db, 'endpoint', env)).toBeNull();
    // An endpoint key needs its address; a row of another form is no key.
    await expect(storeProviderKey(db(), 'endpoint', ENDPOINT_KEY, env)).rejects.toThrow();
    await at('https://gw.example.com/v1');
    const keys = sealKeys(env)!;
    const purpose = `${activeWorkspaceId()}/model-endpoint-key`;
    for (const text of [ENDPOINT_KEY, JSON.stringify({ key: ENDPOINT_KEY }), JSON.stringify({ url: 'https://gw.example.com/v1' })]) {
      h.rows.set('model-endpoint-key', { sealed: seal(text, { keys, purpose }), last4: ENDPOINT_KEY.slice(-4) });
      expect(await readStoredProviderKey(db, 'endpoint', env)).toBeNull();
      expect(await readStoredEndpointKey(db, env)).toBeNull();
      expect(await readProviderKeyStatus(db, 'endpoint', env)).toMatchObject({ source: 'none', last4: null });
    }
    // The agent gets the key with its address.
    await storeProviderKey(db(), 'endpoint', ENDPOINT_KEY, env, 'https://gw.example.com/v1');
    expect(await readStoredEndpointKey(db, env)).toEqual({ key: ENDPOINT_KEY, url: 'https://gw.example.com/v1' });
  });

  it('stores the choice when the agent does not take it, and says so in the log', async () => {
    h.told.mockRejectedValue(new Error('down'));
    await changeModelChoice(db, { provider: 'codex' }, { canStore: true, env });
    expect((await readModelChoice(db, env)).choice.provider).toBe('codex');
    expect(h.warn).toHaveBeenCalledOnce();
  });
});

describe('changeProviderKey', () => {
  it('checks the key, stores it sealed, and tells the agent', async () => {
    const fetchImpl = fetchOf(200);
    expect(await changeProviderKey(db, 'openai', { key: ` ${OPENAI_KEY} ` }, { canStore: true, env, fetchImpl })).toEqual({
      checked: true,
    });
    expect(await readStoredProviderKey(db, 'openai', env)).toBe(OPENAI_KEY);
    expect(h.told).toHaveBeenCalledOnce();
    expect(await changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: fetchOf(503) })).toEqual({
      checked: false,
    });
  });

  it('refuses a key that the provider refuses, one of the wrong form, and never repeats it', async () => {
    const refused = await caught(
      changeProviderKey(
        db,
        'openai',
        { key: OPENAI_KEY },
        { canStore: true, env, fetchImpl: vi.fn(async () => Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 })) },
      ),
    );
    expect(refused).toMatchObject({ status: 400, param: 'key' });
    for (const key of [GEMINI_KEY, 'sk-short', `${OPENAI_KEY} x`, 42]) {
      const error = await caught(changeProviderKey(db, 'openai', { key }, { canStore: true, env, fetchImpl: fetchOf(200) }));
      expect(error).toMatchObject({ status: 400, param: 'key' });
      expect(JSON.stringify(error) + String(error?.message)).not.toContain(String(key));
    }
    expect(h.rows.size).toBe(0);
  });

  it('says the reason of a Gemini 400 in the page: a word in capitals of the body, never its text nor the key', async () => {
    const google = (body: unknown) =>
      vi.fn(
        async (..._args: Parameters<typeof fetch>) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 400 }),
      );
    const invalid = {
      error: {
        code: 400,
        message: `API key not valid: ${GEMINI_KEY}`,
        status: 'INVALID_ARGUMENT',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
      },
    };
    const error = await caught(changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: google(invalid) }));
    expect(error).toMatchObject({ status: 400, param: 'key' });
    expect(error?.message).toBe('Gemini does not accept this key (API_KEY_INVALID). Check it, and paste it again.');
    expect(JSON.stringify(error) + String(error?.message)).not.toContain(GEMINI_KEY);
    expect(JSON.stringify(error) + String(error?.message)).not.toContain('not valid');
    // A place that Google does not serve: its own line, the key not kept.
    const place = await caught(
      changeProviderKey(
        db,
        'gemini',
        { key: GEMINI_KEY },
        {
          canStore: true,
          env,
          fetchImpl: google({ error: { code: 400, message: 'User location is not supported', status: 'FAILED_PRECONDITION' } }),
        },
      ),
    );
    expect(place?.message).toMatch(
      /^Gemini refused the check \(FAILED_PRECONDITION\): Google may not offer the Gemini API where this server is/,
    );
    // No reason, or one that is not a word in capitals: the plain line.
    for (const body of ['not json', { error: { details: [{ reason: 'has spaces in it' }], status: 'x'.repeat(80) } }, '']) {
      const plain = await caught(changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: google(body) }));
      expect(plain?.message).toBe('Gemini does not accept this key. Check it, and paste it again.');
    }
    expect(h.rows.size).toBe(0);
  });

  it('reads at most 16 KiB of a refused Gemini answer, and a body cut short gives no reason', async () => {
    const chunk = new TextEncoder().encode(' '.repeat(4096));
    let pulls = 0;
    // A reason at the start, then an answer with no end: the read stops after 16 KiB and the rest is never asked for.
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"error":{"status":"INVALID_ARGUMENT"}}'));
          },
          pull(controller) {
            pulls++;
            controller.enqueue(chunk);
          },
        }),
        { status: 400 },
      );
    const long = await caught(
      changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: vi.fn(async () => endless()) }),
    );
    // The reason of the start (spaces after JSON are still JSON), and the read ended: a few reads of the endless rest only.
    expect(long?.message).toBe('Gemini does not accept this key (INVALID_ARGUMENT). Check it, and paste it again.');
    expect(pulls).toBeLessThan(10);
    // JSON cut in the middle: no reason.
    const cut = new Response('{"error":{"details":[{"reason":"API_KEY_INV', { status: 400 });
    const half = await caught(
      changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: vi.fn(async () => cut) }),
    );
    expect(half?.message).toBe('Gemini does not accept this key. Check it, and paste it again.');
    expect(h.rows.size).toBe(0);
  });

  it('reads the reason of a Gemini answer from its start only', () => {
    expect(geminiReasonOf(JSON.stringify({ error: { details: [{ reason: 'x' }, { reason: 'API_KEY_INVALID' }] } }))).toBe(
      'API_KEY_INVALID',
    );
    expect(geminiReasonOf(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }))).toBe('PERMISSION_DENIED');
    expect(geminiReasonOf('null')).toBeNull();
    expect(geminiReasonOf(JSON.stringify({ error: { details: 'API_KEY_INVALID' } }))).toBeNull();
  });

  it('refuses while the agent has the key in its .env, which wins', async () => {
    h.provider.mockResolvedValue({ provider: { keysInSettings: { openai: true, gemini: false } }, codexLogin: null });
    expect(
      await caught(changeProviderKey(db, 'openai', { key: OPENAI_KEY }, { canStore: true, env, fetchImpl: fetchOf(200) })),
    ).toMatchObject({
      status: 409,
    });
    expect(await changeProviderKey(db, 'gemini', { key: GEMINI_KEY }, { canStore: true, env, fetchImpl: fetchOf(200) })).toEqual({
      checked: true,
    });
  });

  it('checks the endpoint key at the stored endpoint only, after its address is checked again', async () => {
    const endpointGet = getOf(200);
    const fetchImpl = fetchOf(200);
    expect(
      await caught(
        changeProviderKey(db, 'endpoint', { key: ENDPOINT_KEY }, { canStore: true, env, endpointGet, lookupImpl: publicLookup }),
      ),
    ).toMatchObject({ status: 409 });
    await storeModelChoice(db(), { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' }, env);
    const inside = vi.fn(async () => [{ address: '127.0.0.1' }]);
    expect(
      await caught(changeProviderKey(db, 'endpoint', { key: ENDPOINT_KEY }, { canStore: true, env, endpointGet, lookupImpl: inside })),
    ).toMatchObject({ status: 400, param: 'endpointUrl' });
    expect(endpointGet).not.toHaveBeenCalled();
    expect(
      await changeProviderKey(
        db,
        'endpoint',
        { key: ENDPOINT_KEY },
        { canStore: true, env, fetchImpl, endpointGet, lookupImpl: publicLookup },
      ),
    ).toEqual({
      checked: true,
    });
    expect(endpointGet.mock.calls[0]![0]).toBe('https://gw.example.com/v1/models');
    // The endpoint's key never goes through the plain fetch.
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not store the endpoint key when the address changed while it was checked', async () => {
    await storeModelChoice(db(), { provider: 'codex', model: null, endpointUrl: 'https://gw.example.com/v1' }, env);
    const endpointGet = vi.fn(async () => {
      await storeModelChoice(db(), { provider: 'codex', model: null, endpointUrl: 'https://other.example.com/v1' }, env);
      return { status: 200 };
    });
    expect(
      await caught(
        changeProviderKey(db, 'endpoint', { key: ENDPOINT_KEY }, { canStore: true, env, endpointGet, lookupImpl: publicLookup }),
      ),
    ).toMatchObject({ status: 409 });
    expect(await readProviderKeyStatus(db, 'endpoint', env)).toMatchObject({ source: 'none' });
  });

  it('removes a stored key', async () => {
    await storeProviderKey(db(), 'gemini', GEMINI_KEY, env);
    await deleteProviderKey(db, 'gemini');
    expect(await readProviderKeyStatus(db, 'gemini', env)).toMatchObject({ source: 'none' });
    expect(h.told).toHaveBeenCalledOnce();
  });
});
