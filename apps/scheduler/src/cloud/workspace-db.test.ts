import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { workspaceStatementDb, type InWorkspace, type QueryClient } from './workspace-db';

/** A fake `inWorkspace`: each call is one transaction, logged as `tx<n>: <statement>`, ended by `end` or `abort`. */
function fakeWorkspace({ failCommit = false, refuse = false } = {}) {
  const log: string[] = [];
  let count = 0;
  const inWorkspace: InWorkspace = async (run) => {
    if (refuse) throw new Error('withWorkspace: not held');
    const tx = ++count;
    log.push(`tx${tx}: begin`);
    const client: QueryClient = {
      query: async (config) => {
        const text = typeof config === 'string' ? config : (config as { text: string }).text;
        log.push(`tx${tx}: ${text}`);
        return { command: 'SELECT', rowCount: 1, rows: [[1]], fields: [{ name: 'one', dataTypeID: 23 }] };
      },
    };
    try {
      const result = await run(client);
      if (failCommit) throw new Error('commit failed');
      log.push(`tx${tx}: end`);
      return result;
    } catch (error) {
      log.push(`tx${tx}: abort`);
      throw error;
    }
  };
  return { log, inWorkspace };
}

describe('workspaceStatementDb', () => {
  it('runs each statement in a short transaction of its own, with the workspace set', async () => {
    const { log, inWorkspace } = fakeWorkspace();
    await workspaceStatementDb(inWorkspace)(async (db) => {
      await db.execute(sql`select 1`);
      await db.execute(sql`select 2`);
    });
    expect(log).toEqual(['tx1: begin', 'tx1: select 1', 'tx1: end', 'tx2: begin', 'tx2: select 2', 'tx2: end']);
  });

  it('runs a drizzle transaction as one, from its begin to its commit, savepoints included', async () => {
    const { log, inWorkspace } = fakeWorkspace();
    await workspaceStatementDb(inWorkspace)((db) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        await tx.transaction(async (inner) => {
          await inner.execute(sql`select 2`);
        });
      }),
    );
    expect(log).toEqual(['tx1: begin', 'tx1: select 1', 'tx1: savepoint sp1', 'tx1: select 2', 'tx1: release savepoint sp1', 'tx1: end']);
  });

  it('rolls the transaction back when the work throws, and passes the error on', async () => {
    const { log, inWorkspace } = fakeWorkspace();
    await expect(
      workspaceStatementDb(inWorkspace)((db) =>
        db.transaction(async (tx) => {
          await tx.execute(sql`select 1`);
          throw new Error('no');
        }),
      ),
    ).rejects.toThrow('no');
    expect(log).toEqual(['tx1: begin', 'tx1: select 1', 'tx1: abort']);
    // The next statement opens a new transaction.
    await workspaceStatementDb(inWorkspace)((db) => db.execute(sql`select 3`));
    expect(log.slice(3)).toEqual(['tx2: begin', 'tx2: select 3', 'tx2: end']);
  });

  it('fails the work when the commit fails, and when the workspace cannot be opened', async () => {
    const failing = fakeWorkspace({ failCommit: true });
    // drizzle wraps it as a failed `commit`, with the cause.
    const error = await workspaceStatementDb(failing.inWorkspace)((db) => db.transaction(async (tx) => tx.execute(sql`select 1`))).catch(
      (thrown: unknown) => thrown as Error,
    );
    expect((error as Error & { cause?: Error }).cause?.message).toBe('commit failed');
    expect(failing.log).toEqual(['tx1: begin', 'tx1: select 1', 'tx1: abort']);
    const refused = fakeWorkspace({ refuse: true });
    const causeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => 'no error',
        (thrown: Error & { cause?: Error }) => (thrown.cause ?? thrown).message,
      );
    expect(await causeOf(workspaceStatementDb(refused.inWorkspace)((db) => db.execute(sql`select 1`)))).toBe('withWorkspace: not held');
    expect(await causeOf(workspaceStatementDb(refused.inWorkspace)((db) => db.transaction(async (tx) => tx.execute(sql`select 1`))))).toBe(
      'withWorkspace: not held',
    );
  });

  it('lets a late commit or rollback do nothing while a begin opens, and keeps that transaction', async () => {
    const { log, inWorkspace } = fakeWorkspace();
    await workspaceStatementDb(inWorkspace)(async (db) => {
      const client = (db as unknown as { $client: QueryClient }).$client;
      const opening = client.query('begin');
      // drizzle's rollback after a commit that failed, while the next begin still opens: nothing to end.
      await client.query('rollback');
      await client.query('commit');
      await opening;
      await client.query('select 1');
      await client.query('commit');
    });
    expect(log).toEqual(['tx1: begin', 'tx1: select 1', 'tx1: end']);
  });

  it('refuses a second begin while one opens, and a begin with a clause', async () => {
    const { inWorkspace } = fakeWorkspace();
    const twice = workspaceStatementDb(inWorkspace)((db) =>
      Promise.all([db.transaction(async (tx) => tx.execute(sql`select 1`)), db.transaction(async (tx) => tx.execute(sql`select 2`))]),
    );
    const error = await twice.catch((thrown: Error & { cause?: Error }) => (thrown.cause ?? thrown).message);
    expect(error).toContain('already open');
    const clause = await workspaceStatementDb(inWorkspace)((db) =>
      db.transaction(async (tx) => tx.execute(sql`select 1`), { isolationLevel: 'serializable' }),
    ).catch((thrown: Error & { cause?: Error }) => (thrown.cause ?? thrown).message);
    expect(clause).toContain('only a plain begin');
  });

  it("reaches the client under core's withWorkspace transaction (drizzle's session.client)", async () => {
    const statements: string[] = [];
    const client = {
      query: async (config: unknown) => {
        statements.push(typeof config === 'string' ? config : (config as { text: string }).text);
        return { command: 'SELECT', rowCount: 0, rows: [], fields: [] };
      },
    };
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const real = drizzle(client as never);
    vi.doMock('@madison/core/db/client', () => ({
      withWorkspace: async (_id: string, run: (db: unknown) => Promise<unknown>) => real.transaction((tx) => run(tx)),
    }));
    try {
      vi.resetModules();
      const { workspaceTransactions } = await import('./workspace-db');
      await workspaceTransactions('acme', { MADISON_MODE: 'cloud' })((inner) => inner.query('select 7'));
      expect(statements).toEqual(['begin', 'select 7', 'commit']);
    } finally {
      vi.doUnmock('@madison/core/db/client');
      vi.resetModules();
    }
  });

  it('gives the rows back as drizzle reads them', async () => {
    const { inWorkspace } = fakeWorkspace();
    const run = vi.fn(
      async (db: Parameters<Parameters<ReturnType<typeof workspaceStatementDb>>[0]>[0]) => (await db.execute(sql`select 1 as one`)).rows,
    );
    expect(await workspaceStatementDb(inWorkspace)(run)).toEqual([[1]]);
  });
});
