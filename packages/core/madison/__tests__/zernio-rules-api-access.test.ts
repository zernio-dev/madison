import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceDeletedError } from '../../db/workspace-deleted';
import { setStoredZernioKey } from '../../zernio-api';
import { WORKSPACE_STORE } from '../workspace-context';
import { whyReadOnly, zernioRulesApi } from '../user-rules/zernio-rules-api';

const h = vi.hoisted(() => ({ workspaceId: null as string | null, refuse: vi.fn() }));
vi.mock('../../db/client', () => ({ currentWorkspaceId: () => h.workspaceId, getDb: () => 'db' }));
vi.mock('../workspace-exit/refuse-deleted', () => ({ refuseDeleted: h.refuse }));

const fetchMock = vi.fn();
const open = { access: { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [] } };
const readOnly = { access: { readOnly: true, readOnlyResourceGroups: [], disabledResourceGroups: [] } };
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const envOf = (key: string) => ({ ZERNIO_RULES_API_KEY: key });
/** The keys that the calls to /auth/verify carried, in order. */
const keysAsked = () =>
  fetchMock.mock.calls.map(([, init]) => (init as RequestInit & { headers: Record<string, string> }).headers.Authorization);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a write for a workspace that is being deleted', () => {
  it('is not sent to Zernio; a read and a preview do not ask', async () => {
    h.workspaceId = 'w1';
    h.refuse.mockRejectedValue(new WorkspaceDeletedError());
    fetchMock.mockImplementation(async () => reply(200, {}));
    const call = zernioRulesApi(envOf('key-deleted'));
    for (const method of ['POST', 'PATCH', 'DELETE'] as const)
      await expect(call({ method, path: '/automations', schema: z.unknown() })).rejects.toBeInstanceOf(WorkspaceDeletedError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.refuse).toHaveBeenCalledWith('db', 'w1');
    h.refuse.mockClear();
    await call({ method: 'GET', path: '/automations', schema: z.unknown() });
    await call({ method: 'POST', path: '/automations/preview', changesNothing: true, schema: z.unknown() });
    expect(h.refuse).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    h.workspaceId = null;
  });
});

describe('the kept rights of a Zernio key', () => {
  it('uses the kept value within 1 minute and asks Zernio again after it', async () => {
    const env = envOf('key-time');
    fetchMock.mockImplementation(async () => reply(200, open));
    expect(await whyReadOnly(env)).toBeNull();
    vi.advanceTimersByTime(59_000);
    fetchMock.mockImplementation(async () => reply(200, readOnly));
    expect(await whyReadOnly(env)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(await whyReadOnly(env)).toContain('can only read');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('names what is in use: the key, the Zernio login of a hosted workspace, or both ways of an install without a key in its settings', async () => {
    fetchMock.mockImplementation(async () => reply(200, readOnly));
    expect(await whyReadOnly(envOf('key-of-settings'))).toMatch(/^This Zernio key can only read\./);
    setStoredZernioKey('key-in-use');
    expect(await whyReadOnly({})).toContain('or connect Zernio again');
    setStoredZernioKey(null);
    // A hosted workspace: its key is in the context that withMadisonWorkspace holds.
    const store = globalThis as { [WORKSPACE_STORE]?: unknown };
    vi.stubEnv('MADISON_MODE', 'cloud');
    store[WORKSPACE_STORE] = { getStore: () => ({ workspaceId: 'acme', zernioKey: 'key-cloud' }) };
    try {
      expect(await whyReadOnly({ MADISON_MODE: 'cloud' })).toBe('This Zernio key can only read. Use a read-write key to make rules here.');
      // One with a Zernio login has no key to change: the text names the button of Settings.
      store[WORKSPACE_STORE] = { getStore: () => ({ workspaceId: 'acme', zernioKey: 'token-read', zernioLogin: 'connected' }) };
      expect(await whyReadOnly({ MADISON_MODE: 'cloud' })).toBe(
        'Madison can only read in Zernio. To make rules here, the owner presses “Allow changes” beside Zernio, in Settings or in the set-up.',
      );
      store[WORKSPACE_STORE] = { getStore: () => ({ workspaceId: 'acme', zernioKey: 'token-limited', zernioLogin: 'connected' }) };
      const limited = { readOnly: false, readOnlyResourceGroups: ['ads'], disabledResourceGroups: [] };
      fetchMock.mockImplementation(async () => reply(200, { access: limited }));
      expect(await whyReadOnly({ MADISON_MODE: 'cloud' })).toBe(
        'Madison may not change ad rules in Zernio. To make rules here, the owner presses “Allow changes” beside Zernio, in Settings or in the set-up.',
      );
    } finally {
      delete store[WORKSPACE_STORE];
      vi.unstubAllEnvs();
    }
  });

  it('drops the rights of the key that Zernio answers 403 to, and of no other key', async () => {
    const mine = envOf('key-mine');
    const other = envOf('key-other');
    fetchMock.mockImplementation(async () => reply(200, open));
    await whyReadOnly(mine);
    await whyReadOnly(other);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementation(async () => reply(403, { error: { message: 'No access' } }));
    const call = zernioRulesApi(mine);
    await expect(call({ method: 'GET', path: '/automations', schema: z.unknown() })).rejects.toMatchObject({
      code: 'insufficient_permissions',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockImplementation(async () => reply(200, readOnly));
    expect(await whyReadOnly(other)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await whyReadOnly(mine)).toContain('can only read');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(keysAsked()[3]).toBe('Bearer key-mine');
  });

  it('does not keep the answer of a read that was in flight when a 403 came', async () => {
    const env = envOf('key-race');
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const slow = whyReadOnly(env);
    fetchMock.mockImplementationOnce(async () => reply(403, { error: { message: 'No access' } }));
    await expect(zernioRulesApi(env)({ method: 'GET', path: '/automations', schema: z.unknown() })).rejects.toBeTruthy();
    finish(reply(200, open));
    expect(await slow).toBeNull();
    fetchMock.mockImplementation(async () => reply(200, readOnly));
    expect(await whyReadOnly(env)).toContain('can only read');
  });
});
