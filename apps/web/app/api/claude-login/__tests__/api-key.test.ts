import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  rows: new Map<string, { sealed: string; last4: string }>(),
  put: vi.fn(),
  remove: vi.fn(),
  tellAgent: vi.fn(),
  readAgentLogin: vi.fn(),
  checkLogin: vi.fn(),
  log: vi.fn(),
  anthropic: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null,
  putSecret: h.put,
  deleteSecret: h.remove,
}));
vi.mock('@madison/core/madison/services/agent-client', () => ({
  tellAgentAnthropicKeyChanged: h.tellAgent,
  readAgentLogin: h.readAgentLogin,
  checkAgentLogin: h.checkLogin,
}));
// The real services, without the rest of the index.
vi.mock('@madison/core/madison', async () => ({
  ...(await import('@madison/core/madison/secrets/anthropic-key')),
  ...(await import('@madison/core/madison/setup/change-anthropic-key')),
}));

import { GET as FOR_AGENT } from '../../internal/madison/anthropic-key/route';
import * as keyRoute from '../api-key/route';

const { GET, PUT, DELETE } = keyRoute;

// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const KEY = `${PREFIX}-api03-typed-by-a-person-abcdefghijklmnop-wxyz`;
const CALLBACK = 'callback-token-of-the-agent-service';
const SITE = 'http://127.0.0.1:3000';
const request = (method: string, { body = { key: KEY }, origin = SITE }: { body?: unknown; origin?: string } = {}) =>
  new Request(`${SITE}/api/claude-login/api-key`, {
    method,
    headers: { host: '127.0.0.1:3000', origin },
    body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body),
  });
const forAgent = (token = CALLBACK) =>
  FOR_AGENT(new Request('http://web:3000/api/internal/madison/anthropic-key', { headers: { authorization: `Bearer ${token}` } }));
const login = (loginSource: 'settings' | 'app' | null) => ({ state: 'needed', setup: 'docker', kind: null, setting: null, loginSource });

beforeEach(() => {
  vi.resetAllMocks();
  h.rows.clear();
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', CALLBACK);
  vi.stubEnv('MADISON_ANTHROPIC_URL', 'http://anthropic.test');
  vi.stubGlobal('fetch', h.anthropic);
  h.anthropic.mockResolvedValue(new Response('{"data":[]}', { status: 200 }));
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.tellAgent.mockResolvedValue(true);
  h.checkLogin.mockResolvedValue(null);
  h.readAgentLogin.mockResolvedValue(login(null));
  h.put.mockImplementation(
    async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
      void h.rows.set(name, { sealed, last4 }),
  );
  h.remove.mockImplementation(async (_db: unknown, { name }: { name: string }) => void h.rows.delete(name));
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the Anthropic API key that the owner pastes', () => {
  it('is checked with Anthropic for free, stored sealed, told to the agent service, and never in an answer; only the last 4 show', async () => {
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({ key: { source: 'stored', last4: 'wxyz', canStore: true, inSettings: false }, checked: true });
    expect(JSON.stringify([...h.rows.values()])).not.toContain(KEY);
    expect(h.tellAgent).toHaveBeenCalledOnce();
    // The agent then looks at its login, so the page's next look shows the new state.
    expect(h.checkLogin).toHaveBeenCalledOnce();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    // One call that costs nothing: the list of models, with the key in its header only.
    expect(h.anthropic).toHaveBeenCalledOnce();
    const [url, init] = h.anthropic.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('http://anthropic.test/v1/models?limit=1');
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(KEY);
  });

  it('is given to the agent service, with its callback token, and to nobody else', async () => {
    await PUT(request('PUT'));
    expect(await (await forAgent()).json()).toEqual({ key: KEY });
    for (const wrong of ['', 'another', `${CALLBACK}x`]) expect((await forAgent(wrong)).status).toBe(401);
    // The owner's own routes never give it back.
    expect(await (await GET()).text()).not.toContain(KEY);
  });

  it('is null for the agent service when there is none, and the route does not exist on a hosted install', async () => {
    expect(await (await forAgent()).json()).toEqual({ key: null });
    vi.stubEnv('MADISON_AUTH', 'zernio');
    const none = await forAgent();
    expect(none.status).toBe(404);
    // The agent service reads these words: with any others it would ask again every 5 seconds.
    expect(await none.text()).toContain('stores no key');
  });

  it('is replaced by a new one, and removed: the agent service learns both', async () => {
    await PUT(request('PUT'));
    await PUT(request('PUT', { body: { key: `${PREFIX}-api03-second-key-abcdefghijklmnopqrstu-9999` } }));
    expect((await (await GET()).json()).key).toEqual({ source: 'stored', last4: '9999', canStore: true, inSettings: false });
    const removed = await DELETE(request('DELETE'));
    expect(removed.status).toBe(200);
    expect((await removed.json()).key).toEqual({ source: 'none', last4: null, canStore: true, inSettings: false });
    expect(await (await forAgent()).json()).toEqual({ key: null });
    expect(h.tellAgent).toHaveBeenCalledTimes(3);
  });

  it('is refused when Anthropic says it is wrong, and nothing is stored', async () => {
    h.anthropic.mockResolvedValue(new Response(`{"error":{"message":"invalid x-api-key ${KEY}"}}`, { status: 401 }));
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toMatch(/Anthropic does not accept this key/);
    expect(text).not.toContain(KEY);
    expect(h.rows.size).toBe(0);
    expect(h.tellAgent).not.toHaveBeenCalled();
  });

  it('of another kind than sk-ant-api is checked and stored too', async () => {
    const key = `${PREFIX}-usr-typed-by-a-person-abcdefghijklmnop-u5r1`;
    expect((await PUT(request('PUT', { body: { key } }))).status).toBe(200);
    expect(await (await forAgent()).json()).toEqual({ key });
  });

  it('is not stored on a 400 of Anthropic (a key for the whole organization), and the text gives the next step', async () => {
    h.anthropic.mockResolvedValue(
      new Response(`{"error":{"message":"This API key is not scoped to a workspace ${KEY}"}}`, { status: 400 }),
    );
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toMatch(/not saved.*make a key for one workspace/);
    expect(text).not.toContain(KEY);
    expect(h.rows.size).toBe(0);
    expect(h.tellAgent).not.toHaveBeenCalled();
  });

  it.each([
    ['no network', () => Promise.reject(new Error('fetch failed'))],
    ['a limit', () => Promise.resolve(new Response('', { status: 429 }))],
    ['a fault of Anthropic', () => Promise.resolve(new Response('', { status: 529 }))],
  ])('is stored, not checked, with %s: the first use shows whether it works', async (_name, answer) => {
    h.anthropic.mockImplementation(answer);
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(200);
    expect((await response.json()).checked).toBe(false);
    expect(h.rows.size).toBe(1);
  });

  it('is stored even when the agent service does not answer: it asks again by itself', async () => {
    h.tellAgent.mockRejectedValue(new Error('down'));
    h.readAgentLogin.mockRejectedValue(new Error('down'));
    expect((await PUT(request('PUT'))).status).toBe(200);
    expect(h.rows.size).toBe(1);
  });

  it.each([
    ['the token of a subscription', { key: `${PREFIX}-oat01-this-is-a-token-not-an-api-key-0123456789` }, /token of a Claude subscription/],
    ['an Admin key', { key: `${PREFIX}-admin01-this-is-an-admin-key-0123456789` }, /Admin API key, which cannot call Claude/],
    ['a key with a space in it', { key: `${PREFIX}-api03-has a space-0123456789abcdef` }, /not an Anthropic API key/],
    ['a key with a line break', { key: `${PREFIX}-api03-first-part-0123456789abcdef\nsecond-part` }, /not an Anthropic API key/],
    ['one that is too short', { key: `${PREFIX}-api03` }, /not an Anthropic API key/],
    ['no key', {}, /not an Anthropic API key/],
    ['a number', { key: 5 }, /not an Anthropic API key/],
    ['another field next to it', { key: KEY, more: 1 }, /not an Anthropic API key/],
  ])('refuses %s, with a text that does not repeat it, and asks nobody', async (_name, body, said) => {
    const response = await PUT(request('PUT', { body }));
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toMatch(said);
    const typed = (body as { key?: unknown }).key;
    if (typeof typed === 'string') expect(text).not.toContain(typed);
    expect(h.rows.size).toBe(0);
    expect(h.anthropic).not.toHaveBeenCalled();
    expect(h.tellAgent).not.toHaveBeenCalled();
  });

  it('is refused when the agent has a Claude login in .env, which wins; the page learns it', async () => {
    h.readAgentLogin.mockResolvedValue({ ...login('settings'), state: 'ok', kind: 'token', setting: 'CLAUDE_CODE_OAUTH_TOKEN' });
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(409);
    expect(await response.text()).toMatch(/a Claude login of its own \(in \.env/);
    expect(h.rows.size).toBe(0);
    expect(h.anthropic).not.toHaveBeenCalled();
    expect((await (await GET()).json()).key).toEqual({ source: 'none', last4: null, canStore: true, inSettings: true });
  });

  it('is refused when Claude Code has a login of its own (claude auth login, a settings script, a cloud provider)', async () => {
    for (const [kind, setup] of [
      ['login', 'computer'],
      ['other', 'docker'],
      ['cloud', 'docker'],
      ['token', 'docker'],
    ] as const) {
      h.readAgentLogin.mockResolvedValue({ ...login(null), state: 'ok', kind, setup });
      expect((await PUT(request('PUT'))).status).toBe(409);
    }
    expect(h.rows.size).toBe(0);
    // In Docker, the login of `scripts/setup --claude-login` is Madison's alone: a key can take its place, also when it has ended.
    for (const state of ['needed', 'ok'] as const) {
      h.readAgentLogin.mockResolvedValue({ ...login(null), state, kind: 'login', setup: 'docker' });
      expect((await (await GET()).json()).key.inSettings).toBe(false);
      expect((await PUT(request('PUT'))).status).toBe(200);
      h.rows.clear();
    }
    // An API key that is not in the agent's settings (an old report just after Remove): the page shows the field, and the key is taken.
    h.readAgentLogin.mockResolvedValue({ ...login(null), state: 'unknown', kind: 'api_key' });
    expect((await PUT(request('PUT'))).status).toBe(200);
    h.rows.clear();
    // A key typed here is the agent's login: it can be replaced.
    h.readAgentLogin.mockResolvedValue({ ...login('app'), state: 'ok', kind: 'api_key', setting: 'ANTHROPIC_API_KEY' });
    expect((await PUT(request('PUT'))).status).toBe(200);
  });

  it('can still be removed when .env wins, so that no old key waits behind it', async () => {
    await PUT(request('PUT'));
    h.readAgentLogin.mockResolvedValue(login('settings'));
    expect((await DELETE(request('DELETE'))).status).toBe(200);
    expect(h.rows.size).toBe(0);
  });

  it('is refused with no MADISON_SECRET_KEY, and the page says that it cannot store', async () => {
    vi.stubEnv('MADISON_SECRET_KEY', '');
    expect((await PUT(request('PUT'))).status).toBe(503);
    expect((await (await GET()).json()).key).toEqual({ source: 'none', last4: null, canStore: false, inSettings: false });
  });

  it('says "unreadable" for a key sealed with another secret, and gives the agent service none', async () => {
    await PUT(request('PUT'));
    vi.stubEnv('MADISON_SECRET_KEY', 'cd'.repeat(32));
    expect((await (await GET()).json()).key).toEqual({ source: 'unreadable', last4: 'wxyz', canStore: true, inSettings: false });
    expect(await (await forAgent()).json()).toEqual({ key: null });
  });

  it('is refused for a request from another site, and from nobody who is signed in', async () => {
    expect((await PUT(request('PUT', { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await DELETE(request('DELETE', { origin: 'https://evil.example' }))).status).toBe(403);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Sign in first' }));
    expect((await PUT(request('PUT'))).status).toBe(401);
    expect((await DELETE(request('DELETE'))).status).toBe(401);
    expect((await GET()).status).toBe(401);
    expect(h.rows.size).toBe(0);
    expect(h.anthropic).not.toHaveBeenCalled();
  });

  it('has no routes on a hosted install', async () => {
    vi.stubEnv('MADISON_AUTH', 'zernio');
    expect((await PUT(request('PUT'))).status).toBe(404);
    expect((await DELETE(request('DELETE'))).status).toBe(404);
    expect((await GET()).status).toBe(404);
    expect(h.rows.size).toBe(0);
  });

  it('is not in the log when the database fails, and the answer names no value', async () => {
    h.put.mockRejectedValue(new Error(`insert into madison_secrets values ('${KEY}')`));
    const response = await PUT(request('PUT'));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(KEY);
  });
});
