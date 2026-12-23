import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The rows by workspace and name, as madison_secrets keys them.
const h = vi.hoisted(() => ({ rows: new Map<string, { sealed: string; last4: string }>() }));
vi.mock('../repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { workspaceId, name }: { workspaceId: string; name: string }) =>
    h.rows.get(`${workspaceId}|${name}`) ?? null,
  putSecret: async (_db: unknown, row: { workspaceId: string; name: string; sealed: string; last4: string }) =>
    void h.rows.set(`${row.workspaceId}|${row.name}`, { sealed: row.sealed, last4: row.last4 }),
  deleteSecret: async () => undefined,
}));
vi.mock('../services/agent-client', () => ({ readAgentProvider: vi.fn(), tellAgentModelChoiceChanged: vi.fn() }));

import { setStoredZernioKey } from '../../zernio-api/client';
import { activeWorkspaceId } from '../active-workspace';
import { storeAnthropicKey } from '../secrets/anthropic-key';
import { storeProviderKey } from '../secrets/provider-key';
import { seal, sealKeys } from '../secrets/seal';
import { readWorkspaceKey, type WorkspaceKeyName } from '../secrets/workspace-key';
import { storeZernioKey } from '../secrets/zernio-key';

const SECRET = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const settings = { MADISON_SECRET_KEY: SECRET };
const db = {} as never;
// In parts, so that the secret scan does not take a made-up key for a real one.
const ANTHROPIC = ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnop0123'].join('-');
const OPENAI = ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123456789WXYZ'].join('-');
const GEMINI = ['AI', 'za', 'Made_up-key-abcdefghijklmnop012345'].join('');
const ZERNIO = 'sk_test_value_wxyz';

beforeEach(() => h.rows.clear());
afterEach(() => setStoredZernioKey(null));

describe('readWorkspaceKey', () => {
  it('reads back each key as the settings store it: the same rows and seals', async () => {
    await storeAnthropicKey(db, ANTHROPIC, settings);
    await storeProviderKey(db, 'openai', OPENAI, settings);
    await storeProviderKey(db, 'gemini', GEMINI, settings);
    await storeZernioKey(db, ZERNIO, settings);
    const id = activeWorkspaceId();
    expect(await readWorkspaceKey(db, id, 'anthropic-api-key', settings)).toBe(ANTHROPIC);
    expect(await readWorkspaceKey(db, id, 'openai-api-key', settings)).toBe(OPENAI);
    expect(await readWorkspaceKey(db, id, 'gemini-api-key', settings)).toBe(GEMINI);
    expect(await readWorkspaceKey(db, id, 'zernio-api-key', settings)).toBe(ZERNIO);
  });

  it("gives null for a row of workspace A copied as it is into workspace B, and A's own row opens", async () => {
    const keys = sealKeys(settings)!;
    const sealedForA = seal(OPENAI, { keys, purpose: 'ws-a/openai-api-key' });
    h.rows.set('ws-a|openai-api-key', { sealed: sealedForA, last4: 'WXYZ' });
    h.rows.set('ws-b|openai-api-key', { sealed: sealedForA, last4: 'WXYZ' });
    expect(await readWorkspaceKey(db, 'ws-a', 'openai-api-key', settings)).toBe(OPENAI);
    expect(await readWorkspaceKey(db, 'ws-b', 'openai-api-key', settings)).toBeNull();
    // A row sealed for another name of the same workspace does not open either.
    h.rows.set('ws-a|gemini-api-key', { sealed: sealedForA, last4: 'WXYZ' });
    expect(await readWorkspaceKey(db, 'ws-a', 'gemini-api-key', settings)).toBeNull();
  });

  it('gives null with no row, with no or another MADISON_SECRET_KEY, and for a changed text', async () => {
    expect(await readWorkspaceKey(db, 'ws-a', 'anthropic-api-key', settings)).toBeNull();
    const sealed = seal(ANTHROPIC, { keys: sealKeys(settings)!, purpose: 'ws-a/anthropic-api-key' });
    h.rows.set('ws-a|anthropic-api-key', { sealed, last4: '0123' });
    expect(await readWorkspaceKey(db, 'ws-a', 'anthropic-api-key', {})).toBeNull();
    expect(await readWorkspaceKey(db, 'ws-a', 'anthropic-api-key', { MADISON_SECRET_KEY: OTHER })).toBeNull();
    expect(await readWorkspaceKey(db, 'ws-a', 'anthropic-api-key', { MADISON_SECRET_KEY: 'not-hex' })).toBeNull();
    const changed = `${sealed.slice(0, -6)}${sealed.slice(-6) === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA'}`;
    h.rows.set('ws-a|anthropic-api-key', { sealed: changed, last4: '0123' });
    expect(await readWorkspaceKey(db, 'ws-a', 'anthropic-api-key', settings)).toBeNull();
  });

  it('says why a key that should open gave null, with no value: a lost secret is not taken for no key', async () => {
    const heard: string[] = [];
    const note = (why: string) => heard.push(why);
    const sealed = seal(GEMINI, { keys: sealKeys(settings)!, purpose: 'ws-a/gemini-api-key' });
    h.rows.set('ws-a|gemini-api-key', { sealed, last4: '2345' });
    expect(await readWorkspaceKey(db, 'ws-a', 'gemini-api-key', {}, note)).toBeNull();
    expect(await readWorkspaceKey(db, 'ws-a', 'gemini-api-key', { MADISON_SECRET_KEY: 'not-hex' }, note)).toBeNull();
    expect(await readWorkspaceKey(db, 'ws-a', 'gemini-api-key', { MADISON_SECRET_KEY: OTHER }, note)).toBeNull();
    expect(await readWorkspaceKey(db, 'ws-b', 'gemini-api-key', settings, note)).toBeNull();
    expect(heard).toEqual(['no MADISON_SECRET_KEY', 'MADISON_SECRET_KEY is not valid', 'the row does not open']);
    expect(heard.join(' ')).not.toContain(GEMINI);
  });

  it('reads only the four key rows: no other row of the table', async () => {
    const keys = sealKeys(settings)!;
    h.rows.set('ws-a|model-choice', { sealed: seal('{}', { keys, purpose: 'ws-a/model-choice' }), last4: '' });
    for (const name of ['model-choice', 'model-endpoint-key', 'x'])
      await expect(readWorkspaceKey(db, 'ws-a', name as WorkspaceKeyName, settings)).rejects.toThrow('not a workspace key name');
  });
});
