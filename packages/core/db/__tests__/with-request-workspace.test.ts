import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// withRequestWorkspace of cloud mode on a fake pg pool: each statement in a short transaction of its own that first
// sets the workspace. apps/scheduler/src/row-security.test.ts runs the same on a real Postgres (CI).

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  login: { super: false, bypass: false, owner: false, unheld: 0, policies: 27 } as Record<string, unknown>,
  tenant: true,
  deleting: false,
  failOn: '' as string,
  failRollback: false,
  sent: [] as string[],
  params: [] as unknown[][],
  released: [] as unknown[],
}));

vi.mock('pg', () => {
  const textOf = (config: unknown) => (typeof config === 'string' ? config : (config as { text: string }).text);
  const answer = (text: string, params: unknown): { rows: Row[] } => {
    const flat = text.replace(/\s+/g, ' ').trim();
    state.sent.push(flat);
    state.params.push(Array.isArray(params) ? params : []);
    if (state.failOn && flat.includes(state.failOn)) throw new Error(`failed: ${state.failOn}`);
    if (flat === 'rollback' && state.failRollback) throw new Error('connection lost');
    if (text.includes('rolsuper')) return { rows: [state.login] };
    if (text.includes('set_config')) return { rows: [{ workspace: 'a', tenant: state.tenant, deleting: state.deleting }] };
    return { rows: [{ given: 1 }] };
  };
  class FakeClient {
    query(config: unknown, params?: unknown) {
      try {
        return Promise.resolve({ ...answer(textOf(config), params), fields: [], rowCount: 0, command: 'SELECT' });
      } catch (error) {
        return Promise.reject(error);
      }
    }
    release(destroy?: unknown) {
      state.released.push(destroy);
    }
    on() {
      return this;
    }
  }
  class Pool {
    on() {
      return this;
    }
    query(config: unknown, params?: unknown) {
      return Promise.resolve({ ...answer(textOf(config), params), fields: [], rowCount: 0, command: 'SELECT' });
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
const firstWords = (text: string) => text.split(' ').slice(0, 3).join(' ');

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  state.login = { super: false, bypass: false, owner: false, unheld: 0, policies: 27 };
  state.tenant = true;
  state.deleting = false;
  state.failOn = '';
  state.failRollback = false;
  state.sent = [];
  state.params = [];
  state.released = [];
});
afterEach(() => vi.unstubAllEnvs());

describe('withRequestWorkspace in cloud mode', () => {
  it('runs each statement of getDb() in a transaction of its own that first sets the workspace, and gives the connection back', async () => {
    const { withRequestWorkspace, getDb, currentWorkspaceId } = await load();
    await withRequestWorkspace(
      'a',
      async () => {
        expect(currentWorkspaceId()).toBe('a');
        await getDb().execute(sql`select 1 as one`);
        await getDb().execute(sql`select 2 as two`);
      },
      cloud,
    );
    expect(state.sent.map(firstWords)).toEqual([
      expect.stringContaining('select r.rolsuper'),
      'begin',
      'select set_config($1, $2,',
      'select 1 as',
      'commit',
      'begin',
      'select set_config($1, $2,',
      'select 2 as',
      'commit',
    ]);
    // The workspace and the role are parameters, never text of the statement.
    const setParams = state.params.filter((_, at) => state.sent[at]!.includes('set_config'));
    expect(setParams).toEqual([
      ['app.workspace_id', 'a', 'madison_tenant'],
      ['app.workspace_id', 'a', 'madison_tenant'],
    ]);
    expect(state.released).toEqual([undefined, undefined]);
  });

  it('sets the workspace right after the begin of a drizzle transaction, on one connection', async () => {
    const { withRequestWorkspace, getDb } = await load();
    await withRequestWorkspace(
      'a',
      () =>
        getDb().transaction(async (tx) => {
          await tx.execute(sql`select 1 as one`);
          await tx.execute(sql`select 2 as two`);
        }),
      cloud,
    );
    expect(state.sent.slice(1).map(firstWords)).toEqual(['begin', 'select set_config($1, $2,', 'select 1 as', 'select 2 as', 'commit']);
    expect(state.released).toHaveLength(1);
  });

  it('opens a transaction of its own for a withWorkspace of the same workspace, and refuses another workspace', async () => {
    const { withRequestWorkspace, withWorkspace } = await load();
    await withRequestWorkspace(
      'a',
      async () => {
        await withWorkspace(
          'a',
          async (db) => {
            await db.execute(sql`select 1 as one`);
            await db.execute(sql`select 2 as two`);
          },
          cloud,
        );
        await expect(withWorkspace('b', async () => 'no', cloud)).rejects.toThrow('already in another workspace');
        await expect(withRequestWorkspace('b', async () => 'no', cloud)).rejects.toThrow('already in another workspace');
      },
      cloud,
    );
    const after = state.sent.slice(state.sent.indexOf('begin'));
    expect(after.map(firstWords)).toEqual(['begin', expect.stringContaining('set_config'), 'select 1 as', 'select 2 as', 'commit']);
  });

  it('still holds for work that run starts and does not await (a streamed answer)', async () => {
    const { withRequestWorkspace, getDb } = await load();
    let later: Promise<unknown> = Promise.resolve();
    await withRequestWorkspace(
      'a',
      async () => {
        later = new Promise((resolve) => setTimeout(resolve, 5)).then(() => getDb().execute(sql`select 3 as three`));
      },
      cloud,
    );
    state.sent = [];
    await later;
    expect(state.sent.map(firstWords)).toEqual(['begin', 'select set_config($1, $2,', 'select 3 as', 'commit']);
  });

  it('sends no statement and starts no transaction in a workspace whose delete began meanwhile', async () => {
    const { withRequestWorkspace, getDb } = await load();
    const { isWorkspaceDeleted } = await import('../workspace-deleted');
    const errors: unknown[] = [];
    await withRequestWorkspace(
      'a',
      async () => {
        await getDb().execute(sql`select 1 as given`);
        // The owner deletes the workspace while this request waits for an outside service.
        state.deleting = true;
        state.sent = [];
        await getDb()
          .execute(sql`select 2 as late`)
          .catch((error: unknown) => errors.push(error));
        await getDb()
          .transaction(async (tx) => tx.execute(sql`select 3 as late`))
          .catch((error: unknown) => errors.push(error));
      },
      cloud,
    );
    expect(errors.map(isWorkspaceDeleted)).toEqual([true, true]);
    expect(state.sent.map(firstWords)).toEqual([
      'begin',
      'select set_config($1, $2,',
      'rollback',
      'begin',
      'select set_config($1, $2,',
      'rollback',
    ]);
  });

  it('rolls a failed statement back, and closes a connection that could not roll back', async () => {
    const { withRequestWorkspace, getDb } = await load();
    state.failOn = 'select 9';
    await withRequestWorkspace(
      'a',
      async () => {
        await expect(getDb().execute(sql`select 9 as nine`)).rejects.toThrow();
        state.failRollback = true;
        await expect(getDb().execute(sql`select 9 as nine`)).rejects.toThrow();
      },
      cloud,
    );
    expect(state.sent.filter((text) => text === 'rollback')).toHaveLength(2);
    expect(state.released[0]).toBeUndefined();
    expect(state.released[1]).toBeInstanceOf(Error);
  });

  it('rolls back and closes the connection of a drizzle transaction whose workspace cannot be set', async () => {
    const { withRequestWorkspace, getDb } = await load();
    await withRequestWorkspace(
      'a',
      async () => {
        state.tenant = false;
        await expect(getDb().transaction(async (tx) => tx.execute(sql`select 1 as one`))).rejects.toThrow();
      },
      cloud,
    );
    expect(state.sent.slice(1).map(firstWords)).toEqual(['begin', 'select set_config($1, $2,', 'rollback']);
    expect(state.released).toHaveLength(1);
    expect(state.released[0]).toBeInstanceOf(Error);
  });

  it('closes, not gives back, the connection of a drizzle transaction whose commit failed', async () => {
    const { withRequestWorkspace, getDb } = await load();
    state.failOn = 'commit';
    await withRequestWorkspace(
      'a',
      async () => {
        await expect(getDb().transaction(async (tx) => tx.execute(sql`select 1 as one`))).rejects.toThrow();
      },
      cloud,
    );
    expect(state.released).toHaveLength(1);
    expect(state.released[0]).toBeInstanceOf(Error);
  });

  it('closes the connection of a drizzle transaction whose begin failed, and refuses its handle after the release', async () => {
    const { withRequestWorkspace, getDb } = await load();
    state.failOn = 'begin';
    await withRequestWorkspace(
      'a',
      async () => {
        await expect(getDb().transaction(async (tx) => tx.execute(sql`select 1 as one`))).rejects.toThrow();
      },
      cloud,
    );
    expect(state.released).toHaveLength(1);
    expect(state.released[0]).toBeInstanceOf(Error);

    state.failOn = '';
    state.released = [];
    let kept: (() => Promise<unknown>) | null = null;
    await withRequestWorkspace(
      'a',
      () =>
        getDb().transaction(async (tx) => {
          kept = () => tx.execute(sql`select 7 as late`);
        }),
      cloud,
    );
    await expect(kept!()).rejects.toMatchObject({ cause: expect.objectContaining({ message: expect.stringContaining('has ended') }) });
    expect(state.sent).not.toContain('select 7 as late');
    expect(state.released).toEqual([undefined]);
  });

  it("runs pg's promise form only: no callback, no cursor", async () => {
    const { withRequestWorkspace, getDb } = await load();
    await withRequestWorkspace(
      'a',
      async () => {
        const pool = (getDb() as unknown as { $client: { query: (...args: unknown[]) => Promise<unknown> } }).$client;
        await expect(pool.query('select 1', () => {})).rejects.toThrow('promise form');
        await expect(pool.query({ text: 'select 1', submit: () => {} })).rejects.toThrow('promise form');
        await expect(pool.query({ text: 'select 1', callback: () => {} })).rejects.toThrow('promise form');
      },
      cloud,
    );
    expect(state.sent.filter((text) => text === 'begin')).toEqual([]);
  });

  it('runs nothing for a login that row-level security does not hold', async () => {
    const { withRequestWorkspace, getDb } = await load();
    state.login = { ...state.login, bypass: true };
    await expect(withRequestWorkspace('a', async () => 'ran', cloud)).rejects.toThrow('row-level security');
    state.login = { ...state.login, bypass: false };
    const again = await load();
    state.tenant = false;
    await again.withRequestWorkspace(
      'a',
      async () => {
        await expect(again.getDb().execute(sql`select 1 as one`)).rejects.toMatchObject({
          cause: expect.objectContaining({ message: expect.stringContaining('row-level security') }),
        });
      },
      cloud,
    );
    expect(state.sent).not.toContain('select 1 as one');
    void getDb;
  });

  it('refuses an id that is not a workspace id', async () => {
    const { withRequestWorkspace } = await load();
    await expect(withRequestWorkspace("a'; drop table x; --", async () => 'ran', cloud)).rejects.toThrow('not a workspace id');
  });
});

describe('withRequestWorkspace in a self-hosted install', () => {
  it('only names the workspace and keeps the pool', async () => {
    const { withRequestWorkspace, getDb, currentWorkspaceId } = await load();
    await withRequestWorkspace(
      'a',
      async () => {
        expect(currentWorkspaceId()).toBe('a');
        await getDb().execute(sql`select 1 as one`);
      },
      {},
    );
    expect(state.sent).toEqual(['select 1 as one']);
  });
});
