import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * The stored keys, sealed with AES-256-GCM: a sealed text that somebody changed, or opens with another key, gives an error
 * and never other text. The same in a self-hosted install and in a hosted Madison with many workspaces.
 *
 * - `MADISON_SECRET_KEY` is the current key: every new seal uses it.
 * - `MADISON_SECRET_KEY_V1`, `_V2`... are older keys, set only during a rotation: they open what they sealed, and seal
 *   nothing. The number is only a name; each seal records which key made it (its key id, below).
 *
 * Two forms:
 * - `v2`, the envelope: each secret has a key of its own (32 random bytes) that seals it, and that key is sealed with
 *   `MADISON_SECRET_KEY`. The seal holds the key id of the key that sealed it: a short HMAC of that key, which says
 *   nothing of it. A rotation (`rotate-keys.ts`) seals each secret's own key again with the current key; the secret's
 *   sealed text stays.
 * - `v1`, which earlier versions made: the secret sealed straight with `MADISON_SECRET_KEY`, and no key id. It still
 *   opens, with the current key or an older one, and a rotation turns it into `v2`.
 *
 * `purpose` (the workspace and the row) is part of each seal: a text sealed for one purpose does not open for another, so
 * rows cannot be swapped, between workspaces either.
 */
const CIPHER = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HEX_KEY = /^[0-9a-f]{64}$/i;
const CURRENT = 'MADISON_SECRET_KEY';
const OLDER = /^MADISON_SECRET_KEY_V([1-9][0-9]{0,3})$/;
const KEY_ID = /^[A-Za-z0-9_-]{12}$/;

/** Never says what a key or the sealed text is. */
export class SealError extends Error {}

interface NamedKey {
  /** The setting's name, for messages. Never its value. */
  readonly name: string;
  readonly id: string;
  readonly key: Buffer;
}

/** The keys that seal and open the stored secrets: from `sealKeys`. */
export interface SealKeys {
  readonly current: NamedKey;
  /** `MADISON_SECRET_KEY_V<n>`, by name: they open, and never seal. */
  readonly older: readonly NamedKey[];
  /**
   * The names of the older keys that are set but not of the right form. They open nothing; the rest works on, and a
   * rotation refuses to run while one is there (`rotate-keys.ts`).
   */
  readonly malformed: readonly string[];
}

type Env = Record<string, string | undefined>;

const hexKey = (name: string, value: string): Buffer => {
  if (!HEX_KEY.test(value)) throw new SealError(`${name} must be 64 characters, 0-9 and a-f: make one with \`openssl rand -hex 32\``);
  return Buffer.from(value, 'hex');
};

/** The key id: 9 bytes of an HMAC of the key, base64url. It names the key and opens nothing. */
const keyId = (key: Buffer): string =>
  createHmac('sha256', key).update('madison-seal-key-id').digest().subarray(0, 9).toString('base64url');

const named = (name: string, key: Buffer): NamedKey => ({ name, id: keyId(key), key });

/**
 * The current key, `MADISON_SECRET_KEY`: 64 hex characters, which the first set-up writes in `.env`. Null when it is not
 * set. It is not in the database, so a copy of the database opens nothing.
 */
export function sealSecret(env: Env): Buffer | null {
  const value = env[CURRENT]?.trim();
  return value ? hexKey(CURRENT, value) : null;
}

/**
 * The keys of the settings, or null when `MADISON_SECRET_KEY` is not set: then nothing is stored, and nothing opens.
 * A `MADISON_SECRET_KEY` of the wrong form throws, and names the setting. An older key of the wrong form is set aside by
 * name (`malformed`), so it cannot turn off every stored key.
 */
export function sealKeys(env: Env): SealKeys | null {
  const current = sealSecret(env);
  if (!current) return null;
  const older: NamedKey[] = [];
  const malformed: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!OLDER.test(name) || !value?.trim()) continue;
    if (HEX_KEY.test(value.trim())) older.push(named(name, Buffer.from(value.trim(), 'hex')));
    else malformed.push(name);
  }
  const byNumber = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  older.sort((a, b) => byNumber(a.name, b.name));
  return { current: named(CURRENT, current), older, malformed: malformed.sort(byNumber) };
}

const b64 = (bytes: Buffer) => bytes.toString('base64url');

function encrypt(data: Buffer, key: Buffer, aad: string): Buffer[] {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(aad));
  const sealed = Buffer.concat([cipher.update(data), cipher.final()]);
  return [iv, cipher.getAuthTag(), sealed];
}

/** The opened bytes, or null when they do not open with this key. */
function decrypt([iv, tag, data]: Buffer[], key: Buffer, aad: string): Buffer | null {
  try {
    const decipher = createDecipheriv(CIPHER, key, iv!, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(aad)).setAuthTag(tag!);
    return Buffer.concat([decipher.update(data!), decipher.final()]);
  } catch {
    return null;
  }
}

/** A secret's own key is sealed for that secret's purpose and that key id: it opens for nothing else. */
const wrapAad = (id: string, purpose: string) => `madison-own-key:${id}:${purpose}`;

const wrapped = (ownKey: Buffer, by: NamedKey, purpose: string): string[] => [
  by.id,
  ...encrypt(ownKey, by.key, wrapAad(by.id, purpose)).map(b64),
];

/** Seals `text` for `purpose` with a key of its own, sealed with `MADISON_SECRET_KEY`. */
export function seal(text: string, { keys, purpose }: { keys: SealKeys; purpose: string }): string {
  const ownKey = randomBytes(KEY_BYTES);
  const sealed = encrypt(Buffer.from(text, 'utf8'), ownKey, purpose).map(b64);
  return ['v2', ...wrapped(ownKey, keys.current, purpose), ...sealed].join('.');
}

type Parsed = { form: 'v1'; parts: Buffer[] } | { form: 'v2'; id: string; wrap: Buffer[]; parts: Buffer[] };

function parse(sealed: string): Parsed {
  const fields = sealed.split('.');
  const bytes = (list: string[]) => list.map((part) => Buffer.from(part, 'base64url'));
  const fits = ([iv, tag]: Buffer[]) => iv?.length === IV_BYTES && tag?.length === TAG_BYTES;
  if (fields[0] === 'v1' && fields.length === 4) {
    const parts = bytes(fields.slice(1));
    if (fits(parts)) return { form: 'v1', parts };
  }
  if (fields[0] === 'v2' && fields.length === 8 && KEY_ID.test(fields[1]!)) {
    const [wrap, parts] = [bytes(fields.slice(2, 5)), bytes(fields.slice(5))];
    if (fits(wrap) && fits(parts)) return { form: 'v2', id: fields[1]!, wrap, parts };
  }
  throw new SealError('the stored key has an unknown form');
}

const allKeys = (keys: SealKeys) => [keys.current, ...keys.older];

/** The own key of a `v2` secret, opened with the key its id names. */
function ownKeyOf(parsed: Extract<Parsed, { form: 'v2' }>, keys: SealKeys, purpose: string): Buffer {
  const by = allKeys(keys).find((key) => key.id === parsed.id);
  if (!by)
    throw new SealError('the stored key was sealed with a key that is not set: neither MADISON_SECRET_KEY nor a MADISON_SECRET_KEY_V<n>');
  const own = decrypt(parsed.wrap, by.key, wrapAad(parsed.id, purpose));
  if (!own || own.length !== KEY_BYTES)
    throw new SealError(`the stored key does not open with ${by.name}: it was changed, or it is of another row`);
  return own;
}

/** A `v1` seal has no key id: the current key, then each older one. */
function openV1(parts: Buffer[], keys: SealKeys, purpose: string): string {
  for (const { key } of allKeys(keys)) {
    const text = decrypt(parts, key, purpose);
    if (text) return text.toString('utf8');
  }
  throw new SealError('the stored key does not open with this MADISON_SECRET_KEY');
}

export function unseal(sealed: string, { keys, purpose }: { keys: SealKeys; purpose: string }): string {
  const parsed = parse(sealed);
  if (parsed.form === 'v1') return openV1(parsed.parts, keys, purpose);
  const text = decrypt(parsed.parts, ownKeyOf(parsed, keys, purpose), purpose);
  if (!text) throw new SealError('the stored key does not open: it was changed, or it is of another row');
  return text.toString('utf8');
}

/**
 * The same secret sealed with `MADISON_SECRET_KEY`, or null when it already is. A `v2` seal keeps its sealed text: only
 * its own key is sealed again. A `v1` seal is opened and sealed anew. Throws when the seal does not open with the keys set.
 */
export function resealed(sealed: string, { keys, purpose }: { keys: SealKeys; purpose: string }): string | null {
  const parsed = parse(sealed);
  if (parsed.form === 'v1') return seal(openV1(parsed.parts, keys, purpose), { keys, purpose });
  // Opened in both cases, so a rotation calls current only what opens.
  const ownKey = ownKeyOf(parsed, keys, purpose);
  if (parsed.id === keys.current.id) return null;
  return ['v2', ...wrapped(ownKey, keys.current, purpose), ...parsed.parts.map(b64)].join('.');
}

/** The names of the older keys that are set: for the rotation's report. Never their values. */
export const olderKeyNames = (keys: SealKeys): string[] => keys.older.map((key) => key.name);
