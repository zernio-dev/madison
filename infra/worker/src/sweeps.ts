// The workspace's side of the limits for the sweeps (apps/scheduler/src/cloud/limits.ts, `startSweep`). The queue sends
// one or two messages per ad account and UTC hour; the cap counts one sweep run per workspace and hour. So the first call of an
// hour runs the limits' `startSweep` for that hour and marks the hour when it is allowed; a later call of a marked hour
// (another account, a retry, a second delivery) counts nothing and checks only the workspace's status.
//
// The caller reads the status and caps from Postgres first (`LoadedLimits`), then calls `startSweep` here, which reads
// and marks the hour in the object's SQLite with no network wait in between: the object takes another call while one
// waits on the network, and two calls of one hour must not both count. The kill switch does not stop sweeps (limits.ts).

import type { LimitAnswer } from '../../../packages/core/limits/workspace-rpc.ts';
import type { SqlLike } from './ports.ts';

/** The limits' answer (packages/core/limits/enforce.ts `Verdict`), the fields used here. */
export type Verdict = { ok: true } | { ok: false; reason: string; message: string; retryAt: Date | null; queue: boolean };

/** What the workspace's `WorkspaceLimits` gives the gate: its status, and its `startSweep` counted in a given hour. */
export type LoadedLimits = {
  status: 'active' | 'suspended' | 'deleting' | 'stopped';
  /** The limits' `startSweep` of a `WorkspaceLimits` built with `now: () => hour`. Its store must not wait on the network. */
  startSweepIn(hour: Date): Promise<Verdict>;
};

/** The scheduler's answer: the one type of both sides (packages/core/limits/workspace-rpc.ts). */
export type { LimitAnswer };

const HOUR_MS = 3_600_000;
/** Marks are kept as long as the counters' hours (counters.ts keeps two days); a message older than a day is dropped. */
const KEEP_MS = 2 * 24 * HOUR_MS;

/** The key of the UTC hour that `at` is in, as counters.ts writes it: `2026-12-21T14`. */
function hourKey(at: Date): string {
  return at.toISOString().slice(0, 13);
}

export class SweepGate {
  private readonly sql: SqlLike;
  /** The call of an hour that runs now: a second call of that hour waits for it, then sees its mark. */
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(sql: SqlLike) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS madison_sweep_marks (
      hour_key TEXT PRIMARY KEY,
      marked_at INTEGER NOT NULL
    )`);
  }

  /** The sweep run of the UTC hour `hour`. `limits` is null when the workspace's row is gone. */
  async startSweep(hour: Date, limits: LoadedLimits | null, now: Date): Promise<LimitAnswer> {
    if (!(hour instanceof Date) || !Number.isFinite(hour.getTime())) return { allowed: false, reason: 'The sweep hour is not a time.' };
    if (!limits) return { allowed: false, reason: 'This workspace does not exist any more.' };
    const key = hourKey(hour);
    for (let running = this.pending.get(key); running; running = this.pending.get(key)) await running.catch(() => {});
    this.prune(now);
    if (this.marked(key)) {
      // Counted already: another account of the hour, a retry or a second delivery. Only the status can stop it now.
      if (limits.status !== 'active')
        return {
          allowed: false,
          reason: limits.status === 'stopped' ? 'The whole service is stopped.' : `This workspace is ${limits.status}.`,
        };
      return { allowed: true };
    }
    // From here to the mark, nothing waits on the network: the limits' counter store is the object's SQLite, and no sink.
    const counting = this.count(key, hour, limits, now);
    this.pending.set(key, counting);
    try {
      return await counting;
    } finally {
      this.pending.delete(key);
    }
  }

  /** The limits' `startSweep` in the window of `hour`; the mark is written before a waiting call of that hour goes on. */
  private async count(key: string, hour: Date, limits: LoadedLimits, now: Date): Promise<LimitAnswer> {
    const verdict = await limits.startSweepIn(hour);
    if (verdict.ok) {
      this.sql.exec('INSERT OR IGNORE INTO madison_sweep_marks (hour_key, marked_at) VALUES (?, ?)', key, now.getTime());
      return { allowed: true };
    }
    // The count of `hour` never goes down, and a status is not a time: neither has a retry that could be allowed.
    if (verdict.reason === 'sweepsPerHour' || verdict.reason === 'suspended' || !verdict.queue || !verdict.retryAt)
      return { allowed: false, reason: verdict.message };
    return { allowed: false, reason: verdict.message, retryAt: verdict.retryAt };
  }

  private marked(key: string): boolean {
    return this.sql.exec('SELECT 1 FROM madison_sweep_marks WHERE hour_key = ?', key).toArray().length > 0;
  }

  private prune(now: Date): void {
    this.sql.exec('DELETE FROM madison_sweep_marks WHERE hour_key < ?', hourKey(new Date(now.getTime() - KEEP_MS)));
  }
}

/**
 * The limits' `canStartJob` as the scheduler's answer (`check` of a job, which counts nothing). A refusal that queues
 * keeps its time. The kill switch gives none: it is off by itself at the next 00:00 UTC, so the job waits until then (the
 * job's Workflow waits only a few times, so an hourly retry would fail it while the switch is on). Another refusal that
 * queues with no time waits an hour.
 */
export function jobAnswer(verdict: Verdict, now: Date): LimitAnswer {
  if (verdict.ok) return { allowed: true };
  if (!verdict.queue) return { allowed: false, reason: verdict.message };
  if (verdict.retryAt) return { allowed: false, reason: verdict.message, retryAt: verdict.retryAt };
  if (verdict.reason === 'killSwitch') return { allowed: false, reason: verdict.message, retryAt: nextUtcDay(now) };
  return { allowed: false, reason: verdict.message, retryAt: new Date(now.getTime() + HOUR_MS) };
}

/** 00:00 UTC after `now`, as the limits' day windows end. */
function nextUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}
