import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ refreshAccounts: vi.fn(), loadZernioKey: vi.fn(), error: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { error: h.error } }));
vi.mock('@madison/core/db', () => ({ getDb: vi.fn() }));
vi.mock('@madison/core/madison/config', () => ({ refreshAccounts: h.refreshAccounts }));
vi.mock('@madison/core/madison/secrets/zernio-key', () => ({ loadZernioKey: h.loadZernioKey }));

let takeAccountChanges: () => Promise<void>;
beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.loadZernioKey.mockResolvedValue({ source: 'stored', last4: 'wxyz', canStore: true });
  ({ takeAccountChanges } = await import('../take-account-changes'));
});
afterEach(() => vi.unstubAllEnvs());

describe('takeAccountChanges', () => {
  it('reads the stored Zernio key once, and the ad accounts each time', async () => {
    await takeAccountChanges();
    await takeAccountChanges();
    expect(h.loadZernioKey).toHaveBeenCalledOnce();
    expect(h.refreshAccounts).toHaveBeenCalledTimes(2);
  });
  it('tries the key again after the database failed, and puts no error of the database in the log', async () => {
    h.loadZernioKey.mockRejectedValueOnce(new Error('failed query, params: secret-value'));
    await takeAccountChanges();
    await takeAccountChanges();
    expect(h.loadZernioKey).toHaveBeenCalledTimes(2);
    expect(h.error).toHaveBeenCalledOnce();
    expect(String(h.error.mock.calls[0])).not.toContain('secret-value');
  });
  it('asks for no stored key on a hosted install', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    await takeAccountChanges();
    expect(h.loadZernioKey).not.toHaveBeenCalled();
    expect(h.refreshAccounts).toHaveBeenCalledOnce();
  });
});
