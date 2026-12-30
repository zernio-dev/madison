// The limits and their counters behind the object's limiter (run-limits.ts), as index.ts wires them, with the default caps and these.

import type { SqlLike } from '../src/ports.ts';
import { type CoreRunLimits, RunLimiter } from '../src/run-limits.ts';
import type { Workspace } from '../src/workspace.ts';
import { fakeSql, WS } from './fakes.ts';

type Caps = Record<string, number>;
const core = '../../../packages/core/limits/';
const { WorkspaceLimits } = (await import(`${core}enforce.ts`)) as {
  WorkspaceLimits: new (options: Record<string, unknown>) => CoreRunLimits;
};
const { SqlCounterStore } = (await import(`${core}counters.ts`)) as {
  SqlCounterStore: new (sql: SqlLike) => {
    prune(now: Date): void;
    add(workspaceId: string, metric: string, amount: number, at: Date): Promise<void>;
    get(workspaceId: string, metric: string, window: string, at: Date): Promise<number>;
  };
};
const { sandboxUsage } = (await import(`${core}cost.ts`)) as { sandboxUsage: (seconds: number) => { sandboxSeconds: number } };
const { readCaps, effectiveCaps } = (await import(`${core}policy.ts`)) as {
  readCaps: (env: Record<string, string>) => Caps;
  effectiveCaps: (caps: Caps, overrides: Caps) => Caps;
};

export function realLimiter(
  overrides: Caps = {},
  {
    now = Date.now,
    workspace,
    counters = new SqlCounterStore(fakeSql()),
  }: {
    now?: () => number;
    /** The object that holds the runs: whether some still hold time after a restart. */
    workspace?: () => Workspace;
    counters?: InstanceType<typeof SqlCounterStore>;
  } = {},
) {
  const caps = effectiveCaps(readCaps({}), overrides);
  const limits = (at: Date) => new WorkspaceLimits({ workspaceId: WS, caps, status: 'active', store: counters, now: () => at });
  const limiter = new RunLimiter<Caps>({
    database: async (_staff, run) => run(),
    readRow: async () => ({ status: 'active', caps }),
    killSwitchOn: async () => false,
    limits: ({ now: at }) => limits(at),
    counting: (_workspaceId, at) => limits(at),
    ...(workspace && { restarting: () => workspace().restarting }),
    prune: (at) => counters.prune(at),
    sandboxUsage,
    webSearchesPerTurn: () => 0,
    watch: { look: async () => {}, own: async () => {} },
    clock: () => new Date(now()),
    log: () => {},
  });
  return {
    limiter,
    counters,
    fill: (metric: string, amount: number) => counters.add(WS, metric, amount, new Date(now())),
    today: (metric: string) => counters.get(WS, metric, 'day', new Date(now())),
  };
}
