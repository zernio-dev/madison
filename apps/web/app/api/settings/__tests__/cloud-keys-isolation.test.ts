import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { tenantStatements } from '@madison/core/db/roles';
import { storeModelChoice } from '@madison/core/madison/secrets/provider-key';
import { readWorkspaceKey } from '@madison/core/madison/secrets/workspace-key';
import { readWorkspaceModelChoice } from '@madison/core/madison/secrets/workspace-model-choice';
import { changeCloudKey, changeCloudModel, deleteCloudKey, readCloudKeys } from '@madison/core/madison/setup/cloud-keys';
import type { MadisonDb } from '@madison/core/madison/types';
import type { WorkspaceContext } from '@madison/core/madison/workspace-context';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';

// The keys of two hosted workspaces, A and B, on the real migrations, written and read by a login that row-level security holds
// (a member of madison_tenant), as the app's login of a hosted Madison is. Each key is sealed for its own workspace, the audit
// names the owner who changed it, and no row holds a key in clear.

vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const SECRET = 'ab'.repeat(32);
const env = { MADISON_MODE: 'cloud', MADISON_SECRET_KEY: SECRET };
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEYS = {
  zernio: ['sk', 'made', 'up', 'zernio', 'key', '0123456789', 'ZRN1'].join('_'),
  anthropic: ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnopANT1'].join('-'),
  openai: ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123456789OPA1'].join('-'),
  gemini: ['AI', 'za', 'Made_up-key-abcdefghijklmnop0123GEM1'].join(''),
} as const;
const NEW_ANTHROPIC = ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnopANT2'].join('-');

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_app');
  }
}

/** One request of a person in a workspace: its context (`withMadisonRequest`) and its transaction (`withWorkspace`). */
const inWorkspace = <T>(workspaceId: string, userId: string, run: (tx: MadisonDb) => Promise<T>): Promise<T> => {
  const context: WorkspaceContext = { workspaceId, userId, company: {} as never, zernioKey: null };
  return runInWorkspaceContext(context, () =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
      return run(tx as unknown as MadisonDb);
    }),
  );
};

/** The providers' checks: each accepts the key, or refuses all (401). */
let answer = 200;
const fakeFetch = (async () => Response.json({ error: { code: 'invalid_api_key' } }, { status: answer })) as unknown as typeof fetch;

const rows = () =>
  asOwner(
    async () => (await db.execute(sql`select workspace_id, name, sealed, last4 from madison_secrets order by workspace_id, name`)).rows,
  );
const audits = () =>
  asOwner(
    async () =>
      (await db.execute(sql`select workspace_id, action, actor_user_id, detail from madison_audit where action like 'key.%' order by id`))
        .rows,
  );

beforeAll(async () => {
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  await client.exec(`grant usage, select on all sequences in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  const at = new Date('2026-12-01T10:00:00Z').toISOString();
  for (const id of ['a', 'b'])
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${id}, ${id}, ${id}, ${at}, ${at})`,
    );
  await client.query('set role madison_app');
  vi.stubGlobal('fetch', fakeFetch);
}, 60_000);
afterEach(() => {
  answer = 200;
});

describe('the keys of a hosted workspace, held by row-level security', () => {
  it("saves each key sealed in A's row only, and shows A the last 4 characters", async () => {
    for (const name of ['zernio', 'anthropic', 'openai', 'gemini'] as const)
      expect(
        await inWorkspace('a', 'user-a', (tx) => changeCloudKey(() => tx, name, { key: KEYS[name] }, { env, fetchImpl: fakeFetch })),
      ).toEqual({
        checked: true,
      });
    const seen = await inWorkspace('a', 'user-a', (tx) => readCloudKeys(() => tx, env));
    expect(seen).toEqual({
      model: { provider: 'claude', model: null },
      keys: {
        zernio: { state: 'set', last4: 'ZRN1' },
        anthropic: { state: 'set', last4: 'ANT1' },
        openai: { state: 'set', last4: 'OPA1' },
        gemini: { state: 'set', last4: 'GEM1' },
      },
      canStore: true,
      zernioLogin: { state: 'none', workspaceName: null, mayWrite: false, readOnlyChosen: false, barClosed: false, connectedBy: null },
    });
    const stored = await rows();
    expect(stored.map((row) => `${row.workspace_id}/${row.name}`)).toEqual([
      'a/anthropic-api-key',
      'a/gemini-api-key',
      'a/openai-api-key',
      'a/zernio-api-key',
    ]);
    const all = JSON.stringify(stored) + JSON.stringify(await audits());
    for (const key of Object.values(KEYS)) expect(all).not.toContain(key);
  });

  it('names the owner who changed a key in the audit, with the key name and last 4 only', async () => {
    const changed = (await audits()).filter((row) => row.workspace_id === 'a' && row.action === 'key.changed');
    expect(changed).toHaveLength(4);
    expect(changed.every((row) => row.actor_user_id === 'user-a')).toBe(true);
    expect(changed.map((row) => row.detail)).toContainEqual({ name: 'anthropic-api-key', last4: 'ANT1' });
  });

  it("gives the cloud's reader A's key in A, and nothing of A in B", async () => {
    expect(await inWorkspace('a', 'user-a', (tx) => readWorkspaceKey(tx, 'a', 'anthropic-api-key', env))).toBe(KEYS.anthropic);
    expect(await inWorkspace('b', 'user-b', (tx) => readWorkspaceKey(tx, 'a', 'anthropic-api-key', env))).toBeNull();
    const seenByB = await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env));
    expect(Object.values(seenByB.keys).every((key) => key.state === 'none' && key.last4 === null)).toBe(true);
    // Outside a workspace the held login sees no row at all.
    expect((await db.execute(sql`select name from madison_secrets`)).rows).toEqual([]);
  });

  it("does not open A's sealed key when it is copied into B's row", async () => {
    await asOwner(() =>
      db.execute(
        sql`insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) select 'b', name, sealed, last4, created_at, updated_at from madison_secrets where workspace_id = 'a' and name = 'openai-api-key'`,
      ),
    );
    expect(await inWorkspace('b', 'user-b', (tx) => readWorkspaceKey(tx, 'b', 'openai-api-key', env))).toBeNull();
    expect((await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env))).keys.openai).toEqual({
      state: 'unreadable',
      last4: 'OPA1',
    });
    await inWorkspace('b', 'user-b', (tx) => deleteCloudKey(() => tx, 'openai', { env }));
  });

  it('replaces a key: the new one counts, the old one is gone', async () => {
    await inWorkspace('a', 'user-a', (tx) => changeCloudKey(() => tx, 'anthropic', { key: NEW_ANTHROPIC }, { env, fetchImpl: fakeFetch }));
    expect((await inWorkspace('a', 'user-a', (tx) => readCloudKeys(() => tx, env))).keys.anthropic).toEqual({
      state: 'set',
      last4: 'ANT2',
    });
    expect(await inWorkspace('a', 'user-a', (tx) => readWorkspaceKey(tx, 'a', 'anthropic-api-key', env))).toBe(NEW_ANTHROPIC);
  });

  it('does not save a key that the provider refuses, and the refusal does not repeat it', async () => {
    answer = 401;
    const refused = await inWorkspace('a', 'user-a', (tx) =>
      changeCloudKey(() => tx, 'anthropic', { key: KEYS.anthropic }, { env, fetchImpl: fakeFetch }),
    ).catch((error: Error & { status?: number }) => error);
    expect(refused).toMatchObject({ status: 400 });
    expect((refused as Error).message).not.toContain(KEYS.anthropic);
    expect(await inWorkspace('a', 'user-a', (tx) => readWorkspaceKey(tx, 'a', 'anthropic-api-key', env))).toBe(NEW_ANTHROPIC);
  });

  it('removes a key from A only, and the audit says who', async () => {
    await inWorkspace('a', 'user-a', (tx) => deleteCloudKey(() => tx, 'zernio', { env, fetchImpl: fakeFetch }));
    expect((await inWorkspace('a', 'user-a', (tx) => readCloudKeys(() => tx, env))).keys.zernio).toEqual({ state: 'none', last4: null });
    expect(await inWorkspace('a', 'user-a', (tx) => readWorkspaceKey(tx, 'a', 'zernio-api-key', env))).toBeNull();
    expect((await audits()).filter((row) => row.action === 'key.removed' && row.workspace_id === 'a')).toEqual([
      { workspace_id: 'a', action: 'key.removed', actor_user_id: 'user-a', detail: { name: 'zernio-api-key', zernioWorkspaceId: null } },
    ]);
  });
});

describe('what a key change refuses', () => {
  const change = (name: 'zernio' | 'anthropic' | 'openai' | 'gemini', key: unknown, settings: Record<string, string> = env) =>
    inWorkspace('b', 'user-b', (tx) => changeCloudKey(() => tx, name, { key }, { env: settings, fetchImpl: fakeFetch })).catch(
      (error: Error & { status?: number }) => ({ status: error.status, message: error.message }),
    );

  it('refuses a key of the wrong form, by the field, without repeating it', async () => {
    for (const [name, key] of [
      ['anthropic', KEYS.openai],
      ['openai', 'not a key'],
      ['gemini', 'short'],
      ['zernio', 'has spaces in it, sixteen+'],
    ] as const) {
      const refused = await change(name, key);
      expect(refused).toMatchObject({ status: 400 });
      expect(JSON.stringify(refused)).not.toContain(key);
    }
  });

  it('says that a Claude subscription token is for a self-hosted Madison', async () => {
    const token = ['sk', 'ant', 'oat01', 'made-up-token-abcdefghijklmnop'].join('-');
    const refused = await change('anthropic', token);
    expect(refused).toMatchObject({ status: 400 });
    expect((refused as { message: string }).message).toContain('only in a self-hosted Madison');
    expect(JSON.stringify(refused)).not.toContain(token);
  });

  it('keeps a model key that got no clear answer, and says it was not checked', async () => {
    answer = 503;
    expect(await change('gemini', KEYS.gemini)).toEqual({ checked: false });
    expect((await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env))).keys.gemini).toEqual({ state: 'set', last4: 'GEM1' });
  });

  it('does not keep a Zernio key that got no clear answer', async () => {
    answer = 503;
    expect(await change('zernio', KEYS.zernio)).toMatchObject({ status: 502 });
    expect((await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env))).keys.zernio.state).toBe('none');
  });

  it('checks 20 keys in an hour, refused or not, and no more, in that workspace only', async () => {
    const anHourLater = () =>
      asOwner(() => db.execute(sql`update madison_audit set created_at = created_at - interval '61 minutes' where action = 'key.checked'`));
    await anHourLater();
    const before = (await audits()).filter((row) => row.action === 'key.checked' && row.workspace_id === 'b').length;
    const change = (workspaceId: string) =>
      inWorkspace(workspaceId, `user-${workspaceId}`, (tx) =>
        changeCloudKey(() => tx, 'openai', { key: KEYS.openai }, { env, fetchImpl: fakeFetch }).then(
          () => 200,
          (error: { status?: number }) => error.status,
        ),
      );
    answer = 401;
    for (let n = 0; n < 19; n++) expect(await change('b')).toBe(400);
    answer = 200;
    expect(await change('b')).toBe(200);
    expect(await change('b')).toBe(429);
    expect(await change('a')).toBe(200);
    expect((await audits()).filter((row) => row.action === 'key.checked' && row.workspace_id === 'b')).toHaveLength(before + 20);
    await anHourLater();
    expect(await change('b')).toBe(200);
    await inWorkspace('b', 'user-b', (tx) => deleteCloudKey(() => tx, 'openai', { env, fetchImpl: fakeFetch }));
  });

  it('still counts a refused key after its request failed', async () => {
    const checks = async () => (await audits()).filter((row) => row.action === 'key.checked' && row.workspace_id === 'b').length;
    const before = await checks();
    // The database of a request (`withRequestWorkspace`): each transaction is one of its own, and nobody catches the refusal inside it.
    const request = {
      transaction: (run: (tx: MadisonDb) => Promise<unknown>) => inWorkspace('b', 'user-b', run),
    } as unknown as MadisonDb;
    const context: WorkspaceContext = { workspaceId: 'b', userId: 'user-b', company: {} as never, zernioKey: null };
    answer = 401;
    await expect(
      runInWorkspaceContext(context, () => changeCloudKey(() => request, 'openai', { key: KEYS.openai }, { env, fetchImpl: fakeFetch })),
    ).rejects.toMatchObject({ status: 400 });
    expect(await checks()).toBe(before + 1);
  });

  it('stores nothing without a good MADISON_SECRET_KEY, and is not there on a self-hosted Madison', async () => {
    expect(await change('openai', KEYS.openai, { MADISON_MODE: 'cloud' })).toMatchObject({ status: 503 });
    expect(await change('openai', KEYS.openai, { MADISON_MODE: 'self-hosted', MADISON_SECRET_KEY: SECRET })).toMatchObject({ status: 404 });
    expect((await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env))).keys.openai.state).toBe('none');
  });
});

describe('the model of a hosted workspace', () => {
  const model = (workspaceId: string) =>
    inWorkspace(workspaceId, `user-${workspaceId}`, (tx) => readWorkspaceModelChoice(tx, workspaceId, env));

  it("stores A's choice for A only: the page and the workspace's object read it, B keeps the default", async () => {
    expect(await model('a')).toBeNull();
    await inWorkspace('a', 'user-a', (tx) => changeCloudModel(() => tx, { provider: 'codex', model: 'gpt-5.5' }, env));
    expect(await model('a')).toEqual({ provider: 'codex', model: 'gpt-5.5' });
    expect((await inWorkspace('a', 'user-a', (tx) => readCloudKeys(() => tx, env))).model).toEqual({ provider: 'codex', model: 'gpt-5.5' });
    expect(await model('b')).toBeNull();
    expect(await inWorkspace('b', 'user-b', (tx) => readWorkspaceModelChoice(tx, 'a', env))).toBeNull();
    expect((await inWorkspace('b', 'user-b', (tx) => readCloudKeys(() => tx, env))).model).toEqual({ provider: 'claude', model: null });
    const audit = (
      await asOwner(
        async () =>
          (await db.execute(sql`select workspace_id, actor_user_id, detail from madison_audit where action = 'settings.changed'`)).rows,
      )
    ).at(-1);
    expect(audit).toEqual({ workspace_id: 'a', actor_user_id: 'user-a', detail: { what: 'model', provider: 'codex', model: 'gpt-5.5' } });
  });

  it('takes an empty model as the default, and refuses another provider, a bad model id or an endpoint', async () => {
    await inWorkspace('a', 'user-a', (tx) => changeCloudModel(() => tx, { provider: 'gemini', model: '  ' }, env));
    expect(await model('a')).toEqual({ provider: 'gemini', model: null });
    for (const input of [
      { provider: 'openai', model: null },
      { provider: 'claude', model: 'has spaces' },
      // A model id with / or :, which the cloud's model calls refuse, and API keys pasted in the wrong field.
      { provider: 'gemini', model: 'models/gemini-pro' },
      { provider: 'claude', model: 'x:y' },
      { provider: 'gemini', model: KEYS.gemini },
      { provider: 'gemini', model: 'AQ.Ab8Fake-0123456789' },
      { provider: 'codex', model: 'sk-made-up-0123456789' },
      { provider: 'codex', model: null, endpointUrl: 'https://gateway.example.com/v1' },
      { provider: 'claude', model: null, workspaceId: 'b' },
    ])
      await expect(inWorkspace('a', 'user-a', (tx) => changeCloudModel(() => tx, input, env))).rejects.toMatchObject({ status: 400 });
    expect(await model('a')).toEqual({ provider: 'gemini', model: null });
  });

  it('keeps neither the choice nor its audit row when the audit cannot be written', async () => {
    await asOwner(() => client.exec('revoke insert on madison_audit from madison_app'));
    try {
      // No outer transaction, as a request's per-statement database: the change's own transaction is the only one.
      await client.query(`select set_config('app.workspace_id', 'a', false)`);
      const context: WorkspaceContext = { workspaceId: 'a', userId: 'user-a', company: {} as never, zernioKey: null };
      await expect(
        runInWorkspaceContext(context, () =>
          changeCloudModel(() => db as unknown as MadisonDb, { provider: 'claude', model: 'claude-opus-5-5' }, env),
        ),
      ).rejects.toMatchObject({ status: 503 });
    } finally {
      await client.query(`select set_config('app.workspace_id', '', false)`);
      await asOwner(() => client.exec('grant insert on madison_audit to madison_app'));
    }
    expect(await model('a')).toEqual({ provider: 'gemini', model: null });
  });

  it('never gives the object a custom endpoint, even when the row has one (a self-hosted row)', async () => {
    await inWorkspace('a', 'user-a', (tx) =>
      storeModelChoice(tx, { provider: 'codex', model: null, endpointUrl: 'https://gateway.example.com/v1' }, env),
    );
    expect(await model('a')).toEqual({ provider: 'codex', model: null });
  });

  it('reads a stored model id that the cloud refuses (a self-hosted row) as the default model, in the page and the object', async () => {
    for (const id of ['models/gemini-pro', 'x:y', KEYS.gemini]) {
      await inWorkspace('a', 'user-a', (tx) => storeModelChoice(tx, { provider: 'gemini', model: id, endpointUrl: null }, env));
      expect(await model('a')).toEqual({ provider: 'gemini', model: null });
      expect((await inWorkspace('a', 'user-a', (tx) => readCloudKeys(() => tx, env))).model).toEqual({ provider: 'gemini', model: null });
    }
  });
});
