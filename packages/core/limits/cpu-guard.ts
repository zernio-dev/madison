/**
 * The CPU guard: a sandbox that uses more than 80% CPU for 5 minutes while no turn or job runs is doing
 * something nobody asked for (mining, a runaway process). Its caller gives it a sample now and then; on `stop` the
 * caller stops the sandbox and flags the workspace for staff (admin.ts `flagWorkspace`).
 */
import type { Caps } from './policy';

export type CpuSample = {
  at: Date;
  /** The sandbox's CPU use, 0 to 1 of its vCPU share. */
  cpu: number;
  /** True while a turn or a job runs: busy work is allowed to use the CPU. */
  working: boolean;
};

/** Samples further apart than this do not make one stretch: the guard does not guess what happened in the gap. */
const MAX_GAP_MS = 90_000;

export class CpuGuard {
  private since: Date | null = null;
  private last: Date | null = null;
  private readonly share: number;
  private readonly ms: number;

  constructor(caps: Pick<Caps, 'cpuGuardPercent' | 'cpuGuardMinutes'>) {
    this.share = caps.cpuGuardPercent / 100;
    this.ms = caps.cpuGuardMinutes * 60_000;
  }

  /** `stop` once the CPU was over the line, with no turn or job, for the whole time; else `ok`. */
  sample({ at, cpu, working }: CpuSample): 'ok' | 'stop' {
    const gap = this.last ? at.getTime() - this.last.getTime() : 0;
    this.last = at;
    if (working || !(cpu > this.share) || gap > MAX_GAP_MS || gap < 0) {
      this.since = working || !(cpu > this.share) ? null : at;
      return 'ok';
    }
    this.since ??= at;
    return at.getTime() - this.since.getTime() >= this.ms ? 'stop' : 'ok';
  }

  /** After the sandbox stopped or a turn began: start again from nothing. */
  reset(): void {
    this.since = null;
    this.last = null;
  }
}
