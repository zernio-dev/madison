import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { logger } from '@madison/core/logger';
import { cloudMode } from '../madison/install-mode';
import { requestDatabase } from './request-database';
import { ErrorCodes } from '../api/error-codes';
import { ApiError } from '../api/errors';
import { WorkspaceDeletedError } from './workspace-deleted';
import { TENANT_ROLE, WORKSPACE_ID_PATTERN, WORKSPACE_POLICY, WORKSPACE_SETTING } from './workspace-setting';

/**
 * Madison's own Postgres database, through Drizzle with snake_case columns as Zernio uses.
 * No schema is passed: Madison reads with the query builder only, never `db.query`.
 */
export type Database = NodePgDatabase;

/** The pool's connection string. */
const DATABASE_URL_ENV = 'DATABASE_URL';

// A hosted Postgres can ask that no connection outlive 24 hours; an hour, as Zernio's pools.
const POOL_CONNECTION_LIFETIME_SECONDS = 3600;
const POOL_CHECKOUT_TIMEOUT_MS = 10_000;
// A query that gets no answer fails after this, as in Zernio's pools, instead of holding its connection forever.
const CLIENT_QUERY_TIMEOUT_MS = 60_000;
const POOL_IDLE_TIMEOUT_MS = 5_000;
/** The message pg gives a query that `query_timeout` stopped waiting for. */
const QUERY_TIMEOUT_MESSAGE = 'Query read timeout';

let pooled: Database | undefined;

function isQueryTimeout(error: unknown): boolean {
  return (error as { message?: unknown } | null)?.message === QUERY_TIMEOUT_MESSAGE;
}

/**
 * After a query timeout the server may still run the query, and pg keeps it as the connection's active query, so
 * the next query on that connection waits behind it. pg-pool already drops a connection whose `pool.query` failed;
 * a checked-out connection (a transaction) goes back to the pool as is, so it is ended here instead. As Zernio's
 * `discardOnQueryTimeout`. In a Drizzle transaction the rollback then fails on the ended connection and Drizzle throws
 * that error instead of the timeout, so the timeout is logged here. Covers the promise form and a trailing callback,
 * the two forms Drizzle and pg-pool use; a callback inside a query config object and a Submittable are not covered.
 */
function discardOnQueryTimeout(client: PoolClient): void {
  const query = client.query.bind(client) as unknown as (...args: unknown[]) => unknown;
  let discarded = false;
  const discard = (error: unknown) => {
    if (!isQueryTimeout(error) || discarded) return;
    discarded = true;
    logger.warn('Postgres query timed out: connection discarded', { error, queryTimeoutMs: CLIENT_QUERY_TIMEOUT_MS });
    client.end().catch(() => {});
  };
  client.query = ((...args: unknown[]) => {
    const last = args.at(-1);
    if (typeof last === 'function') {
      args[args.length - 1] = (error: unknown, ...results: unknown[]) => {
        try {
          (last as (...callbackArgs: unknown[]) => void)(error, ...results);
        } finally {
          discard(error);
        }
      };
    }
    const result = query(...args);
    if (typeof (result as { then?: unknown } | null)?.then === 'function') (result as Promise<unknown>).catch(discard);
    return result;
  }) as unknown as PoolClient['query'];
}

// A Worker can hold 6 open connections at once per request; a request's own pool stays under that.
const REQUEST_POOL_MAX = 5;

/** Cloudflare's words for a socket that is closed already. On an idle connection nothing is lost: no query runs on it. */
const isClosedSocket = (error: Error): boolean => error.message === 'This socket has been closed.';

/** Exported for tests: the pool behind poolDatabase() and requestPoolDatabase(). `max` is pg's default (10) unless given. */
export function createPool(connectionString: string, max?: number): Pool {
  const pool = new Pool({
    connectionString,
    ...(max === undefined ? {} : { max }),
    connectionTimeoutMillis: POOL_CHECKOUT_TIMEOUT_MS,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    query_timeout: CLIENT_QUERY_TIMEOUT_MS,
    maxLifetimeSeconds: POOL_CONNECTION_LIFETIME_SECONDS,
  });
  // A server-terminated session (timeout, failover, maintenance) emits 'error'. pg-pool listens only on
  // idle connections and re-emits their errors on the pool; with no listener on the pool, or on a checked-out
  // connection, that 'error' event is uncaught and kills the process. Log it and go on: the next checkout opens a
  // new connection.
  const inUse = new WeakSet<PoolClient>();
  pool.on('acquire', (client) => inUse.add(client));
  pool.on('release', (_error, client) => inUse.delete(client));
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      if (inUse.has(client) || !isClosedSocket(error)) logger.warn('Postgres connection lost', { error });
    });
    discardOnQueryTimeout(client);
  });
  // Only an idle connection gets here.
  pool.on('error', (error) => {
    if (!isClosedSocket(error)) logger.warn('Postgres idle connection lost', { error });
  });
  return pool;
}

function poolDatabase(): Database {
  // A Worker must not keep one pool for all its requests, even with DATABASE_URL set: its requests come through
  // withRequestDatabase (request-database.ts) instead.
  if (globalThis.navigator?.userAgent === 'Cloudflare-Workers')
    throw new Error('getDb() on Workers runs only inside withRequestDatabase: a pool must not serve two requests');
  const connectionString = process.env[DATABASE_URL_ENV];
  if (!connectionString) throw new Error(`${DATABASE_URL_ENV} is not set: Madison has no database to open`);
  return drizzle(createPool(connectionString), { casing: 'snake_case' });
}

/** The pool of one request on Workers (request-database.ts), on Hyperdrive's connection string. */
function requestPoolDatabase(connectionString: string, connections = REQUEST_POOL_MAX): Database {
  return drizzle(createPool(connectionString, connections), { casing: 'snake_case' });
}

/** One pool per process, or on Workers the pool of the current request (request-database.ts). */
function pool(): Database {
  const perRequest = requestDatabase(requestPoolDatabase);
  if (perRequest) return perRequest;
  pooled ??= poolDatabase();
  return pooled;
}

/** The pg pool behind `pool()`, where withWorkspace takes a connection of its own. */
function pgPoolOf(db: Database): Pool {
  return (db as unknown as { $client: Pool }).$client;
}

/**
 * The workspace that `withWorkspace` runs in, and in a hosted Madison with many workspaces its transaction. `open` turns
 * false when `withWorkspace` ends: work that it started and did not await keeps this scope, and must not use it then.
 */
type WorkspaceScope = {
  workspaceId: string;
  transaction: Database | null;
  /** A request's workspace in a hosted Madison (`withRequestWorkspace`): each statement in a short transaction of its own. */
  statements?: Database;
  open: boolean;
};
// A bundler can put this module in more than one chunk (vinext builds the RSC and SSR code apart): one store for all
// copies, kept on globalThis under a registered symbol, so a scope set by one copy is seen by `getDb()` of another.
const SCOPE_KEY = Symbol.for('madison.db.workspace-scope');
const scopeGlobals = globalThis as { [SCOPE_KEY]?: AsyncLocalStorage<WorkspaceScope> };
const workspaceScope = (scopeGlobals[SCOPE_KEY] ??= new AsyncLocalStorage<WorkspaceScope>());

/**
 * The database for this runtime: one pool per process. Inside `withWorkspace` of a hosted Madison with many workspaces
 * (MADISON_MODE=cloud), the transaction of that workspace instead. After that `withWorkspace` has ended it throws: its
 * connection may already serve another workspace.
 */
export function getDb(): Database {
  const scope = workspaceScope.getStore();
  if (scope?.statements) return scope.statements;
  if (!scope?.transaction) return pool();
  if (!scope.open) throw new Error(ENDED);
  return scope.transaction;
}

declare const workspaceBrand: unique symbol;
/** The database of one workspace: only `withWorkspace` gives one. */
export type WorkspaceDb = Database & { readonly [workspaceBrand]: true };

/** The workspace that the caller runs in (`withWorkspace`), or null outside one. */
export function currentWorkspaceId(): string | null {
  const scope = workspaceScope.getStore();
  return scope?.open ? scope.workspaceId : null;
}

/**
 * Whether the caller is inside the transaction of a hosted workspace, which another `withWorkspace` would join. Work that needs a
 * transaction of its own, or that calls an outside service between two, must not run there.
 */
export function inWorkspaceTransaction(): boolean {
  const scope = workspaceScope.getStore();
  return scope?.open === true && scope.transaction !== null;
}

/**
 * True for a workspace that is being deleted. Else false, and the transaction shares the workspace's lock until it ends, so that the
 * delete can wait for it (`waitForOpenWork`). `madison_workspaces` has no row-level security: this reads the row whatever the setting.
 */
const closedToWork = (workspaceId: string) =>
  sql`case when exists (select 1 from madison_workspaces w where w.id = ${workspaceId} and w.status = 'deleting') then true
    else pg_advisory_xact_lock_shared(hashtext('madison_workspace'), hashtext(${workspaceId})) is null end`;

/**
 * For the delete of a workspace that is marked `deleting`, before it removes the rows: waits for every transaction that opened the
 * workspace before the mark, so that it also removes what they wrote. None can open it after the mark: `closedToWork` refuses them
 * before it asks for the lock, so nothing queues behind this wait. After `limit` it throws, and the delete can run again.
 */
export async function waitForOpenWork(db: Pick<Database, 'execute'>, workspaceId: string, limit = '15s'): Promise<void> {
  await db.execute(sql`select set_config('lock_timeout', ${limit}, true)`);
  try {
    await db.execute(sql`select pg_advisory_xact_lock(hashtext('madison_workspace'), hashtext(${workspaceId}))`);
  } catch (error) {
    if (!isLockTimeout(error)) throw error;
    throw new ApiError({
      code: ErrorCodes.TEMPORARILY_UNAVAILABLE,
      status: 503,
      message: 'Something of this workspace still runs. Try again in a minute.',
    });
  }
}

/** Postgres' lock_not_available, also under the error that drizzle puts around it. */
function isLockTimeout(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause)
    if ((current as { code?: unknown }).code === '55P03') return true;
  return false;
}

/** How long a passed check of the login and the policies holds before it runs again. */
const LOGIN_CHECK_MS = 60_000;

const NOT_HELD =
  `MADISON_MODE=cloud needs a database login that row-level security holds: a member of ${TENANT_ROLE}, not a superuser, ` +
  'without BYPASSRLS, and not the owner of the tables, on a database where every workspace table has its policy ' +
  '(packages/core/db/README.md › Row-level security)';

/**
 * A login that row-level security holds: not a superuser, without BYPASSRLS, and not the tables' owner (whom the policies
 * do not hold); and a database where every table with workspace_id has row-level security on
 * and its policy, and no other (migration 0015). A passed check holds for LOGIN_CHECK_MS. Only that it passed is kept, and never a check
 * that still runs: the request that began it can stop, and all the others would wait for an answer that never comes. The
 * membership of `madison_tenant` is checked again in each transaction (withWorkspace), so a REVOKE counts at once.
 */
let heldLoginAt: number | null = null;
async function assertHeldLogin(now = Date.now()): Promise<void> {
  if (heldLoginAt !== null && now - heldLoginAt < LOGIN_CHECK_MS) return;
  const {
    rows: [login],
  } = await pool().execute(
    sql`select r.rolsuper as super, r.rolbypassrls as bypass,
           exists (select 1 from pg_class c where c.relname = 'madison_state' and c.relnamespace = 'public'::regnamespace
             and pg_has_role(current_user, c.relowner, 'member')) as owner,
           (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
             and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)
             and (not c.relrowsecurity
               or not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = ${WORKSPACE_POLICY})
               or (select count(*) from pg_policy p where p.polrelid = c.oid) <> 1))::int as unheld,
           (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
             where c.relnamespace = 'public'::regnamespace and p.polname = ${WORKSPACE_POLICY})::int as policies
         from pg_roles r where r.rolname = current_user`,
  );
  if (!login || login.super || login.bypass || login.owner || login.unheld !== 0 || !((login.policies as number) > 0))
    throw new Error(NOT_HELD);
  heldLoginAt = now;
}

/**
 * Runs `run` in one workspace. In a hosted Madison with many workspaces (MADISON_MODE=cloud) that is one transaction that
 * first sets `app.workspace_id` for itself only (`set_config(..., true)`, which works through a pooler in transaction
 * mode): its login, which must be held by row-level security (checked before, and its membership in the transaction), then reads and writes only that workspace's
 * rows (schema-helpers.ts › workspaceRowSecurity), and `getDb()` gives the transaction to all the code under `run`.
 * Elsewhere (a self-hosted install) it only names the workspace and uses the pool, as before.
 *
 * Inside it, a second `withWorkspace` of the same workspace joins it, and one of another workspace throws. Work that
 * `run` starts and does not await must not use the database: the transaction ends when `run` does, and `getDb()` there
 * throws, as do the handle `run` got and a query built before the end and sent after it. Being one transaction, `run` must stay short: the login roles end a session idle in a transaction after 60 s,
 * one failed query fails the rest, and its writes show to others only at the end. Code that calls an outside service
 * between queries, or catches a failed query and goes on, needs its own shorter `withWorkspace` calls.
 *
 * A workspace that is being deleted throws `WorkspaceDeletedError` (workspace-deleted.ts): work that began before its delete writes nothing after it.
 * `deleting: true` opens it all the same, for the few that must: the delete itself, the limits, the rotation of the keys.
 */
export async function withWorkspace<T>(
  workspaceId: string,
  run: (db: WorkspaceDb) => Promise<T>,
  settings: Record<string, string | undefined> = process.env,
  { deleting = false }: { deleting?: boolean } = {},
): Promise<T> {
  if (!WORKSPACE_ID_PATTERN.test(workspaceId)) throw new Error('withWorkspace: not a workspace id');
  const current = workspaceScope.getStore();
  if (current?.open) {
    if (current.workspaceId !== workspaceId) throw new Error('withWorkspace: already in another workspace');
    // In a request's workspace (`withRequestWorkspace`) it opens a transaction of its own, as `run` expects one.
    if (!current.statements) return run(getDb() as WorkspaceDb);
  }
  const inScope = async (scope: WorkspaceScope, db: Database) => {
    try {
      return await workspaceScope.run(scope, () => run(db as WorkspaceDb));
    } finally {
      scope.open = false;
    }
  };
  if (!cloudMode(settings)) return inScope({ workspaceId, transaction: null, open: true }, pool());
  await assertHeldLogin();
  // A connection of its own, whose queries throw once the transaction has ended: a query that `run` built and did not
  // await reaches the connection only then, when the pool may already have given it to another workspace.
  const client = await pgPoolOf(pool()).connect();
  let usable = true;
  const guarded = new Proxy(client, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (key === 'query')
        return (...args: unknown[]) => {
          if (!usable) throw new Error(ENDED);
          return (value as (...queryArgs: unknown[]) => unknown).apply(target, args);
        };
      return typeof value === 'function' ? (value as (...callArgs: unknown[]) => unknown).bind(target) : value;
    },
  });
  let ok = false;
  try {
    const result = await drizzle(guarded, { casing: 'snake_case' }).transaction(async (transaction) => {
      const {
        rows: [set],
      } = await transaction.execute(
        sql`select set_config(${WORKSPACE_SETTING}, ${workspaceId}, true) as workspace,
              exists (select 1 from pg_roles t where t.rolname = ${TENANT_ROLE} and pg_has_role(session_user, t.oid, 'member')) as tenant,
              ${deleting ? sql`false` : closedToWork(workspaceId)} as deleting`,
      );
      if (!set?.tenant) throw new Error(NOT_HELD);
      if (set.deleting) throw new WorkspaceDeletedError();
      const scope: WorkspaceScope = { workspaceId, transaction: null, open: true };
      // A handle kept by work that was not awaited must not be used after the end either: every use of it then throws.
      scope.transaction = new Proxy(transaction as unknown as Database, {
        get(target, key) {
          if (key === 'then') return undefined;
          if (!scope.open) throw new Error(ENDED);
          return Reflect.get(target, key) as unknown;
        },
      });
      return inScope(scope, scope.transaction);
    });
    ok = true;
    return result;
  } finally {
    usable = false;
    // After a failure the connection may be in any state: it is closed, not given back.
    client.release(!ok);
  }
}

const ENDED = 'the workspace transaction has ended; await the work inside withWorkspace';

/**
 * The tenant check, the workspace setting and whether the workspace is being deleted (`closedToWork`, as text), at the start of
 * each transaction of a request's workspace.
 */
const OPEN_WORKSPACE = `select set_config($1, $2, true) as workspace,
  exists (select 1 from pg_roles t where t.rolname = $3 and pg_has_role(session_user, t.oid, 'member')) as tenant,
  case when exists (select 1 from madison_workspaces w where w.id = $2 and w.status = 'deleting') then true
    else pg_advisory_xact_lock_shared(hashtext('madison_workspace'), hashtext($2)) is null end as deleting`;

const textOf = (query: unknown): string =>
  typeof query === 'string'
    ? query
    : typeof (query as { text?: unknown } | null)?.text === 'string'
      ? (query as { text: string }).text
      : '';

async function openWorkspace(client: PoolClient, workspaceId: string): Promise<void> {
  const {
    rows: [set],
  } = await client.query<{ tenant: boolean; deleting: boolean }>(OPEN_WORKSPACE, [WORKSPACE_SETTING, workspaceId, TENANT_ROLE]);
  if (!set?.tenant) throw new Error(NOT_HELD);
  if (set.deleting) throw new WorkspaceDeletedError();
}

/**
 * Only pg's promise form: a callback or a cursor (a Submittable) returns before its rows are read, and the workspace's
 * transaction would end, or the connection go back, under it.
 */
function refuseOtherForms(args: unknown[]): void {
  const config = args[0] as { submit?: unknown; callback?: unknown } | null;
  if (typeof args.at(-1) === 'function' || typeof config?.submit === 'function' || typeof config?.callback === 'function')
    throw new Error("a request's workspace runs pg's promise form of query only");
}

/**
 * The pg pool of a request's workspace: every query that the pool runs is one transaction of its own that first sets the
 * workspace (as a self-hosted pool runs each query on its own); a transaction of drizzle (`db.transaction`, on a connection
 * of its own) sets it right after its `begin`. No connection is held between queries, so the request may call outside
 * services, stream its answer and take its time.
 */
function workspacePool(pgPool: Pool, workspaceId: string): Pool {
  const bound = (target: object, key: PropertyKey) => {
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
  };
  const query = async (...args: unknown[]) => {
    refuseOtherForms(args);
    const client = await pgPool.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin');
      await openWorkspace(client, workspaceId);
      const result: unknown = await (client.query as (...queryArgs: unknown[]) => Promise<unknown>)(...args);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch((rollbackError: unknown) => {
        broken = rollbackError instanceof Error ? rollbackError : new Error('rollback failed');
      });
      throw error;
    } finally {
      // A connection that could not roll back is closed, not given back.
      client.release(broken);
    }
  };
  const connect = async () => {
    const client = await pgPool.connect();
    // A connection whose begin, commit or rollback failed may be in the middle of a transaction: it is closed, not given back.
    let broken: Error | undefined;
    let released = false;
    // drizzle's own begin: the first statement on the connection. A later `begin` inside its transaction is no new one.
    let begun = false;
    const release = (error?: Error | boolean) => {
      if (released) return;
      released = true;
      client.release(broken ?? error);
    };
    return new Proxy(client, {
      get(target, key) {
        if (key === 'release') return release;
        if (key !== 'query') return bound(target, key);
        return async (...args: unknown[]) => {
          // A statement sent after the release would run on a connection that may serve another workspace by then.
          if (released) throw new Error(ENDED);
          refuseOtherForms(args);
          const text = textOf(args[0]);
          const opening = !begun && /^\s*begin\b/i.test(text);
          begun = true;
          let result: unknown;
          try {
            result = await (target.query as (...queryArgs: unknown[]) => Promise<unknown>)(...args);
          } catch (error) {
            if (/^\s*(begin|commit|rollback)\b/i.test(text)) broken = error instanceof Error ? error : new Error('query failed');
            // drizzle sends its begin before its own try: it does not release when the begin call throws.
            if (opening) release(broken);
            throw error;
          }
          if (opening) {
            try {
              await openWorkspace(target, workspaceId);
            } catch (error) {
              // drizzle sends its begin before its own try: it neither rolls back nor releases when the begin call throws.
              await target.query('rollback').catch((rollbackError: unknown) => {
                broken = rollbackError instanceof Error ? rollbackError : new Error('rollback failed');
              });
              release(error instanceof Error ? error : new Error('the workspace was not set'));
              throw error;
            }
          }
          return result;
        };
      },
    });
  };
  return new Proxy(pgPool, {
    get(target, key) {
      if (key === 'query') return query;
      if (key === 'connect') return connect;
      return bound(target, key);
    },
  });
}

/**
 * Runs `run`, a request of a hosted Madison with many workspaces (MADISON_MODE=cloud), in the workspace of its signed-in
 * person: `getDb()` under it reads and writes only that workspace's rows, each statement in a short transaction of its
 * own (`workspacePool`), and a `withWorkspace` of the same workspace under it opens one transaction of its own. Unlike
 * `withWorkspace`, it holds no connection, so `run` may wait and call outside services, and the scope still holds for
 * work that `run` starts and does not await (a streamed answer). A callback that something outside calls later (the `pull`
 * of a stream) is outside it: there the pool reads no workspace's rows. Its login must be held by row-level security, as for `withWorkspace`.
 * Elsewhere (a self-hosted install) it only names the workspace.
 */
export async function withRequestWorkspace<T>(
  workspaceId: string,
  run: () => Promise<T>,
  settings: Record<string, string | undefined> = process.env,
): Promise<T> {
  if (!WORKSPACE_ID_PATTERN.test(workspaceId)) throw new Error('withRequestWorkspace: not a workspace id');
  const current = workspaceScope.getStore();
  if (current?.open) {
    if (current.workspaceId !== workspaceId) throw new Error('withRequestWorkspace: already in another workspace');
    return run();
  }
  if (!cloudMode(settings)) return workspaceScope.run({ workspaceId, transaction: null, open: true }, run);
  await assertHeldLogin();
  const statements = drizzle(workspacePool(pgPoolOf(pool()), workspaceId), { casing: 'snake_case' });
  return workspaceScope.run({ workspaceId, transaction: null, statements, open: true }, run);
}

/**
 * A handle that asks `resolve` (`getDb` unless given) again at each use, for an object that is built once and kept, such
 * as better-auth's adapter. On Workers each request has its own pool, so a handle taken in one request must not serve
 * the next. It has no set, ownKeys or spread: use it only to call the database.
 */
export function liveDatabase(resolve: () => Database = getDb): Database {
  return new Proxy({} as Database, {
    get(_target, key) {
      const db = resolve();
      const value: unknown = Reflect.get(db, key, db);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(db) : value;
    },
    has: (_target, key) => Reflect.has(resolve(), key),
    getPrototypeOf: () => Reflect.getPrototypeOf(resolve()),
  });
}
