import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resealWorkspaceSecrets } from '../secrets/rotate-keys';
import { resealed, seal, sealKeys, SealError, unseal } from '../secrets/seal';

/** The name of an older key of a rotation, built here: a scan for keys reads a written name after a key's name as a value. */
const older = (n: number): string => `MADISON_SECRET_KEY_V${n}`;

// The key envelope: each secret has a key of its own, sealed with MADISON_SECRET_KEY; older keys (MADISON_SECRET_KEY_V<n>)
// open what they sealed until a rotation seals every own key again with the current one.

const [A, B, C] = ['ab12', 'cd34', 'ef56'].map((part) => part.repeat(16));
const KEY = 'sk_live_the_stored_key';
const P = 'acme/zernio-api-key';
const keysOf = (env: Record<string, string>) => sealKeys(env)!;

/** A seal of an earlier version: the text sealed straight with the secret, `v1.iv.tag.data`. */
function sealV1(text: string, secret: string, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv, { authTagLength: 16 }).setAAD(Buffer.from(purpose));
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}

describe('the envelope', () => {
  it("seals with a key of the secret's own, under MADISON_SECRET_KEY, and names that key by an id that is not the key", () => {
    const keys = keysOf({ MADISON_SECRET_KEY: A });
    const sealed = seal(KEY, { keys, purpose: P });
    const fields = sealed.split('.');
    expect(fields[0]).toBe('v2');
    expect(fields).toHaveLength(8);
    expect(fields[1]).toBe(keys.current.id);
    expect(sealed).not.toContain(KEY);
    expect(sealed.toLowerCase()).not.toContain(A.slice(0, 12));
    expect(unseal(sealed, { keys, purpose: P })).toBe(KEY);
    // Another own key each time.
    expect(seal(KEY, { keys, purpose: P }).split('.')[3]).not.toBe(fields[3]);
  });

  it('does not open for another purpose, with another key, or when a part was changed or moved from another row', () => {
    const keys = keysOf({ MADISON_SECRET_KEY: A });
    const sealed = seal(KEY, { keys, purpose: P });
    const other = seal('sk_live_other', { keys, purpose: 'bikes/zernio-api-key' }).split('.');
    const fields = sealed.split('.');
    const flip = (index: number) => {
      const bytes = Buffer.from(fields[index]!, 'base64url');
      bytes[0]! ^= 1;
      return fields.map((field, at) => (at === index ? bytes.toString('base64url') : field)).join('.');
    };
    for (const open of [
      () => unseal(sealed, { keys, purpose: 'bikes/zernio-api-key' }),
      () => unseal(sealed, { keys: keysOf({ MADISON_SECRET_KEY: B }), purpose: P }),
      () => unseal(flip(4), { keys, purpose: P }),
      () => unseal(flip(7), { keys, purpose: P }),
      // The own key of another workspace's row, with this row's sealed text, and the other way round.
      () => unseal([...other.slice(0, 5), ...fields.slice(5)].join('.'), { keys, purpose: P }),
      () => unseal([...fields.slice(0, 5), ...other.slice(5)].join('.'), { keys, purpose: P }),
      () => unseal(['v2', 'x'.repeat(12), ...fields.slice(2)].join('.'), { keys, purpose: P }),
      () => unseal('v3.a.b.c', { keys, purpose: P }),
    ])
      expect(open).toThrow(SealError);
  });

  it('opens the seals of earlier versions with MADISON_SECRET_KEY, as before', () => {
    const old = sealV1(KEY, A, P);
    expect(unseal(old, { keys: keysOf({ MADISON_SECRET_KEY: A }), purpose: P })).toBe(KEY);
    expect(() => unseal(old, { keys: keysOf({ MADISON_SECRET_KEY: B }), purpose: P })).toThrow(SealError);
    expect(() => unseal(old, { keys: keysOf({ MADISON_SECRET_KEY: A }), purpose: 'bikes/zernio-api-key' })).toThrow(SealError);
  });

  it('needs MADISON_SECRET_KEY, refuses one of the wrong form by its name only, and sets a wrong older key aside', () => {
    expect(sealKeys({})).toBeNull();
    expect(sealKeys({ [older(1)]: A })).toBeNull();
    const wrong = 'not-a-key-of-64-hex';
    let error: unknown;
    try {
      sealKeys({ MADISON_SECRET_KEY: wrong });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SealError);
    expect((error as Error).message).toContain('MADISON_SECRET_KEY');
    expect((error as Error).message).not.toContain(wrong);
    const keys = keysOf({ MADISON_SECRET_KEY: A, [older(3)]: wrong, [older(1)]: B });
    expect(keys.malformed).toEqual([older(3)]);
    expect(keys.older.map((key) => key.name)).toEqual([older(1)]);
    // Other names are no key of the rotation.
    expect(keysOf({ MADISON_SECRET_KEY: A, MADISON_SECRET_KEY_OLD: B, [older(0)]: B }).older).toEqual([]);
  });
});

describe('a rotation', () => {
  const before = { MADISON_SECRET_KEY: A };
  const during = { MADISON_SECRET_KEY: B, [older(1)]: A };
  const after = { MADISON_SECRET_KEY: B };

  it('opens with the older key until the own key is sealed again with the new one, and keeps the sealed text', () => {
    const sealed = seal(KEY, { keys: keysOf(before), purpose: P });
    expect(() => unseal(sealed, { keys: keysOf(after), purpose: P })).toThrow('a key that is not set');
    expect(unseal(sealed, { keys: keysOf(during), purpose: P })).toBe(KEY);
    const next = resealed(sealed, { keys: keysOf(during), purpose: P })!;
    expect(next.split('.')[1]).toBe(keysOf(after).current.id);
    expect(next.split('.').slice(5)).toEqual(sealed.split('.').slice(5));
    expect(unseal(next, { keys: keysOf(after), purpose: P })).toBe(KEY);
    expect(resealed(next, { keys: keysOf(after), purpose: P })).toBeNull();
    // The new seal is no longer open to the older key alone.
    expect(() => unseal(next, { keys: keysOf(before), purpose: P })).toThrow(SealError);
  });

  it('turns a seal of an earlier version into the envelope, also when it was made with the older key', () => {
    const old = sealV1(KEY, A, P);
    expect(unseal(old, { keys: keysOf(during), purpose: P })).toBe(KEY);
    const next = resealed(old, { keys: keysOf(during), purpose: P })!;
    expect(next.startsWith(`v2.${keysOf(after).current.id}.`)).toBe(true);
    expect(unseal(next, { keys: keysOf(after), purpose: P })).toBe(KEY);
  });

  it("opens with any older key by the seal's key id, whatever its number", () => {
    const sealed = seal(KEY, { keys: keysOf({ MADISON_SECRET_KEY: A }), purpose: P });
    const keys = keysOf({ MADISON_SECRET_KEY: C, [older(2)]: B, [older(10)]: A });
    expect(keys.older.map((key) => key.name)).toEqual([older(2), older(10)]);
    expect(unseal(sealed, { keys, purpose: P })).toBe(KEY);
  });
});

describe('resealWorkspaceSecrets', () => {
  /** A workspace's rows, as row-level security shows them; updates land when their row still holds what was read. */
  /** `missed`: the updates (by their order) whose row someone else changed first: they change no row. */
  function fakeDb(rows: { name: string; sealed: string }[], missed: number[] = []) {
    const updates: { sealed: string }[] = [];
    let tried = 0;
    const db = {
      select: () => ({ from: () => ({ where: () => ({ orderBy: async () => rows.map((row) => ({ ...row })) }) }) }),
      update: () => ({
        set: (values: { sealed: string }) => ({
          where: () => ({
            returning: async () => {
              if (missed.includes(tried++)) return [];
              updates.push(values);
              return [{ name: 'changed' }];
            },
          }),
        }),
      }),
    };
    return { db: db as never, updates };
  }

  it('seals again what the older key sealed, leaves the current ones, and lists by name those that do not open', async () => {
    const at = (name: string) => `acme/${name}`;
    const rows = [
      { name: 'anthropic-api-key', sealed: seal('sk-ant', { keys: keysOf(before()), purpose: at('anthropic-api-key') }) },
      { name: 'openai-api-key', sealed: seal('sk-openai', { keys: keysOf(after()), purpose: at('openai-api-key') }) },
      { name: 'zernio-api-key', sealed: sealV1(KEY, A, at('zernio-api-key')) },
      { name: 'model-choice', sealed: seal('{}', { keys: keysOf({ MADISON_SECRET_KEY: C }), purpose: at('model-choice') }) },
      // The row of scripts/new-owner is not sealed, so it is not in the report.
      { name: 'zernio-owner-open', sealed: 'open' },
    ];
    const dry = fakeDb(rows);
    const planned = await resealWorkspaceSecrets(dry.db, 'acme', during(), { dryRun: true });
    expect(planned).toEqual({
      workspaceId: 'acme',
      resealed: ['anthropic-api-key', 'zernio-api-key'],
      current: ['openai-api-key'],
      unreadable: ['model-choice'],
      changed: [],
    });
    expect(dry.updates).toEqual([]);

    const live = fakeDb(rows);
    expect(await resealWorkspaceSecrets(live.db, 'acme', during())).toEqual(planned);
    expect(live.updates).toHaveLength(2);
    const opened = live.updates.map(({ sealed }, index) =>
      unseal(sealed, { keys: keysOf(after()), purpose: at(planned.resealed[index]!) }),
    );
    expect(opened).toEqual(['sk-ant', KEY]);
    // The seal is for its workspace: the same rows read for another workspace do not open.
    const elsewhere = await resealWorkspaceSecrets(fakeDb(rows).db, 'bikes', during(), { dryRun: true });
    expect(elsewhere.unreadable).toEqual(rows.map((row) => row.name).filter((name) => name !== 'zernio-owner-open'));
  });

  it('lists a row that changed between the read and the write, and never counts it as sealed again', async () => {
    const rows = ['anthropic-api-key', 'zernio-api-key'].map((name) => ({
      name,
      sealed: seal('sk', { keys: keysOf(before()), purpose: `acme/${name}` }),
    }));
    const live = fakeDb(rows, [0]);
    expect(await resealWorkspaceSecrets(live.db, 'acme', during())).toEqual({
      workspaceId: 'acme',
      resealed: ['zernio-api-key'],
      current: [],
      unreadable: [],
      changed: ['anthropic-api-key'],
    });
    expect(live.updates).toHaveLength(1);
  });

  it('opens with the good keys when an older key is malformed, and refuses to rotate then, naming it only', async () => {
    const wrong = 'not-hex';
    const keys = keysOf({ MADISON_SECRET_KEY: A, [older(2)]: wrong });
    expect(keys.malformed).toEqual([older(2)]);
    expect(unseal(seal(KEY, { keys, purpose: P }), { keys, purpose: P })).toBe(KEY);
    const refused = resealWorkspaceSecrets(fakeDb([]).db, 'acme', { MADISON_SECRET_KEY: A, [older(2)]: wrong });
    await expect(refused).rejects.toThrow(`${older(2)} must be 64 characters`);
    await expect(refused).rejects.not.toThrow(wrong);
  });

  it('refuses to run without MADISON_SECRET_KEY', async () => {
    await expect(resealWorkspaceSecrets(fakeDb([]).db, 'acme', { [older(1)]: A })).rejects.toThrow('a rotation needs MADISON_SECRET_KEY');
  });

  function before() {
    return { MADISON_SECRET_KEY: A };
  }
  function during() {
    return { MADISON_SECRET_KEY: B, [older(1)]: A };
  }
  function after() {
    return { MADISON_SECRET_KEY: B };
  }
});
