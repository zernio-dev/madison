import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * One database per request, for a runtime that must not share a connection between requests: Cloudflare Workers.
 * There, a socket opened for one request fails in the next one ("Cannot perform I/O on behalf of a different
 * request"), so the process pool of `getDb()` cannot work. Hyperdrive keeps the real connections warm, so a new pool
 * per request costs little. The Worker entry (apps/web/worker/index.ts) wraps each request in
 * `withRequestDatabase(<the HYPERDRIVE binding>.connectionString, ...)`; `getDb()` then opens this request's pool on first use.
 * A self-hosted install never sets a scope and keeps its one pool per process.
 */
interface RequestScope {
  connectionString: string;
  /** The most connections of `database` at a time. Absent: as many as a request may have. */
  connections?: number;
  database?: unknown;
  /** The staff login's connection string (a second Hyperdrive binding), when the Worker has one: limits/pg.ts getStaffDb. */
  staffConnectionString?: string;
  staffDatabase?: unknown;
}

// A bundler can put this module in more than one chunk (vinext builds the RSC and SSR code apart): one store for all
// copies, kept on globalThis under a registered symbol, so a scope set by the Worker entry is seen everywhere.
const STORE_KEY = Symbol.for('madison.db.request-scope');
const globals = globalThis as { [STORE_KEY]?: AsyncLocalStorage<RequestScope> };
const requestScope = (globals[STORE_KEY] ??= new AsyncLocalStorage<RequestScope>());

/**
 * Runs `run` (and all the work it starts) with a database of its own on `connectionString`, opened on first use, and,
 * when `staffConnectionString` is given, a staff database of its own on it (`requestStaffDatabase`). `connections`: the most that
 * `run` holds at a time on `connectionString`, for work of which many run at once.
 */
export function withRequestDatabase<T>(connectionString: string, run: () => T, staffConnectionString?: string, connections?: number): T {
  if (!connectionString) throw new Error('withRequestDatabase: no connection string (is the HYPERDRIVE binding set?)');
  return requestScope.run(
    { connectionString, ...(staffConnectionString && { staffConnectionString }), ...(connections && { connections }) },
    run,
  );
}

/** The database of the current request, opened by `open` on first use; undefined outside `withRequestDatabase`. */
export function requestDatabase<D>(open: (connectionString: string, connections?: number) => D): D | undefined {
  const scope = requestScope.getStore();
  if (!scope) return undefined;
  scope.database ??= open(scope.connectionString, scope.connections);
  return scope.database as D;
}

/**
 * The staff database of the current request, opened by `open` on first use, with its connection string: undefined
 * outside `withRequestDatabase`, null inside one that got no staff connection string.
 */
export function requestStaffDatabase<D>(
  open: (connectionString: string) => D,
): { database: D; connectionString: string } | null | undefined {
  const scope = requestScope.getStore();
  if (!scope) return undefined;
  const connectionString = scope.staffConnectionString;
  if (!connectionString) return null;
  scope.staffDatabase ??= open(connectionString);
  return { database: scope.staffDatabase as D, connectionString };
}
