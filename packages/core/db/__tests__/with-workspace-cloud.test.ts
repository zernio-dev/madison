import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonState } from '../schema/madison-state';

// withWorkspace of cloud mode on a fake pg pool: what it sends, and what it refuses. apps/scheduler/src/row-security.test.ts
// runs the same on a real Postgres (CI).

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  login: { super: false, bypass: false, owner: false, unheld: 0, policies: 27 } as Record<string, unknown>,
  tenant: true,
  deleting: false,
  hangs: false,
  sent: [] as string[],
  released: [] as boolean[],
}));

vi.mock('pg', () => {
  const textOf = (config: unknown) => (typeof config === 'string' ? config : (config as { text: string }).text);
  const answer = (text: string): { rows: Row[] } => {
    state.sent.push(text.replace(/\s+/g, ' ').trim());
    if (text.includes('rolsuper')) return { rows: [state.login] };
    if (text.includes('set_config'))
      return { rows: [{ workspace: 'a', tenant: state.tenant, deleting: state.deleting && !text.includes('false as deleting') }] };
    return { rows: [] };
  };
  class FakeClient {
    query(config: unknown) {
      return Promise.resolve({ ...answer(textOf(config)), fields: [], rowCount: 0, command: 'SELECT' });
    }
    release(destroy?: boolean) {
      state.released.push(Boolean(destroy));
    }
    on() {
      return this;
    }
  }
  class Pool {
    on() {
      return this;
    }
    query(config: unknown) {
      const answered = { ...answer(textOf(config)), fields: [], rowCount: 0, command: 'SELECT' };
      return state.hangs ? new Promise(() => {}) : Promise.resolve(answered);
    }
    connect() {
      return Promise.resolve(new FakeClient());
    }
  }
  return { Pool, default: { Pool } };
});

const cloud = { MADISON_MODE: 'cloud' };
const load = async () => {
  vi.resetModules();
  return import('../client');
};

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  state.login = { super: false, bypass: false, owner: false, unheld: 0, policies: 27 };
  state.tenant = true;
  state.deleting = false;
  state.sent = [];
  state.released = [];
});
afterEach(() => vi.unstubAllEnvs());

describe('waitForOpenWork', () => {
  it('says in plain words that work still runs when the wait ends at its limit, and hides no other error', async () => {
    const { waitForOpenWork } = await load();
    const failing = (code: string) => {
      const sent: unknown[] = [];
      const cause = Object.assign(new Error('from Postgres'), { code });
      const execute = async (query: unknown) => (sent.push(query) === 1 ? undefined : Promise.reject(new Error('Failed query', { cause })));
      return waitForOpenWork({ execute } as never, 'acme');
    };
    await expect(failing('55P03')).rejects.toMatchObject({
      status: 503,
      message: 'Something of this workspace still runs. Try again in a minute.',
    });
    await expect(failing('57014')).rejects.toThrow('Failed query');
  });
});

describe('withWorkspace in cloud mode', () => {
  it('refuses a workspace that is being deleted, but for the delete itself', async () => {
    const { withWorkspace } = await load();
    const { isWorkspaceDeleted } = await import('../workspace-deleted');
    state.deleting = true;
    const run = vi.fn(async () => 'done');
    const refused = await withWorkspace('a', run, cloud).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 403 });
    expect(isWorkspaceDeleted(refused)).toBe(true);
    expect(isWorkspaceDeleted(new Error('Failed query', { cause: refused }))).toBe(true);
    expect(isWorkspaceDeleted(new Error('no'))).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(state.sent.at(-1)).toBe('rollback');
    expect(await withWorkspace('a', run, cloud, { deleting: true })).toBe('done');
  });

  it('runs in one transaction on a connection of its own that first sets the workspace, and gives it back', async () => {
    const { withWorkspace, getDb } = await load();
    const result = await withWorkspace(
      'a',
      async (db) => {
        await db.execute('select 1 as given');
        await getDb().execute('select 2 as under');
        return 'done';
      },
      cloud,
    );
    expect(result).toBe('done');
    expect(state.sent.map((text) => text.split(' ').slice(0, 3).join(' '))).toEqual([
      expect.stringContaining('select r.rolsuper'),
      'begin',
      expect.stringContaining('select set_config('),
      'select 1 as',
      'select 2 as',
      'commit',
    ]);
    expect(state.released).toEqual([false]);
  });

  it('refuses a query built inside and sent after the end, and the handle and getDb() then', async () => {
    const { withWorkspace, getDb } = await load();
    let built: PromiseLike<unknown> | undefined;
    let kept: { execute: (query: string) => PromiseLike<unknown> } | undefined;
    let later: Promise<unknown> | undefined;
    let endGate = () => {};
    const gate = new Promise<void>((resolve) => (endGate = resolve));
    await withWorkspace(
      'a',
      async (db) => {
        // A select builder keeps the session itself, not the handle: only the connection's own guard stops it.
        built = db.select({ late: sql<string>`'late'` }).from(madisonState);
        kept = db;
        // Work started inside, in its scope, that runs only after the end.
        later = gate
          .then(() => getDb())
          .then(
            () => 'no error',
            (error: unknown) => String(error),
          );
      },
      cloud,
    );
    endGate();
    // drizzle wraps the refusal: its own error names the query, and the cause is withWorkspace's.
    const failure = await Promise.resolve(built).then(
      () => 'no error',
      (error: unknown) => String((error as Error).cause ?? error),
    );
    expect(failure).toMatch('the workspace transaction has ended');
    expect(() => kept!.execute('select 1')).toThrow('the workspace transaction has ended');
    expect(await later).toMatch('the workspace transaction has ended');
    expect(state.sent.filter((text) => text.includes("'late'"))).toEqual([]);
  });

  it('rolls back and closes the connection when run throws', async () => {
    const { withWorkspace } = await load();
    await expect(withWorkspace('a', async () => Promise.reject(new Error('boom')), cloud)).rejects.toThrow('boom');
    expect(state.sent.at(-1)).toBe('rollback');
    expect(state.released).toEqual([true]);
  });

  it('refuses a login that is no member of madison_tenant, checked in each transaction', async () => {
    const { withWorkspace } = await load();
    expect(await withWorkspace('a', async () => 'ran', cloud)).toBe('ran');
    state.tenant = false;
    await expect(withWorkspace('a', async () => 'ran', cloud)).rejects.toThrow('needs a database login that row-level security holds');
    expect(state.released).toEqual([false, true]);
  });

  it.each([
    ['a superuser', { super: true }],
    ['a login with BYPASSRLS', { bypass: true }],
    ['the owner of the tables', { owner: true }],
    ['a workspace table without its policy', { unheld: 1 }],
    ['a database without migration 0015', { policies: 0 }],
  ])('refuses %s, before it takes a connection', async (_name, login) => {
    state.login = { ...state.login, ...login };
    const { withWorkspace } = await load();
    await expect(withWorkspace('a', async () => 'ran', cloud)).rejects.toThrow('needs a database login that row-level security holds');
    expect(state.released).toEqual([]);
  });

  it('a check whose request stopped holds back no other request', async () => {
    const { withWorkspace } = await load();
    state.hangs = true;
    void withWorkspace('a', async () => 'never', cloud);
    await Promise.resolve();
    state.hangs = false;
    expect(await withWorkspace('a', async () => 'ran', cloud)).toBe('ran');
  });

  it('checks the login again after 60 s, and at once after a failed check', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    try {
      const { withWorkspace } = await load();
      const checks = () => state.sent.filter((text) => text.includes('rolsuper')).length;
      await withWorkspace('a', async () => 'ran', cloud);
      await withWorkspace('a', async () => 'ran', cloud);
      expect(checks()).toBe(1);
      vi.setSystemTime(60_001);
      state.login = { ...state.login, unheld: 1 };
      await expect(withWorkspace('a', async () => 'ran', cloud)).rejects.toThrow('row-level security holds');
      state.login = { ...state.login, unheld: 0 };
      expect(await withWorkspace('a', async () => 'ran', cloud)).toBe('ran');
      expect(checks()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
