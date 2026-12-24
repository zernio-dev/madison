import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDb } from '@madison/core/db/client';
import { migrateDatabase } from '@madison/core/db/migrate';
import { withRequestDatabase } from '@madison/core/db/request-database';
import { MADISON_ROLES, roleStatements, tenantStatements } from '@madison/core/db/roles';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { SweepOverError, type TakenTurn, takeSweepTurn, whileSweepRuns } from '@madison/core/madison/repositories/sweep-turns.repository';
import { finishSweep } from '@madison/core/madison/repositories/sweeps.repository';
import type { MadisonDb, SweepKind } from '@madison/core/madison/types';
import { workspaceStatementDb, workspaceTransactions } from './workspace-db';

/** A Postgres server this test may create a database and roles on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;
const CLOUD = { MADISON_MODE: 'cloud' };

/** A promise that the test ends by hand. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

/**
 * Queue messages at the same moment, each with connections of its own, as the Worker gives them: the login that row-level security holds,
 * and one short transaction for each step. So the locks really wait here; sweep-turns.test.ts has one connection.
 */
describe.skipIf(!SERVER_URL && !process.env.CI)('the turns of queue messages on a real Postgres', { timeout: 30_000 }, () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const password = randomBytes(18).toString('hex');
  const held = {
    ...MADISON_ROLES.find((role) => role.name === 'madison_scheduler')!,
    name: `madison_turns_${randomBytes(6).toString('hex')}`,
  };
  const urlOf = (database: string, user?: string) =>
    Object.assign(new URL(SERVER_URL!), { pathname: `/${database}` }, user ? { username: user, password } : {}).href;
  /** As the server's own login, which sees the rows of every workspace. */
  const asServer = async <T extends Record<string, unknown>>(statements: string[], url = urlOf(name)): Promise<T[]> => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      let rows: T[] = [];
      for (const statement of statements) rows = (await client.query<T>(statement)).rows;
      return rows;
    } finally {
      await client.end();
    }
  };

  /** The work of one message, in the workspace's database with a pool of its own. */
  const message = <T>(workspaceId: string, run: (db: MadisonDb) => Promise<T>): Promise<T> =>
    withRequestDatabase(
      urlOf(name, held.name),
      async () => {
        try {
          return await workspaceStatementDb(workspaceTransactions(workspaceId, CLOUD))((db) => run(db as unknown as MadisonDb));
        } finally {
          await (getDb() as unknown as { $client: Pool }).$client.end();
        }
      },
      undefined,
      2,
    );
  const since = new Date(Date.now() - 60_000);
  const take = (
    db: MadisonDb,
    {
      workspaceId = 'acme',
      customerId,
      id,
      again = false,
      kind = 'hourly',
    }: Record<'customerId' | 'id', string> & {
      workspaceId?: string;
      again?: boolean;
      kind?: SweepKind;
    },
  ): Promise<TakenTurn> =>
    takeSweepTurn(db, {
      workspaceId,
      customerId,
      kind,
      trigger: 'cron',
      now: new Date(),
      olderThan: new Date(Date.now() - 20 * 60_000),
      turn: { messageId: id, again, since },
    });
  /** Stores the results of a run. `meanwhile` goes while the run holds its row. */
  const store = (db: MadisonDb, sweepId: string, { workspaceId = 'acme', meanwhile = async () => {} } = {}) =>
    whileSweepRuns(db, { workspaceId, sweepId }, async (tx) => {
      await meanwhile();
      await finishSweep(tx, { workspaceId, sweepId, status: 'ok', finishedAt: new Date(), summary: null, report: null, error: null });
      return 'stored' as const;
    }).catch((error: unknown) => {
      if (error instanceof SweepOverError) return 'over' as const;
      throw error;
    });
  const rowsOf = (customerId: string) =>
    asServer<{ id: string; workspace_id: string; status: string }>([
      `select id, workspace_id, status from madison_sweeps where customer_id = '${customerId}' order by workspace_id, status, id`,
    ]);
  const waitsForLock = () =>
    vi.waitFor(
      async () => {
        const [row] = await asServer<{ n: number }>([
          `select count(*)::int as n from pg_stat_activity where usename = '${held.name}' and wait_event_type = 'Lock'`,
        ]);
        expect(row!.n).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 50 },
    );

  beforeAll(async () => {
    await asServer([`CREATE DATABASE ${name}`, ...roleStatements(held, `'${password}'`)], SERVER_URL!);
    // Another test file can make the shared role `madison_tenant` at the same moment: then once more.
    await asServer(tenantStatements([held]), SERVER_URL!).catch(() => asServer(tenantStatements([held]), SERVER_URL!));
    await migrateDatabase({ DATABASE_URL: urlOf(name), MADISON_MIGRATE_ON_START: '1' });
  }, 60_000);
  afterAll(async () => {
    await asServer([`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`, `DROP ROLE IF EXISTS ${held.name}`], SERVER_URL!);
  });

  it('gives one ad account to exactly one of the messages that ask at the same moment, whatever their kind', async () => {
    const kinds: SweepKind[] = ['hourly', 'daily', 'hourly', 'weekly'];
    for (let round = 0; round < 10; round += 1) {
      const customerId = `one-${round}`;
      const turns = await Promise.all(kinds.map((kind, index) => message('acme', (db) => take(db, { customerId, id: `m${index}`, kind }))));
      expect(turns.map(({ state }) => state).sort()).toEqual(['busy', 'busy', 'busy', 'taken']);
      const won = turns.find((turn) => turn.state === 'taken')!;
      expect(await rowsOf(customerId)).toEqual([{ id: won.sweepId, workspace_id: 'acme', status: 'running' }]);
    }
  });

  it('is busy at once while another message takes the ad account, and waits for nothing', async () => {
    const other = new Client({ connectionString: urlOf(name) });
    await other.connect();
    try {
      await other.query('begin');
      await other.query(`select pg_advisory_xact_lock(hashtext('madison_sweep'), hashtext('acme:taking'))`);
      expect(await message('acme', (db) => take(db, { customerId: 'taking', id: 'm1' }))).toMatchObject({ state: 'busy', runningId: null });
      // The same ad account in another workspace has a lock of its own.
      expect(await message('bikes', (db) => take(db, { workspaceId: 'bikes', customerId: 'taking', id: 'm2' }))).toMatchObject({
        state: 'taken',
      });
      await other.query('commit');
    } finally {
      await other.end();
    }
    expect(await message('acme', (db) => take(db, { customerId: 'taking', id: 'm1', again: true }))).toMatchObject({ state: 'taken' });
  });

  it('runs two workspaces with the same ad account at the same moment, and each reads and writes only its own rows', async () => {
    const workspaces = ['acme', 'bikes'];
    for (let round = 0; round < 10; round += 1) {
      const customerId = `both-${round}`;
      const bothRun = gate();
      let running = 0;
      const runs = await Promise.all(
        workspaces.map((workspaceId) =>
          message(workspaceId, async (db) => {
            const turn = await take(db, { workspaceId, customerId, id: 'm1' });
            if (turn.state !== 'taken') throw new Error(`not taken: ${turn.state}`);
            if (++running === workspaces.length) bothRun.open();
            await bothRun.passed;
            // No filter on the workspace: the login shows this one only.
            const seen = await db
              .select({ id: madisonSweeps.id, workspaceId: madisonSweeps.workspaceId })
              .from(madisonSweeps)
              .where(eq(madisonSweeps.customerId, customerId));
            return { id: turn.sweepId, seen, stored: await store(db, turn.sweepId, { workspaceId }) };
          }),
        ),
      );
      for (const [index, workspaceId] of workspaces.entries())
        expect(runs[index]).toEqual({ id: runs[index]!.id, seen: [{ id: runs[index]!.id, workspaceId }], stored: 'stored' });
      expect(await rowsOf(customerId)).toEqual(
        workspaces.map((workspace_id, index) => ({ id: runs[index]!.id, workspace_id, status: 'ok' })),
      );
    }
  });

  it('cannot store the run of another workspace, also with its id', async () => {
    const turn = await message('acme', (db) => take(db, { customerId: 'foreign', id: 'm1' }));
    if (turn.state !== 'taken') throw new Error(`not taken: ${turn.state}`);
    expect(await message('bikes', (db) => store(db, turn.sweepId, { workspaceId: 'acme' }))).toBe('over');
    expect(await rowsOf('foreign')).toEqual([{ id: turn.sweepId, workspace_id: 'acme', status: 'running' }]);
  });

  it('lets a second delivery wait for a first run that stores at that moment, and then run nothing', async () => {
    const customerId = 'stores';
    const [stores, mayEnd] = [gate(), gate()];
    const first = message('acme', async (db) => {
      const turn = await take(db, { customerId, id: 'm1' });
      if (turn.state !== 'taken') throw new Error(`not taken: ${turn.state}`);
      return store(db, turn.sweepId, {
        meanwhile: async () => {
          stores.open();
          await mayEnd.passed;
        },
      });
    });
    await stores.passed;
    const second = message('acme', (db) => take(db, { customerId, id: 'm1', again: true }));
    await waitsForLock().finally(mayEnd.open);
    expect(await first).toBe('stored');
    expect((await second).state).toBe('ended');
    expect((await rowsOf(customerId)).map(({ status }) => status)).toEqual(['ok']);
  });

  it('stores once when a cut run and its second delivery go on at the same moment', async () => {
    for (let round = 0; round < 10; round += 1) {
      const customerId = `cut-${round}`;
      const cut = await message('acme', (db) => take(db, { customerId, id: 'm1' }));
      if (cut.state !== 'taken') throw new Error(`not taken: ${cut.state}`);
      const [late, again] = await Promise.all([
        message('acme', (db) => store(db, cut.sweepId)),
        message('acme', async (db) => {
          const turn = await take(db, { customerId, id: 'm1', again: true });
          return turn.state === 'taken' ? store(db, turn.sweepId) : turn.state;
        }),
      ]);
      expect([
        ['stored', 'ended'],
        ['over', 'stored'],
      ]).toContainEqual([late, again]);
      expect((await rowsOf(customerId)).filter(({ status }) => status === 'ok')).toHaveLength(1);
      expect((await rowsOf(customerId)).filter(({ status }) => status === 'running')).toEqual([]);
    }
  });
});
