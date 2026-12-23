/**
 * The meters of one workspace. The workspace's Durable Object owns them (its SQLite, `SqlCounterStore`), so each count
 * is exact and needs no network call. Each amount is also sent to the mirrors (`UsageSink`): Analytics Engine, for usage
 * per workspace over time, and the day row of `madison_usage` in Postgres, for the total of all workspaces that the
 * kill switch reads (pg.ts).
 *
 * Every amount is added to three windows at once: its UTC hour, its UTC day and its UTC month.
 */

export const METRICS = [
  'turns',
  'jobs',
  'sweeps',
  'emails',
  /** Web pages the workspace's chats read with web_fetch (ZERNIO-5033). */
  'webFetches',
  'tokens',
  /** Seconds the sandbox was awake. */
  'sandboxSeconds',
  /** vCPU-seconds of busy CPU in the sandbox. */
  'cpuSeconds',
  /** Dollars of infrastructure (cost.ts). */
  'infraUsd',
  /** 1 once the 80% spend warning went out this month. */
  'spendWarned',
] as const;
export type Metric = (typeof METRICS)[number];

export type Window = 'hour' | 'day' | 'month';
export const WINDOWS: readonly Window[] = ['hour', 'day', 'month'];

/** The key of the window that holds `at`, in UTC: `2026-12-21T14`, `2026-12-21` or `2026-12`. */
export function windowKey(window: Window, at: Date): string {
  const iso = at.toISOString();
  return window === 'hour' ? iso.slice(0, 13) : window === 'day' ? iso.slice(0, 10) : iso.slice(0, 7);
}

/** When the window that holds `at` ends: the next window starts. */
export function windowEnd(window: Window, at: Date): Date {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  const d = at.getUTCDate();
  if (window === 'hour') return new Date(Date.UTC(y, m, d, at.getUTCHours() + 1));
  if (window === 'day') return new Date(Date.UTC(y, m, d + 1));
  return new Date(Date.UTC(y, m + 1, 1));
}

export interface CounterStore {
  /** Adds `amount` to the hour, day and month of `at`. */
  add(workspaceId: string, metric: Metric, amount: number, at: Date): Promise<void>;
  /** The total of the window that holds `at`; 0 when nothing was added. */
  get(workspaceId: string, metric: Metric, window: Window, at: Date): Promise<number>;
}

/** One amount, as the mirrors get it. */
export type UsageEvent = { workspaceId: string; metric: Metric; amount: number; at: Date };

/** A copy of the meters somewhere else. A mirror that fails does not stop the work: the store is the one that counts. */
export interface UsageSink {
  record(event: UsageEvent): void | Promise<void>;
}

/** For tests, and for code that runs in one process. */
export class MemoryCounterStore implements CounterStore {
  private readonly totals = new Map<string, number>();

  private key(workspaceId: string, metric: Metric, window: Window, at: Date) {
    return `${workspaceId}\u0000${metric}\u0000${windowKey(window, at)}`;
  }

  async add(workspaceId: string, metric: Metric, amount: number, at: Date): Promise<void> {
    for (const window of WINDOWS) {
      const key = this.key(workspaceId, metric, window, at);
      this.totals.set(key, (this.totals.get(key) ?? 0) + amount);
    }
  }

  async get(workspaceId: string, metric: Metric, window: Window, at: Date): Promise<number> {
    return this.totals.get(this.key(workspaceId, metric, window, at)) ?? 0;
  }
}

/** The part of a Durable Object's `ctx.storage.sql` that the store uses. Each call runs at once (it is synchronous). */
export interface SqlStorageLike {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
}

/**
 * The counters in a Durable Object's SQLite (`ctx.storage.sql`). One row per workspace, metric and window. The DO has
 * one workspace, but the column stays so the rows say whose they are. `prune` drops the windows nobody reads any more.
 */
export class SqlCounterStore implements CounterStore {
  constructor(private readonly sql: SqlStorageLike) {
    sql.exec(
      `CREATE TABLE IF NOT EXISTS madison_limit_counters (
        workspace_id TEXT NOT NULL,
        metric TEXT NOT NULL,
        window_key TEXT NOT NULL,
        amount REAL NOT NULL,
        PRIMARY KEY (workspace_id, metric, window_key)
      )`,
    );
  }

  async add(workspaceId: string, metric: Metric, amount: number, at: Date): Promise<void> {
    for (const window of WINDOWS)
      this.sql.exec(
        `INSERT INTO madison_limit_counters (workspace_id, metric, window_key, amount) VALUES (?, ?, ?, ?)
         ON CONFLICT (workspace_id, metric, window_key) DO UPDATE SET amount = amount + excluded.amount`,
        workspaceId,
        metric,
        windowKey(window, at),
        amount,
      );
  }

  async get(workspaceId: string, metric: Metric, window: Window, at: Date): Promise<number> {
    const [row] = this.sql
      .exec(
        'SELECT amount FROM madison_limit_counters WHERE workspace_id = ? AND metric = ? AND window_key = ?',
        workspaceId,
        metric,
        windowKey(window, at),
      )
      .toArray();
    return Number(row?.amount ?? 0);
  }

  /** Drops hours older than two days, days older than 40 days and months older than 13 months. */
  prune(at: Date): void {
    const before = (window: Window, ms: number) => windowKey(window, new Date(at.getTime() - ms));
    const day = 86_400_000;
    // The three key shapes never compare across each other: an hour key is 13 characters, a day 10, a month 7.
    this.sql.exec('DELETE FROM madison_limit_counters WHERE length(window_key) = 13 AND window_key < ?', before('hour', 2 * day));
    this.sql.exec('DELETE FROM madison_limit_counters WHERE length(window_key) = 10 AND window_key < ?', before('day', 40 * day));
    this.sql.exec('DELETE FROM madison_limit_counters WHERE length(window_key) = 7 AND window_key < ?', before('month', 400 * day));
  }
}

/** The part of an Analytics Engine dataset binding that the mirror uses. */
export interface AnalyticsEngineDatasetLike {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

/**
 * Mirrors each amount to Analytics Engine: index = the workspace (sampling keeps each workspace's points together),
 * blob 1 = the metric, double 1 = the amount. Query it with `SUM(_sample_interval * double1)` by `index1` and `blob1`.
 */
export function analyticsEngineSink(dataset: AnalyticsEngineDatasetLike): UsageSink {
  return {
    record: ({ workspaceId, metric, amount }) => dataset.writeDataPoint({ indexes: [workspaceId], blobs: [metric], doubles: [amount] }),
  };
}
