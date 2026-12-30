import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Who may change a workspace's company settings (the ad accounts, the company's name): in the cloud an owner only; members
// read them. A self-hosted install keeps the set-up's gate.

const h = vi.hoisted(() => ({
  cloud: true,
  role: 'owner' as string | null,
  opened: [] as string[],
  requireStaffApi: vi.fn(),
  requireSetupChange: vi.fn(),
}));

vi.mock('@/libs/auth/cloud-staff', () => ({ isCloudMode: () => h.cloud }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/db/client', () => ({
  withWorkspace: async (id: string, run: (db: unknown) => Promise<unknown>) => {
    h.opened.push(id);
    const db = { select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.role ? [{ role: h.role }] : []) }) }) }) };
    return run(db);
  },
}));

const change = (origin = 'https://app.example') =>
  new Request('https://app.example/api/setup/workspace', { method: 'POST', headers: { origin, host: 'app.example' } });

beforeEach(() => {
  h.cloud = true;
  h.role = 'owner';
  h.opened = [];
  h.requireStaffApi.mockReset();
  h.requireStaffApi.mockResolvedValue({ userId: 'u1', email: 'a@b.c', workspaceId: 'w1' });
});
afterEach(() => vi.resetModules());

const load = () => import('../require-setup-api');

describe('requireSettingsChange in the cloud', () => {
  it("lets an owner change the workspace's settings, from a page of this app", async () => {
    const { requireSettingsChange } = await load();
    await expect(requireSettingsChange(change())).resolves.toBe('https://app.example');
    expect(h.opened).toEqual(['w1']);
  });

  it('refuses a member, and a person who is no member, with 403', async () => {
    const { requireSettingsChange } = await load();
    for (const role of ['member', null]) {
      h.role = role;
      await expect(requireSettingsChange(change())).rejects.toMatchObject({
        status: 403,
        message: 'Only the owner of the workspace can change this',
      });
    }
  });

  it('refuses a change from another site before it asks the database', async () => {
    const { requireSettingsChange } = await load();
    await expect(requireSettingsChange(change('https://other.example'))).rejects.toMatchObject({ status: 403 });
    expect(h.opened).toEqual([]);
  });

  it('lets a member read the settings', async () => {
    h.role = 'member';
    const { requireSettingsApi } = await load();
    await expect(requireSettingsApi()).resolves.toBeUndefined();
  });
});

// The routes of the set-up steps (`/api/setup`, its story, its end, the rules, the brain step) run per workspace in the cloud: a
// member reads them, only an owner presses a step. Off the cloud they keep the set-up's gate (self-hosted only).
describe('requireOnboardingApi and requireOnboardingChange', () => {
  it('lets a member of the workspace read the set-up in the cloud', async () => {
    h.role = 'member';
    const { requireOnboardingApi } = await load();
    await expect(requireOnboardingApi()).resolves.toBeUndefined();
    expect(h.requireStaffApi).toHaveBeenCalledOnce();
  });

  it('lets only an owner press a step in the cloud, from a page of this app', async () => {
    const { requireOnboardingChange } = await load();
    await expect(requireOnboardingChange(change())).resolves.toBe('https://app.example');
    h.role = 'member';
    await expect(requireOnboardingChange(change())).rejects.toMatchObject({ status: 403 });
    h.role = 'owner';
    h.opened = [];
    await expect(requireOnboardingChange(change('https://other.example'))).rejects.toMatchObject({ status: 403 });
    expect(h.opened).toEqual([]);
  });

  it('answers 404 off the cloud where the install is not self-hosted: the single hosted Madison has no set-up', async () => {
    h.cloud = false;
    vi.stubEnv('MADISON_AUTH', '');
    try {
      const { requireOnboardingApi, requireOnboardingChange } = await load();
      await expect(requireOnboardingApi()).rejects.toMatchObject({ status: 404 });
      await expect(requireOnboardingChange(change())).rejects.toMatchObject({ status: 404 });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
