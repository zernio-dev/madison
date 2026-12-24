import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCompanyConfig } from '../company-schema';
import { runInWorkspaceContext } from '../workspace-context-store';

// Where the setup pages write the company settings: the agent service (madison.yaml) on a self-hosted install, the
// workspace's own row of settings in the cloud. The row itself: workspace-settings-write.test.ts.

const h = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  saveName: vi.fn(),
  change: vi.fn(),
  ask: vi.fn(),
  look: vi.fn(),
  note: vi.fn(),
  spend: {} as Record<string, object>,
}));
vi.mock('../services/agent-client', () => ({
  saveCompanyAdAccount: h.save,
  removeCompanyAdAccount: h.remove,
  undoCompanyAdAccount: vi.fn(),
  saveCompanyWorkspaceName: h.saveName,
}));
vi.mock('../workspace-settings-write', async (actual) => ({
  ...(await actual<typeof import('../workspace-settings-write')>()),
  changeWorkspaceSettings: h.change,
}));
vi.mock('../setup/zernio-ask', () => ({ ask: h.ask }));
// An active workspace. A suspended one: connect-ads.test.ts and workspace-active.test.ts.
vi.mock('../workspace-active', () => ({ requireActiveWorkspace: async () => {} }));
vi.mock('../../db', () => ({ getDb: () => ({}) }));
// No Zernio login on file. One that changes meanwhile: connect-ads.test.ts.
vi.mock('../zernio-login/known-workspace', () => ({ readZernioSource: async () => null }));
vi.mock('../repositories/check-save.repository', () => ({ readCheckSave: async () => ({ behind: false, written: {}, spend: h.spend }) }));
vi.mock('../services/update-own-alerts', () => ({ noteOwnAlerts: h.note }));
vi.mock('../setup/check-settings', async (actual) => ({
  ...(await actual<typeof import('../setup/check-settings')>()),
  lookForAlertsBehind: h.look,
}));
vi.mock('../setup/setup-rules', () => ({ adoptRulesAfterChoice: vi.fn(), startRulesAfterChoice: vi.fn() }));
vi.mock('../setup/login-rules', () => ({ noteLastLogin: vi.fn() }));

import { chooseAdAccount, forgetAdAccount } from '../setup/connect-ads';
import { changeCompanyName, readCompanyStatus, shownCompanyName } from '../setup/company-name';

const ID = 'a'.repeat(24);
const CHOSEN = { customerId: '1234567890', name: 'Acme', currency: 'EUR', timeZone: 'Europe/Madrid', profileId: 'b'.repeat(24) };
const ACCOUNT = { customerId: '1234567890', socialAccountId: ID, profileId: 'b'.repeat(24), currency: 'EUR', timeZone: 'Europe/Madrid' };

/** The change that `changeWorkspaceSettings` got, applied to these settings. */
const applied = (settings: Record<string, unknown>) => (h.change.mock.calls[0]![1] as (raw: object) => object)(settings);

beforeEach(() => {
  vi.resetAllMocks();
  h.spend = {};
  h.ask.mockResolvedValue(CHOSEN);
  h.save.mockResolvedValue({ ok: true, agentKnows: false });
  h.remove.mockResolvedValue({ ok: true, agentKnows: true });
});
afterEach(() => vi.unstubAllEnvs());

describe('self-hosted', () => {
  it('the agent service writes the ad account and the name', async () => {
    expect(await chooseAdAccount({ platform: 'google', connectionId: ID, customerId: '1234567890' })).toEqual({
      ok: true,
      agentKnows: false,
    });
    expect(h.save).toHaveBeenCalledExactlyOnceWith('google', ACCOUNT);
    await forgetAdAccount('meta');
    expect(h.remove).toHaveBeenCalledExactlyOnceWith('meta');
    await changeCompanyName({ name: 'Nord Cycles' });
    expect(h.saveName).toHaveBeenCalledExactlyOnceWith('Nord Cycles');
    expect(h.change).not.toHaveBeenCalled();
  });
});

describe('cloud', () => {
  beforeEach(() => vi.stubEnv('MADISON_MODE', 'cloud'));

  it("writes the chosen ad account into the workspace's settings", async () => {
    const choose = (accounts: object[]) =>
      runInWorkspaceContext(
        {
          workspaceId: 'acme',
          company: parseCompanyConfig({ raw: { workspace: { id: 'acme' }, accounts }, source: 'test' }),
          zernioKey: null,
        },
        () => chooseAdAccount({ platform: 'google', connectionId: ID, customerId: '1234567890' }),
      );
    expect(await choose([{ platform: 'google', ...ACCOUNT }])).toEqual({ ok: true, agentKnows: true });
    expect(h.look).not.toHaveBeenCalled();
    h.change.mockClear();
    // An account that is new here can have alerts from before.
    expect(await choose([])).toEqual({ ok: true, agentKnows: true });
    await vi.waitFor(() => expect(h.look).toHaveBeenCalledExactlyOnceWith('1234567890'));
    expect(h.change).toHaveBeenCalledOnce();
    expect(h.change.mock.calls[0]![0]).toBe('ad-account:google');
    expect(applied({ accounts: [] })).toEqual({ accounts: [{ platform: 'google', ...ACCOUNT }] });
    expect(h.save).not.toHaveBeenCalled();
    // One that comes back gets the usual spend back that Madison worked out: its alerts have the limits of it.
    h.spend = { [ACCOUNT.customerId]: { amount: 250, before: null, at: new Date(), waits: false } };
    h.change.mockClear();
    await choose([]);
    const other = { platform: 'google', ...ACCOUNT, customerId: '999' };
    expect(applied({ accounts: [other] })).toEqual({ accounts: [{ platform: 'google', ...ACCOUNT, dailySpend: 250 }] });
    // A number that is in the settings stays.
    const stored = { platform: 'google', ...ACCOUNT, dailySpend: 400 };
    expect(applied({ accounts: [stored] })).toEqual({ accounts: [stored] });
  });

  it('removes the ad account of a platform there', async () => {
    const google = { platform: 'google', ...ACCOUNT };
    const raw = { workspace: { id: 'acme' }, accounts: [google, { platform: 'meta', ...ACCOUNT, customerId: 'act_1' }] };
    const forget = () => forgetAdAccount('meta');
    expect(
      await runInWorkspaceContext({ workspaceId: 'acme', company: parseCompanyConfig({ raw, source: 'test' }), zernioKey: null }, forget),
    ).toEqual({ ok: true, agentKnows: true });
    // Its settings go away: what its alerts were made from is noted.
    expect(h.note.mock.calls.map(([, config]) => (config as { customerId: string }).customerId)).toEqual(['act_1']);
    expect(applied({ accounts: [google, { platform: 'meta', ...ACCOUNT, customerId: 'act_1' }] })).toEqual({ accounts: [google] });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('writes the name there', async () => {
    await changeCompanyName({ name: ' Nord Cycles ' });
    expect(applied({ workspace: { id: 'acme' }, accounts: [] })).toEqual({ workspace: { id: 'acme', name: 'Nord Cycles' }, accounts: [] });
    expect(h.saveName).not.toHaveBeenCalled();
  });

  it("reads the name of the request's workspace, and none outside one", () => {
    const company = parseCompanyConfig({ raw: { workspace: { id: 'acme', name: 'Nord Cycles' }, accounts: [] }, source: 'test' });
    runInWorkspaceContext({ workspaceId: 'acme', company, zernioKey: null }, () => {
      expect(shownCompanyName()).toBe('Nord Cycles');
      expect(readCompanyStatus()).toEqual({ name: 'Nord Cycles', asksName: false });
    });
    expect(shownCompanyName()).toBeNull();
    expect(readCompanyStatus()).toBeNull();
  });
});
