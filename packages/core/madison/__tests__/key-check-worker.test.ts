import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock('../repositories/secrets.repository', () => ({ findSecret: async () => null, putSecret: h.put, deleteSecret: vi.fn() }));
vi.mock('../services/agent-client', () => ({ readAgentProvider: vi.fn(), tellAgentModelChoiceChanged: async () => true }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { logger } from '@madison/core/logger';
import { leaksIn } from '@madison/errors/leaks';
import { checkAnthropicKey } from '../setup/change-anthropic-key';
import { checkProviderKey } from '../setup/change-provider';
import { changeCloudKey, changeCloudModel } from '../setup/cloud-keys';

// In parts, so that the secret scan does not take a made-up key for a real one.
const KEYS = {
  anthropic: `${['sk', 'ant'].join('-')}-api03-made-up-key-0123456789-a1b2`,
  openai: ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123456789WXYZ'].join('-'),
  gemini: ['AI', 'za', 'Made_up-key-abcdefghijklmnop012345'].join(''),
};
const NAMES = ['anthropic', 'openai', 'gemini'] as const;
const env = { MADISON_MODE: 'cloud', MADISON_SECRET_KEY: 'ab'.repeat(32) };

/** The workspace's database for a key change: no key was checked in the last hour. */
const noChecksYet = () => {
  const tx = {
    execute: async () => ({ rows: [] }),
    select: () => ({ from: () => ({ where: async () => [{ found: 0 }] }) }),
    insert: () => ({ values: async () => undefined }),
  };
  return { ...tx, transaction: (run: (db: unknown) => Promise<unknown>) => run(tx) } as never;
};

const USER_KEY = `${['sk', 'ant'].join('-')}-usr-made-up-key-0123456789-a1b2`;

/** `fetch` as a Cloudflare Worker has it: it throws on `redirect: 'error'` before it asks anything, and follows a redirect by default. */
const workerFetch = (status: number) =>
  vi.fn(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (init?.redirect === 'error') throw new TypeError('Invalid redirect value. Use "follow" or "manual".');
    const redirected = status >= 300 && status < 400 && init?.redirect !== 'manual';
    // Each provider's own word for a key that it does not know.
    const wrong = { error: { code: 'invalid_api_key', details: [{ reason: 'API_KEY_INVALID' }] } };
    return new Response(status === 401 ? JSON.stringify(wrong) : null, {
      status: redirected ? 200 : status,
      headers: { location: 'https://elsewhere.example/' },
    });
  });
const check = (name: (typeof NAMES)[number], fetchImpl: typeof fetch) =>
  name === 'anthropic' ? checkAnthropicKey(KEYS.anthropic, { env, fetchImpl }) : checkProviderKey(name, KEYS[name], { env, fetchImpl });

beforeEach(() => vi.clearAllMocks());

describe.each(NAMES)('the check of a typed %s key in a Cloudflare Worker', (name) => {
  it('asks the provider, and does not follow a redirect', async () => {
    const fetchImpl = workerFetch(200);
    expect(await check(name, fetchImpl)).toBe('works');
    expect(fetchImpl.mock.calls.map(([, init]) => init?.redirect)).toEqual(['manual']);
    expect(await check(name, workerFetch(401))).toBe('refused');
  });

  it.each([301, 302, 303, 307, 308])('takes a %i for no clear answer, never for a key that works', async (status) => {
    expect(await check(name, workerFetch(status))).toBe('unclear');
    expect(await changeCloudKey(noChecksYet, name, { key: KEYS[name] }, { env, fetchImpl: workerFetch(status) })).toEqual({
      checked: false,
    });
  });

  it('saves no key that the provider refuses', async () => {
    await expect(changeCloudKey(noChecksYet, name, { key: KEYS[name] }, { env, fetchImpl: workerFetch(401) })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('does not accept this key'),
    });
    expect(h.put).not.toHaveBeenCalled();
  });
});

describe('an Anthropic key of any kind in the cloud', () => {
  const change = (key: string, status: number) =>
    changeCloudKey(noChecksYet, 'anthropic', { key }, { env, fetchImpl: workerFetch(status) });

  it('is saved, and not called checked, when it may not read the list of models', async () => {
    expect(await change(KEYS.anthropic, 403)).toEqual({ checked: false });
  });

  it('goes to Anthropic, which decides, and is saved when Anthropic takes it', async () => {
    expect(await change(USER_KEY, 200)).toEqual({ checked: true });
    expect(h.put).toHaveBeenCalledOnce();
    await expect(change(USER_KEY, 401)).rejects.toThrow(/does not accept this key/);
    expect(h.put).toHaveBeenCalledOnce();
  });

  it('is not saved on a 400 (a key for the whole organization), and the text gives the next step', async () => {
    expect(await checkAnthropicKey(USER_KEY, { env, fetchImpl: workerFetch(400) })).toBe('unusable');
    await expect(change(USER_KEY, 400)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/not saved.*make a key for one workspace/),
    });
    expect(h.put).not.toHaveBeenCalled();
  });

  it.each([429, 500, 529])('is saved, not checked, on a %i', async (status) => {
    expect(await change(USER_KEY, status)).toEqual({ checked: false });
    expect(h.put).toHaveBeenCalledOnce();
  });

  it.each([
    ['oat01', /subscription.*paste an API key/],
    ['admin01', /Admin API key, which cannot call Claude/],
  ])('refuses sk-ant-%s before it asks anything', async (kind, said) => {
    const fetchImpl = workerFetch(200);
    const key = `${['sk', 'ant'].join('-')}-${kind}-made-up-0123456789`;
    await expect(changeCloudKey(noChecksYet, 'anthropic', { key }, { env, fetchImpl })).rejects.toThrow(said);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it('says nothing about the settings of the hosted Madison when it cannot store a key or a choice', async () => {
  const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
  const noSecret = { ...env, MADISON_SECRET_KEY: '' };
  const db = noChecksYet;
  for (const change of [changeCloudKey(db, 'openai', { key: KEYS.openai }, { env: noSecret }), changeCloudModel(db, {}, noSecret)]) {
    const error = await change.then(
      () => new Error('no error'),
      (one: Error) => one,
    );
    expect(error.message).toMatch(/^Madison cannot store your (key|choice) right now\. .+ \(Error ID: [A-Z0-9]{8}\)$/);
    expect(leaksIn(error.message)).toEqual([]);
  }
  expect(log).toHaveBeenCalledWith(expect.stringContaining('MADISON_SECRET_KEY is not set'));
  log.mockRestore();
});
