import { getTableName, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seal, sealKeys } from '../secrets/seal';

// withMadisonWorkspace on a fake database: each workspace of a hosted Madison reads its own settings and its own Zernio key,
// and nothing of the install or of another workspace.

const SECRET = 'ab12'.repeat(16);
const cloud = { MADISON_MODE: 'cloud', MADISON_SECRET_KEY: SECRET };
const ACCOUNT = { currency: 'USD', timeZone: 'UTC' };
const GOOGLE = { ...ACCOUNT, platform: 'google', customerId: '1111111111', socialAccountId: 'a'.repeat(24), profileId: 'b'.repeat(24) };
const META = { ...ACCOUNT, platform: 'meta', customerId: 'act_22', socialAccountId: 'c'.repeat(24), profileId: 'd'.repeat(24) };

const db = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  sealed: {} as Record<string, { sealed: string; last4: string }>,
  written: [] as Record<string, unknown>[],
}));

vi.mock('../../db/client', () => {
  const asksFor = (name: string, where: SQL) => new PgDialect().sqlToQuery(where).params.includes(name);
  const tableRows = (workspaceId: string, table: string, where: SQL): unknown[] => {
    if (table === 'madison_workspace_settings') return db.settings[workspaceId] ? [{ settings: db.settings[workspaceId] }] : [];
    if (table === 'madison_secrets') return db.sealed[workspaceId] && !asksFor('zernio-login', where) ? [db.sealed[workspaceId]] : [];
    throw new Error(`the fake database has no table ${table}`);
  };
  // Each workspace's handle sees only its own rows, as row-level security makes it.
  const handle = (workspaceId: string): Record<string, unknown> => ({
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(handle(workspaceId)),
    select: () => ({
      from: (table: Table) => ({
        where: (where: SQL) => ({
          limit: async () => tableRows(workspaceId, getTableName(table), where),
          // The write's hold on its workspace (hold-workspace.ts).
          for: async () => [{ status: 'active' }],
        }),
      }),
    }),
    insert: (table: Table) => ({
      values: (row: Record<string, unknown>) => {
        if (getTableName(table) === 'madison_secrets') db.written.push(row);
        return Object.assign(Promise.resolve(), { onConflictDoUpdate: async () => {} });
      },
    }),
  });
  return { withWorkspace: (workspaceId: string, run: (db: unknown) => Promise<unknown>) => run(handle(workspaceId)) };
});

const sealedKey = (workspaceId: string, key: string) => ({
  sealed: seal(key, { keys: sealKeys(cloud)!, purpose: `${workspaceId}/zernio-api-key` }),
  last4: key.slice(-4),
});

const load = async () => {
  vi.resetModules();
  const [workspaces, config, active, client] = await Promise.all([
    import('../workspaces'),
    import('../config'),
    import('../active-workspace'),
    import('../../zernio-api/client'),
  ]);
  return { ...workspaces, ...config, ...active, ...client };
};

beforeEach(() => {
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv(
    'MADISON_COMPANY_CONFIG',
    JSON.stringify({ workspace: { id: 'install' }, accounts: [{ ...GOOGLE, customerId: '9999999999' }] }),
  );
  // A key of the settings: in cloud mode no workspace reads Zernio with it.
  vi.stubEnv('ZERNIO_API_KEY', 'sk_settings_key');
  db.settings = {
    acme: { workspace: { id: 'acme', name: 'Acme' }, accounts: [GOOGLE] },
    // Its own `workspace.id` names another workspace: it does not count.
    bikes: { workspace: { id: 'acme' }, accounts: [META] },
  };
  db.sealed = { acme: sealedKey('acme', 'sk_acme_key'), bikes: sealedKey('bikes', 'sk_bikes_key') };
  db.written = [];
});
afterEach(() => vi.unstubAllEnvs());

describe('withMadisonWorkspace in cloud mode', () => {
  it("gives the code under it the workspace's id, accounts and Zernio key, and no other", async () => {
    const madison = await load();
    const seen = (workspaceId: string) =>
      madison.withMadisonWorkspace(
        workspaceId,
        async () => ({
          id: madison.activeWorkspaceId(),
          accounts: madison.madisonAccounts().map(({ customerId, workspaceId: of }) => [customerId, of]),
          first: madison.madisonConfig().customerId,
          key: madison.zernioApiKey(process.env),
          workspaces: madison.madisonWorkspaces().map(({ id, name }) => [id, name]),
        }),
        cloud,
      );
    const [acme, bikes] = await Promise.all([seen('acme'), seen('bikes')]);
    expect(acme).toEqual({
      id: 'acme',
      accounts: [['1111111111', 'acme']],
      first: '1111111111',
      key: 'sk_acme_key',
      workspaces: [['acme', 'Acme']],
    });
    expect(bikes).toEqual({
      id: 'bikes',
      accounts: [['act_22', 'bikes']],
      first: 'act_22',
      key: 'sk_bikes_key',
      workspaces: [['bikes', 'bikes']],
    });
  });

  it('gives a workspace with no settings and no key no ad account and no Zernio key', async () => {
    const madison = await load();
    const seen = await madison.withMadisonWorkspace(
      'new-co',
      async () => ({
        enabled: madison.madisonAccounts().filter((account) => account.enabled),
        key: madison.zernioApiKey(process.env),
        envKey: madison.envZernioKey(process.env),
      }),
      cloud,
    );
    expect(seen).toEqual({ enabled: [], key: undefined, envKey: undefined });
  });

  it('does not open a key sealed for another workspace', async () => {
    db.sealed.bikes = db.sealed.acme!;
    const madison = await load();
    expect(await madison.withMadisonWorkspace('bikes', async () => madison.zernioApiKey(process.env), cloud)).toBeUndefined();
  });

  it('refuses to read a workspace, its accounts or a Zernio key outside one', async () => {
    const madison = await load();
    expect(() => madison.activeWorkspaceId()).toThrow('this runs for no workspace');
    expect(() => madison.madisonAccounts()).toThrow('this runs for no workspace');
    expect(() => madison.madisonWorkspaces()).toThrow('this runs for no workspace');
    expect(madison.zernioApiKey(process.env)).toBeUndefined();
    expect(() => madison.zernioApiFromEnv(process.env)).toThrow('ZERNIO_API_KEY');
  });

  it("reads Zernio with the workspace's key, not with reads registered for the whole process", async () => {
    const madison = await load();
    const reads = await import('../../ads/zernio-reads');
    const registered = {} as Parameters<typeof reads.setZernioReads>[0];
    reads.setZernioReads(registered);
    expect(reads.hasZernioReads()).toBe(false);
    const seen = await madison.withMadisonWorkspace(
      'acme',
      async () => ({ has: reads.hasZernioReads(), reads: reads.zernioReads() }),
      cloud,
    );
    expect(seen.has).toBe(true);
    expect(seen.reads).not.toBe(registered);
    await expect(madison.withMadisonWorkspace('new-co', async () => reads.zernioReads(), cloud)).rejects.toThrow(
      'this workspace has no Zernio key',
    );
  });

  it('refuses to open a second workspace inside one', async () => {
    const madison = await load();
    await expect(
      madison.withMadisonWorkspace('acme', () => madison.withMadisonWorkspace('bikes', async () => 'leaked', cloud), cloud),
    ).rejects.toThrow('already in another workspace');
  });

  it('keeps a key a person stores in the workspace, not in the process', async () => {
    const madison = await load();
    const { storeZernioKey } = await import('../secrets/zernio-key');
    const after = await madison.withMadisonWorkspace(
      'acme',
      async (handle) => {
        await storeZernioKey(handle as never, 'sk_acme_new', cloud);
        return madison.zernioApiKey(process.env);
      },
      cloud,
    );
    expect(after).toBe('sk_acme_new');
    expect(db.written.map(({ workspaceId, name, last4 }) => [workspaceId, name, last4])).toEqual([['acme', 'zernio-api-key', '_new']]);
    expect(await madison.withMadisonWorkspace('bikes', async () => madison.zernioApiKey(process.env), cloud)).toBe('sk_bikes_key');
    // The process holds no key: a self-hosted read of it would find none either.
    expect((globalThis as { __madisonStoredZernioKey?: string }).__madisonStoredZernioKey).toBeUndefined();
  });

  it("stores and opens an Anthropic key as the workspace's own: its row and its seal name the workspace", async () => {
    const madison = await load();
    const anthropic = await import('../secrets/anthropic-key');
    const key = `sk-ant-api${'x'.repeat(20)}`;
    await madison.withMadisonWorkspace('acme', (handle) => anthropic.storeAnthropicKey(handle as never, key, cloud), cloud);
    expect(db.written.map(({ workspaceId, name }) => [workspaceId, name])).toEqual([['acme', 'anthropic-api-key']]);
    db.sealed.acme = { sealed: db.written[0]!.sealed as string, last4: 'xxxx' };
    const read = (workspaceId: string) =>
      madison.withMadisonWorkspace(workspaceId, (handle) => anthropic.readStoredAnthropicKey(() => handle as never, cloud), cloud);
    expect(await read('acme')).toBe(key);
    // The same sealed text in another workspace does not open.
    db.sealed.bikes = db.sealed.acme;
    expect(await read('bikes')).toBeNull();
  });

  it('makes rules with the workspace key, never with a rules key of the settings', async () => {
    vi.stubEnv('ZERNIO_RULES_API_KEY', 'sk_rules_of_settings');
    const madison = await load();
    const { ownRulesApis } = await import('../user-rules/zernio-rules-api');
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string> }) => {
      sent.push(init.headers.Authorization!);
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      await madison.withMadisonWorkspace(
        'acme',
        async () => {
          // v2 takes the key that rulesKey chose as it is (the v1 client would take the workspace's key anyway).
          const { v2 } = ownRulesApis(process.env);
          await v2.get('/rules', {}, (await import('zod')).z.unknown());
        },
        cloud,
      );
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent).toEqual(['Bearer sk_acme_key']);
  });
});

describe('withMadisonWorkspace on a self-hosted install', () => {
  it('runs for its one workspace, with its madison.yaml and the key of its settings, as before', async () => {
    vi.stubEnv('MADISON_MODE', '');
    const madison = await load();
    const seen = await madison.withMadisonWorkspace(
      'install',
      async () => ({ id: madison.activeWorkspaceId(), first: madison.madisonConfig().customerId, key: madison.zernioApiKey(process.env) }),
      {},
    );
    expect(seen).toEqual({ id: 'install', first: '9999999999', key: 'sk_settings_key' });
    await expect(madison.withMadisonWorkspace('acme', async () => 'ran', {})).rejects.toThrow('Madison has no workspace acme');
  });
});
