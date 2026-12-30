// The Workspace object's limit RPCs for the scheduler (apps/scheduler/src/cloud/limits.ts): `startSweep` and the job
// `check`. index.ts gives the platform's parts (the limits' WorkspaceLimits on the object's SQLite, the Postgres reads);
// the tests give the same limits code and a fake Postgres.
//
// The global kill switch (the limits' kill-switch.ts: the infra spend of all workspaces today is over its ceiling) holds
// back the jobs only: they wait in their queue until 00:00 UTC. Sweeps are plain code with no AI and keep running (the
// jobs they start are held by the job check), and chat does not read the switch.

import { jobAnswer, type LimitAnswer, type LoadedLimits, type SweepGate, type Verdict } from './sweeps.ts';

type Status = LoadedLimits['status'];

/** The workspace's row of limits (the limits' `loadWorkspaceLimits`): its status and its caps. */
export type LimitsRow<Caps> = { status: Status; caps: Caps };

export type LimitsDeps<Caps> = {
  /** Runs `run` with a database of its own (withRequestDatabase), and with the staff login only when `staff` is true. */
  database<T>(staff: boolean, run: () => Promise<T>): Promise<T>;
  /** The workspace's row (the limits' `loadWorkspaceLimits`), null when it is gone. Inside `database`. */
  readRow(workspaceId: string): Promise<LimitsRow<Caps> | null>;
  /** Whether the kill switch is on at `at` (the limits' `readKillSwitch`, the staff login). Inside a staff `database`. */
  killSwitchOn(at: Date): Promise<boolean>;
  /** The limits' `WorkspaceLimits` of the row, on the object's counters, at the time `now`. */
  limits(options: { workspaceId: string; row: LimitsRow<Caps>; now: Date; killSwitchOn: boolean }): {
    startSweep(): Promise<Verdict>;
    canStartJob(): Promise<Verdict>;
  };
  /** Drops the counters' old windows (an object with no card never gets an alarm to do it). */
  prune(now: Date): void;
  clock(): Date;
  /** Whether a run that goes now, or one that a restart cut off a moment ago, holds sandbox time: some of it comes back. */
  holding(): boolean;
  /** Staff hear of a cap that is reached (run-limits.ts `look`). It does not throw. */
  look(workspaceId: string, caps: Caps): Promise<void>;
};

const GONE: LimitAnswer = { allowed: false, reason: 'This workspace does not exist any more.' };

export class LimitRpcs<Caps> {
  private readonly deps: LimitsDeps<Caps>;
  private readonly gate: SweepGate;

  constructor(deps: LimitsDeps<Caps>, gate: SweepGate) {
    this.deps = deps;
    this.gate = gate;
  }

  /**
   * The workspace's sweep run of the UTC hour `hour`, counted once (sweeps.ts). The row comes from Postgres first; the
   * hour is then read and marked in the object's SQLite with no network wait between. The kill switch is not read.
   */
  async startSweep(workspaceId: string, hour: Date): Promise<LimitAnswer> {
    const loaded = await this.load(workspaceId, null);
    const now = this.deps.clock();
    this.deps.prune(now);
    const limits: LoadedLimits | null = loaded && {
      status: loaded.row.status,
      startSweepIn: (at) => this.deps.limits({ workspaceId, row: loaded.row, now: at, killSwitchOn: false }).startSweep(),
    };
    return this.gate.startSweep(new Date(hour), limits, now);
  }

  /**
   * Before an agent job: the limits' `canStartJob`, which counts nothing. One time, read once, gives the switch's day,
   * the caps' windows and the time to try again, so a check near 00:00 UTC does not mix two days. It is the object's
   * clock, not the caller's, so a caller cannot ask about another day.
   * When only the runs that go now hold the rest of the day, the job may ask to run: `runJob` answers `busy`, and the
   * Workflow asks again in some minutes, not tomorrow.
   */
  async checkJob(workspaceId: string): Promise<LimitAnswer> {
    const now = this.deps.clock();
    const loaded = await this.load(workspaceId, now);
    if (!loaded) return GONE;
    const limits = this.deps.limits({ workspaceId, row: loaded.row, now, killSwitchOn: loaded.killSwitchOn });
    const verdict = await limits.canStartJob();
    if (!verdict.ok) await this.deps.look(workspaceId, loaded.row.caps);
    if (!verdict.ok && verdict.reason === 'sandboxHoursPerDay' && this.deps.holding()) return jobAnswer({ ok: true }, now);
    return jobAnswer(verdict, now);
  }

  /**
   * The workspace's row from Postgres, null when it is gone. With `killSwitchAt` (a job check), also the kill switch at
   * that time, read with the staff login; a sweep makes no staff read (it runs without the staff login), and neither
   * does a workspace that is not active (it is refused for its status).
   */
  private load(workspaceId: string, killSwitchAt: Date | null): Promise<{ row: LimitsRow<Caps>; killSwitchOn: boolean } | null> {
    return this.deps.database(killSwitchAt !== null, async () => {
      const row = await this.deps.readRow(workspaceId);
      if (!row) return null;
      if (!killSwitchAt || row.status !== 'active') return { row, killSwitchOn: false };
      return { row, killSwitchOn: await this.deps.killSwitchOn(killSwitchAt) };
    });
  }
}
