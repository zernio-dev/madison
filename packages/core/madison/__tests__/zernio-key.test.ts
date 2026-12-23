import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: new Map<string, { sealed: string; last4: string }>(), find: vi.fn(), steps: [] as string[] }));
vi.mock('../repositories/secrets.repository', () => ({
  findSecret: h.find,
  putSecret: async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
    void h.rows.set(name, { sealed, last4 }),
  deleteSecret: async (_db: unknown, { name, about }: { name: string; about: unknown }) => {
    h.steps.push(`delete ${JSON.stringify(about)}`);
    h.rows.delete(name);
  },
}));
vi.mock('../zernio-login/lock', () => ({ takeLoginLock: async () => void h.steps.push('lock') }));
vi.mock('../zernio-login/known-workspace', () => ({ readKnownWorkspace: async () => void h.steps.push('look') }));

import { setZernioReads, zernioReads } from '../../ads/zernio-reads';
import { setStoredZernioKey, zernioApiKey } from '../../zernio-api/client';
import { seal, sealKeys, sealSecret, SealError, unseal } from '../secrets/seal';
import { loadZernioKey, readStoredZernioKey, removeZernioKey, storeZernioKey } from '../secrets/zernio-key';

const SECRET = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const KEY = 'sk_test_value_wxyz';
const db = () => ({ transaction: (run: (tx: object) => unknown) => run({}) }) as never;
const env = { MADISON_SECRET_KEY: SECRET };

beforeEach(() => {
  h.rows.clear();
  h.find.mockImplementation(async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null);
});
afterEach(() => {
  setStoredZernioKey(null);
  setZernioReads(undefined);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('looks at the key that goes and removes it under the lock of the login', async () => {
  await storeZernioKey(db(), KEY, env);
  const asked = { sealed: h.rows.get('zernio-api-key')!.sealed, zernioWorkspaceId: 'w-old' };
  h.steps.length = 0;
  await removeZernioKey(db(), env, asked);
  expect(h.steps).toEqual(['lock', 'look', 'delete {"zernioWorkspaceId":"w-old"}']);
  // Another key was saved after the question: what Zernio said was not about it.
  await storeZernioKey(db(), `${KEY}2`, env);
  h.steps.length = 0;
  await removeZernioKey(db(), env, asked);
  expect(h.steps).toEqual(['lock', 'look', 'delete {"zernioWorkspaceId":null}']);
});

describe('the seal', () => {
  const keys = sealKeys(env)!;
  it('opens again, and is another text each time', () => {
    const [a, b] = [seal(KEY, { keys, purpose: 'p' }), seal(KEY, { keys, purpose: 'p' })];
    expect(a).not.toBe(b);
    expect(a).not.toContain(KEY);
    expect([a, b].map((sealed) => unseal(sealed, { keys, purpose: 'p' }))).toEqual([KEY, KEY]);
  });
  it('does not open with another secret, for another purpose, or when it was changed', () => {
    const sealed = seal(KEY, { keys, purpose: 'p' });
    // v2: the form, the key id, the own key's iv, tag and sealed bytes, then the text's.
    const fields = sealed.split('.');
    expect(fields).toHaveLength(8);
    const [data, tag] = [fields[7]!, fields[6]!];
    const changed = Buffer.from(data, 'base64url');
    changed[0] ^= 1;
    const head = fields.slice(0, 6);
    for (const open of [
      () => unseal(sealed, { keys: sealKeys({ MADISON_SECRET_KEY: OTHER })!, purpose: 'p' }),
      () => unseal(sealed, { keys, purpose: 'q' }),
      () => unseal([...head, tag, changed.toString('base64url')].join('.'), { keys, purpose: 'p' }),
      () => unseal([...head, tag.slice(0, 6), data].join('.'), { keys, purpose: 'p' }),
      () => unseal('', { keys, purpose: 'p' }),
    ])
      expect(open).toThrow(SealError);
  });
  it('needs a secret of 64 hex characters, and does not repeat a wrong one', () => {
    expect(sealSecret({})).toBeNull();
    expect(sealSecret({ MADISON_SECRET_KEY: ' ' })).toBeNull();
    const error = (() => {
      try {
        sealSecret({ MADISON_SECRET_KEY: 'too-short-secret' });
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error).toBeInstanceOf(SealError);
    expect(error?.message).not.toContain('too-short-secret');
  });
});

describe('the stored Zernio key', () => {
  it('is sealed in the database, and only its last 4 characters are readable there', async () => {
    await storeZernioKey(db(), KEY, env);
    expect([...h.rows.values()][0].last4).toBe('wxyz');
    expect(JSON.stringify([...h.rows.values()])).not.toContain('sk_test');
    expect(await loadZernioKey(db, env)).toEqual({ source: 'stored', last4: 'wxyz', canStore: true });
    expect(zernioApiKey({})).toBe(KEY);
    expect(await readStoredZernioKey(db, env)).toBe(KEY);
  });
  it('a key in the settings wins, and the database is not asked', async () => {
    await storeZernioKey(db(), KEY, env);
    for (const name of ['ZERNIO_API_KEY', 'ZERNIO_STAFF_API_KEY']) {
      expect(await loadZernioKey(db, { ...env, [name]: 'from-env' })).toEqual({ source: 'env', last4: null, canStore: true });
      expect(await readStoredZernioKey(db, { ...env, [name]: 'from-env' })).toBeNull();
      expect(zernioApiKey({ [name]: 'from-env' })).toBe('from-env');
    }
    expect(h.find).not.toHaveBeenCalled();
  });
  it('does not open after the secret is lost or changed, and can be typed again', async () => {
    await storeZernioKey(db(), KEY, env);
    expect(await loadZernioKey(db, { MADISON_SECRET_KEY: OTHER })).toEqual({ source: 'unreadable', last4: 'wxyz', canStore: true });
    expect(zernioApiKey({})).toBeUndefined();
    expect(await loadZernioKey(db, {})).toEqual({ source: 'none', last4: null, canStore: false });
    await expect(storeZernioKey(db(), KEY, {})).rejects.toThrow(SealError);
    await storeZernioKey(db(), 'sk_new_1234', { MADISON_SECRET_KEY: OTHER });
    expect(await loadZernioKey(db, { MADISON_SECRET_KEY: OTHER })).toMatchObject({ source: 'stored', last4: '1234' });
  });
  it('a read that began before a change does not bring the old key back', async () => {
    await storeZernioKey(db(), 'sk_old_old_old_old', env);
    const old = h.rows.get('zernio-api-key')!;
    let answer = (_row: typeof old) => {};
    // The first look is for a Zernio login; there is none.
    h.find.mockImplementationOnce(async () => null);
    h.find.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const reading = loadZernioKey(db, env);
    await vi.waitFor(() => expect(h.find).toHaveBeenCalledTimes(2));
    await storeZernioKey(db(), KEY, env);
    answer(old);
    await reading;
    expect(zernioApiKey({})).toBe(KEY);
  });
  it('the web app reads Zernio with the new key after a person replaced it', () => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    vi.stubEnv('ZERNIO_STAFF_API_KEY', '');
    expect(() => zernioReads()).toThrow('ZERNIO_API_KEY');
    setStoredZernioKey('one');
    const first = zernioReads();
    expect(zernioReads()).toBe(first);
    setStoredZernioKey('two');
    expect(zernioReads()).not.toBe(first);
    setStoredZernioKey(null);
    expect(() => zernioReads()).toThrow('ZERNIO_API_KEY');
  });
});
