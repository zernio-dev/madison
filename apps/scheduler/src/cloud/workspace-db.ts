import { drizzle } from 'drizzle-orm/node-postgres';
import { withWorkspace } from '@madison/core/db/client';
import type { SchedulerRuntime } from '../run-scheduled';

/** The part of a pg client that drizzle's node-postgres driver calls. */
export interface QueryClient {
  query(config: unknown, values?: unknown): Promise<unknown>;
}

/**
 * Runs `run` in one transaction of one workspace, on a connection of its own: with row-level security on, the transaction
 * has the workspace set, so its statements read and write only that workspace's rows.
 */
export type InWorkspace = <T>(run: (client: QueryClient) => Promise<T>) => Promise<T>;

/**
 * core's `withWorkspace`, with the client under its transaction. `settings` must say MADISON_MODE=cloud. A sweep runs for
 * minutes, and its workspace can be deleted meanwhile (workspace-exit/delete.ts marks it first and removes its rows last): each
 * transaction asks again (`WorkspaceDeletedError`), so nothing is written under the id of a deleted workspace.
 */
export const workspaceTransactions =
  (workspaceId: string, settings: Record<string, string | undefined>): InWorkspace =>
  (run) =>
    withWorkspace(workspaceId, (db) => run((db as unknown as { session: { client: QueryClient } }).session.client), settings);

const EMPTY = { command: '', rowCount: 0, rows: [], fields: [] };
const ROLLBACK = Symbol('rollback');

const statementOf = (config: unknown): string =>
  (typeof config === 'string' ? config : ((config as { text?: string } | null)?.text ?? '')).trim().toLowerCase();

interface OpenTransaction {
  client: QueryClient;
  finish(commit: boolean): void;
  ended: Promise<void>;
}

/** Opens one `inWorkspace` transaction that stays open until `finish`: drizzle's own `begin` to its `commit` or `rollback`. */
async function openTransaction(inWorkspace: InWorkspace): Promise<OpenTransaction> {
  let finish!: (commit: boolean) => void;
  const decided = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  let ready!: (client: QueryClient) => void;
  const opened = new Promise<QueryClient>((resolve) => {
    ready = resolve;
  });
  const ended = inWorkspace(async (client) => {
    ready(client);
    if (!(await decided)) throw ROLLBACK;
  }).then(
    () => undefined,
    (error: unknown) => {
      if (error !== ROLLBACK) throw error;
    },
  );
  const client = await Promise.race([
    opened,
    ended.then(() => {
      throw new Error('workspace db: the transaction ended before it opened');
    }),
  ]);
  return { client, finish, ended };
}

/**
 * The database of one workspace for a sweep, as `SchedulerRuntime['withDb']`. A sweep calls Zernio for minutes between
 * its queries, longer than a login may stay idle in one transaction, so each statement here runs in a short transaction
 * of its own with the workspace set (`inWorkspace`), and a drizzle transaction of the sweep (`db.transaction`) runs as
 * one such transaction from its `begin` to its `commit` or `rollback`. Like a pg client, it runs one transaction at a time:
 * two at once on one db are not supported (a late `rollback` of one could end the other), and the sweeps run them in turn.
 */
export function workspaceStatementDb(inWorkspace: InWorkspace): SchedulerRuntime['withDb'] {
  return async (query) => {
    let open: OpenTransaction | 'opening' | null = null;
    const client: QueryClient = {
      async query(config, values) {
        const statement = statementOf(config);
        if (statement.startsWith('begin')) {
          // drizzle's `begin isolation level ...`: the transaction here could not keep the clause.
          if (statement !== 'begin') throw new Error(`workspace db: only a plain begin, not ${statement}`);
          if (open) throw new Error('workspace db: a transaction is already open');
          open = 'opening';
          try {
            open = await openTransaction(inWorkspace);
          } catch (error) {
            open = null;
            throw error;
          }
          return EMPTY;
        }
        if (statement === 'commit' || statement === 'rollback') {
          // No open transaction: drizzle rolls back after a commit that failed, which closed it already.
          if (!open || open === 'opening') return EMPTY;
          const current: OpenTransaction = open;
          open = null;
          current.finish(statement === 'commit');
          await current.ended;
          return EMPTY;
        }
        // A plain statement while the transaction opens: one of the same workspace, outside it, as with no transaction.
        if (open === 'opening') return inWorkspace((inner) => inner.query(config, values));
        if (open) return open.client.query(config, values);
        return inWorkspace((inner) => inner.query(config, values));
      },
    };
    return query(drizzle(client as never, { casing: 'snake_case' }));
  };
}
