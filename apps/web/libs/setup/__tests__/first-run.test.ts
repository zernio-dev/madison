import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// When the app opens with the set-up steps: the product app (self-hosted, and each workspace of the cloud), until the set-up was
// done. In the cloud that is per workspace, also for one that the cloud adopted, and only an owner is sent to them.

const h = vi.hoisted(() => ({
  done: false,
  failed: false,
  roleFailed: false,
  role: 'owner' as string | null,
  opened: [] as string[],
}));

vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison', () => ({
  wasSetupDone: async () => {
    if (h.failed) throw new Error('no database');
    return h.done;
  },
}));
vi.mock('@/libs/auth', () => ({ staffWorkspaceId: (staff: { workspaceId?: string }) => staff.workspaceId ?? 'install' }));
vi.mock('@madison/core/db/client', () => ({
  withWorkspace: async (id: string, run: (db: unknown) => Promise<unknown>) => {
    h.opened.push(id);
    if (h.roleFailed) throw new Error('no database');
    const db = { select: () => ({ from: () => ({ where: () => ({ limit: async () => (h.role ? [{ role: h.role }] : []) }) }) }) };
    return run(db);
  },
}));

const STAFF = { userId: 'u1', email: 'ana@example.org', name: 'Ana', image: null, workspaceId: 'w1' };

const cloud = () => {
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_MODE', 'cloud');
};
const selfHosted = () => {
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_MODE', '');
};
const hosted = () => {
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_MODE', '');
};

beforeEach(() => {
  h.done = false;
  h.failed = false;
  h.roleFailed = false;
  h.role = 'owner';
  h.opened = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('opensWithoutSetup', () => {
  const load = async () => (await import('../setup-done')).opensWithoutSetup;

  it('opens without the steps once the set-up was done, on every kind of install', async () => {
    h.done = true;
    for (const kind of [cloud, selfHosted, hosted]) {
      kind();
      expect(await (await load())()).toBe(true);
    }
  });

  it('in the cloud, has the steps until the set-up of the workspace was done, an adopted one too', async () => {
    cloud();
    expect(await (await load())()).toBe(false);
  });

  it('opens the app when a read fails: no failure hides it', async () => {
    cloud();
    h.failed = true;
    expect(await (await load())()).toBe(true);
  });
});

describe('doesSetup', () => {
  const load = async () => (await import('../first-run')).doesSetup;

  it('in the cloud an owner does the set-up, also once it is done, and a member never', async () => {
    cloud();
    const doesSetup = await load();
    h.done = true;
    expect(await doesSetup(STAFF)).toBe(true);
    h.role = 'member';
    expect(await doesSetup(STAFF)).toBe(false);
    h.role = null;
    expect(await doesSetup(STAFF)).toBe(false);
  });

  it('a self-hosted owner does it with no role read; a role that is not read says no', async () => {
    selfHosted();
    expect(await (await load())(STAFF)).toBe(true);
    expect(h.opened).toEqual([]);
    cloud();
    h.roleFailed = true;
    expect(await (await load())(STAFF)).toBe(false);
  });
});
