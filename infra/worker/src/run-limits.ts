// The Workspace object's limiter of its own runs (ports.ts `Limiter`): the limits' caps, before each chat
// turn and each agent job, with the same caps and overrides that the admin page shows (`loadWorkspaceLimits`) and the
// same counters as the sweeps and the job check (the object's SQLite). index.ts gives the platform's parts; the tests
// give the same limits code and a fake Postgres.
//
// - A turn: the workspace is active, under its monthly spend, may wake a sandbox (`sandboxes`, today's sandbox hours),
//   has model tokens left today, and is under its turns per hour and per day. The turn is counted last, when all pass.
// - A job: the same, with the job runs per day and the global kill switch (read with the staff login) instead of turns.
// - Before each run's sandbox starts, also a chat that goes on after its card (which is not counted again): the caps that
//   a run needs (status, spend, sandbox, tokens). Each run stops at its turn or job minutes, or sooner when today's
//   sandbox hours end first. That time is held at its start, so runs that start together share what is left of the day;
//   when its sandbox stops, the time it ran is counted in place of the hold. The hold is the run's time cap: the start of
//   the sandbox and the copies before and after the run come on top, so the day can end a little over its hours, as with
//   one run.
// - Turns, jobs and their infra cost go to `madison_usage` too (pgUsageSink), which the admin page and the kill switch read.
//   A failed mirror is logged; the count in the object's SQLite still holds.
//
// A failure to read the caps (Postgres down, a wrong MADISON_CAP_* value) refuses the turn, the job or the run: no run
// without its caps.

import type { AgentTime } from '../../../packages/core/madison/workspace-chat-rpc.ts';
import type { ModelVerdict, Reservation, RunDeadline, RunRefusal, RunsBefore, SandboxHold, WebVerdict } from './ports.ts';
import type { Verdict } from './sweeps.ts';

type Status = 'active' | 'suspended' | 'deleting' | 'stopped';
type Kind = 'turn' | 'job';
type StopReason = 'turnMinutes' | 'jobMinutes' | 'sandboxHoursPerDay';

/** The workspace's row of limits (the limits' `loadWorkspaceLimits`): its status and its caps. */
export type RunLimitsRow<Caps> = { status: Status; caps: Caps };

/** The part of the limits' `WorkspaceLimits` that a run needs. */
export type CoreRunLimits = {
  canWakeSandbox(running: number): Promise<Verdict>;
  /** The cap of sandboxes at once. */
  readonly places: number;
  /** Whether this month's spend has room beside what the runs that go now can still use. */
  roomInSpend(held: { sandboxSeconds?: number; cpuSeconds?: number }): Promise<boolean>;
  canCallModel(reserved?: number): Promise<Verdict>;
  /** The workspace is active (not suspended, not being deleted). */
  active(): Verdict;
  /** Whether a turn may start; `startTurn` counts it too. */
  canStartTurn(): Promise<Verdict>;
  startTurn(): Promise<Verdict>;
  startJob(): Promise<Verdict>;
  turnDeadline(startedAt: Date): Promise<{ at: Date; reason: StopReason }>;
  jobDeadline(startedAt: Date): Promise<{ at: Date; reason: StopReason }>;
  stopMessage(reason: StopReason): string;
  /** Today's sandbox time, with what runs hold in `usedSeconds`. */
  sandboxTime(): Promise<{ usedSeconds: number; totalSeconds: number; resetsAt: Date }>;
  /** What a chat says when little is left; null: enough is left. `cutAfter`: the day's time ends the run after so many seconds. */
  lowTimeMessage(leftSeconds: number, cutAfter?: number | null): string | null;
  recordUsage(usage: { sandboxSeconds?: number; cpuSeconds?: number }): Promise<void>;
  holdSandboxTime(seconds: number): Promise<void>;
  releaseSandboxTime(seconds: number, at: Date): Promise<void>;
  recordTokens(tokens: number): Promise<void>;
  releaseTokens(tokens: number, at: Date): Promise<void>;
  /** One web_fetch: checked against `webFetchesPerDay` and counted. */
  fetchWeb(): Promise<Verdict>;
};

export type RunLimitsDeps<Caps> = {
  /** Runs `run` with a database of its own (withRequestDatabase), and with the staff login only when `staff` is true. */
  database<T>(staff: boolean, run: () => Promise<T>): Promise<T>;
  /** The workspace's row (the limits' `loadWorkspaceLimits`), null when it is gone. Inside `database`. */
  readRow(workspaceId: string): Promise<RunLimitsRow<Caps> | null>;
  /** Whether the kill switch is on at `at` (the limits' `readKillSwitch`, the staff login). Inside a staff `database`. */
  killSwitchOn(at: Date): Promise<boolean>;
  /** The limits' `WorkspaceLimits` of the row on the object's counters, at the time `now`, mirrored to `madison_usage`. */
  limits(options: { workspaceId: string; row: RunLimitsRow<Caps>; now: Date; killSwitchOn: boolean }): CoreRunLimits;
  /** The same, only to count: what is used counts under any cap and status, so no row is read. */
  counting(workspaceId: string, now: Date): Pick<CoreRunLimits, 'recordUsage' | 'releaseSandboxTime' | 'recordTokens' | 'releaseTokens'>;
  /** What a sandbox that ran this long used, with its CPU (core's `sandboxUsage`). */
  sandboxUsage(seconds: number): { sandboxSeconds?: number; cpuSeconds?: number };
  /** Drops the counters' old windows. */
  prune(now: Date): void;
  /** The web searches one run may make, from the workspace's caps (`webSearchesPerTurn`). */
  webSearchesPerTurn(caps: Caps): number;
  /** True while a sandbox that a restart or a stop that failed left behind still holds time (this object's memory does not know it). */
  restarting?(): boolean;
  /** What the sandboxes hold as the object stored it: also for runs from before a restart. */
  stored?(): readonly SandboxHold[];
  clock(): Date;
  log(line: string): void;
};

const GONE = 'This workspace does not exist any more.';
const MAX_TIMER_MS = 2 ** 31 - 1;
const NOT_CHECKED = 'Madison could not check the limits of this workspace. Try again in a moment.';
/** Nobody sends a job again. */
const JOB_NOT_CHECKED = 'Madison could not check the limits of this workspace. Later checks run as planned.';

const deadlineOf = (limits: CoreRunLimits, kind: Kind, now: Date) => (kind === 'turn' ? limits.turnDeadline(now) : limits.jobDeadline(now));

/**
 * A mirror that nobody waits for: the object's own counters are the ones that count, and a database that hangs must not hold
 * back the checks of other runs, which wait for each other (`alone`).
 */
export function mirrorLater<Event>(
  mirror: { record(event: Event): void | Promise<void> },
  waitUntil: (promise: Promise<unknown>) => void,
  failed: (error: unknown) => void,
): { record(event: Event): void } {
  return { record: (event) => waitUntil((async () => mirror.record(event))().catch(failed)) };
}

export class RunLimiter<Caps> {
  private readonly deps: RunLimitsDeps<Caps>;
  /** The row of the last read: the object is one workspace's. */
  private lastRow: RunLimitsRow<Caps> | null = null;
  private lastReadAt = Number.NEGATIVE_INFINITY;
  /** The model calls' reservations not settled yet (this object's memory: a restart keeps them counted for good). */
  private open: Reservation[] = [];
  /** The sandbox time that runs hold now (this object's memory: a restart keeps it counted until the run is settled). */
  private holds: SandboxHold[] = [];
  /** The last check that waits for its turn (`alone`). */
  private last: Promise<unknown> = Promise.resolve();

  constructor(deps: RunLimitsDeps<Caps>) {
    this.deps = deps;
  }

  /**
   * Before a new turn or job: every cap that a run's start has, and the turn or job counted when all pass.
   * `before`: the sandboxes of the workspace that run now (the object knows: it starts them all).
   */
  allow(workspaceId: string, kind: Kind, before = NONE_BEFORE): Promise<{ ok: true; places: number } | RunRefusal> {
    return this.newRun(workspaceId, kind, before, true);
  }

  /** What `allow` would answer for a new turn now. Nothing is counted or held. */
  roomForTurn(workspaceId: string, before = NONE_BEFORE): Promise<{ ok: true; places: number } | RunRefusal> {
    return this.newRun(workspaceId, 'turn', before, false);
  }

  private async newRun(
    workspaceId: string,
    kind: Kind,
    before: RunsBefore,
    count: boolean,
  ): Promise<{ ok: true; places: number } | RunRefusal> {
    try {
      // A job reads the kill switch, with the staff login; a turn does not (chat does not stop for it).
      return await this.deps.database(kind === 'job', async () => {
        const now = this.deps.clock();
        this.deps.prune(now);
        const row = await this.read(workspaceId);
        if (!row) return { ok: false as const, message: GONE };
        const killSwitchOn = kind === 'job' && row.status === 'active' ? await this.deps.killSwitchOn(now) : false;
        const limits = this.deps.limits({ workspaceId, row, now, killSwitchOn });
        return await this.alone(async () => {
          const no = await this.noRoom(limits, before);
          // Only the runs that go now are in its way. A cap that is reached besides is said first: the end of no run helps then.
          if (no) return (kind === 'turn' && no.busy && (await this.reached(limits))) || no;
          // Not counted when its run would not start.
          if (this.tooLittle(await deadlineOf(limits, kind, now), now)) return (kind === 'turn' && (await this.reached(limits))) || WAIT;
          const verdict = kind === 'job' ? await limits.startJob() : count ? await limits.startTurn() : await limits.canStartTurn();
          return verdict.ok ? { ok: true as const, places: limits.places } : this.refusal(verdict, before, limits);
        });
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: the ${kind} was refused, its limits could not be read: ${errorText(error)}`);
      return { ok: false, message: kind === 'job' ? JOB_NOT_CHECKED : NOT_CHECKED, unchecked: true };
    }
  }

  /**
   * Before a run's sandbox starts, also a chat that goes on after its card (not counted again): the workspace is active
   * and under its monthly spend, may wake a sandbox (today's sandbox hours left), and has model tokens left today. Then
   * the run's time cap: its turn or job minutes, or the end of today's sandbox hours when that is sooner, with the message
   * for when it is stopped. A failure to read the caps refuses the run.
   * That time is held from now on, one run after the other (`alone`), so of runs that start together each sees the holds of
   * those before it. The caller gives the hold back with `used`, also when no sandbox started.
   */
  async beforeRun(
    workspaceId: string,
    kind: Kind,
    before = NONE_BEFORE,
  ): Promise<{ ok: true; places: number; deadline: RunDeadline; held: SandboxHold; lowTime: string | null } | RunRefusal> {
    try {
      return await this.deps.database(false, async () => {
        const now = this.deps.clock();
        const row = await this.read(workspaceId);
        if (!row) return { ok: false as const, message: GONE };
        const limits = this.deps.limits({ workspaceId, row, now, killSwitchOn: false });
        return await this.alone(async () => {
          const no = await this.noRoom(limits, before);
          if (no) return no;
          const until = await deadlineOf(limits, kind, now);
          // setTimeout takes at most 2^31 - 1 ms (about 24 days); a larger cap would fire at once.
          const ms = Math.min(MAX_TIMER_MS, Math.max(0, until.at.getTime() - now.getTime()));
          if (this.tooLittle(until, now)) return WAIT;
          const { usedSeconds, totalSeconds } = await this.timeOf(limits, now);
          const lowTime = limits.lowTimeMessage(totalSeconds - usedSeconds, until.reason === 'sandboxHoursPerDay' ? ms / 1000 : null);
          const held = { seconds: Math.ceil(ms / 1000), at: now.getTime() };
          await limits.holdSandboxTime(held.seconds);
          this.holds.push(held);
          return { ok: true as const, places: limits.places, deadline: { ms, message: limits.stopMessage(until.reason) }, held, lowTime };
        });
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: the ${kind} was stopped before it ran, its limits could not be read: ${errorText(error)}`);
      return { ok: false, message: kind === 'job' ? JOB_NOT_CHECKED : NOT_CHECKED, unchecked: true };
    }
  }

  /** Today's sandbox time, for a person: of a run that goes now, the time that it took until now, not what it holds. */
  private async timeOf(limits: CoreRunLimits, now: Date): Promise<{ usedSeconds: number; totalSeconds: number; resetsAt: Date }> {
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);
    // A hold is in the counters of the day it was made. The run's time is counted on the day that it ends.
    const holds = this.allHolds();
    const held = holds.reduce((sum, hold) => sum + (day(hold.at) === day(now.getTime()) ? hold.seconds : 0), 0);
    const taken = holds.reduce((sum, hold) => sum + Math.min(hold.seconds, Math.max(0, now.getTime() - hold.at) / 1000), 0);
    const time = await limits.sandboxTime();
    return { ...time, usedSeconds: Math.max(0, time.usedSeconds - held + taken) };
  }

  /** The holds of this memory, and those of runs from before a restart, which the counters still have. */
  private allHolds(): readonly SandboxHold[] {
    const left = this.deps.stored?.() ?? [];
    return [...this.holds, ...left.filter((one) => !this.holds.some((hold) => hold.seconds === one.seconds && hold.at === one.at))];
  }

  /** Today's agent time of the workspace, for Settings. Nothing is counted. */
  async agentTime(workspaceId: string): Promise<AgentTime | null> {
    try {
      return await this.deps.database(false, async () => {
        const now = this.deps.clock();
        const row = await this.read(workspaceId);
        if (!row) return null;
        const limits = this.deps.limits({ workspaceId, row, now, killSwitchOn: false });
        const { usedSeconds, totalSeconds, resetsAt } = await this.alone(() => this.timeOf(limits, now));
        return { usedSeconds: Math.round(usedSeconds), totalSeconds, resetsAt: resetsAt.toISOString() };
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: today's agent time could not be read: ${errorText(error)}`);
      return null;
    }
  }

  /**
   * Counts the time a sandbox ran (today's sandbox hours) and its cost, in place of what `beforeRun` held for the run
   * (`held`; the caller gives it once). The hold and the seconds change in the object's own counters before this returns its
   * promise, with no read of the caps, which counting does not need; the cost follows, with no network wait. So a failing
   * database loses nothing, and no other run's check sees the hold gone and the time not yet there. A failure is logged:
   * the run is over anyway.
   */
  async used(workspaceId: string, sandboxSeconds: number, held?: SandboxHold): Promise<void> {
    const seconds = Number.isFinite(sandboxSeconds) && sandboxSeconds > 0 ? sandboxSeconds : 0;
    // One of them only: runs that started in the same moment hold the same time. None after a restart: the counters have it.
    const index = held ? this.holds.findIndex((hold) => hold.seconds === held.seconds && hold.at === held.at) : -1;
    if (index >= 0) this.holds.splice(index, 1);
    if (seconds === 0 && !held) return;
    try {
      await this.deps.database(false, async () => {
        const limits = this.deps.counting(workspaceId, this.deps.clock());
        const back = held ? limits.releaseSandboxTime(held.seconds, new Date(held.at)) : null;
        const counted = seconds > 0 ? limits.recordUsage(this.deps.sandboxUsage(seconds)) : null;
        await Promise.all([back, counted]);
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: ${Math.round(seconds)} s of sandbox time not counted: ${errorText(error)}`);
    }
  }

  /**
   * Before a model call that makes tokens: the workspace is active and has model tokens left today. When it may go, its
   * `reserve` (the most it can use) is counted at once and returned, so a call cut off before its answer still counts,
   * and calls at the same time see each other. `recordTokens` puts the real count in its place. Fails closed.
   * Refused for the token cap while other calls' reservations are open: `unchecked` (a 503, which the CLIs try again),
   * not a refusal until tomorrow, since those calls give most of their reservations back in seconds.
   */
  async canCallModel(workspaceId: string, reserve = 0): Promise<ModelVerdict> {
    try {
      return await this.deps.database(false, async () => {
        // A run makes many model calls: the row read in the last 30 s is enough (a suspension counts within that).
        const now = this.deps.clock();
        const row = this.lastRow && now.getTime() - this.lastReadAt < ROW_FRESH_MS ? this.lastRow : await this.read(workspaceId);
        if (!row) return { ok: false as const, message: GONE };
        const limits = this.deps.limits({ workspaceId, row, now, killSwitchOn: false });
        return await this.alone(async (): Promise<ModelVerdict> => {
          const verdict = await limits.canCallModel();
          if (!verdict.ok) {
            if (verdict.reason === 'modelTokensPerDay' && this.openReservations(now.getTime()) > 0)
              return { ok: false, message: WAIT_FOR_CALLS, unchecked: true, wait: true };
            return { ok: false, message: verdict.message };
          }
          const tokens = Number.isFinite(reserve) && reserve > 0 ? Math.min(Math.round(reserve), MAX_RESERVATION) : 0;
          if (tokens === 0) return { ok: true };
          await limits.recordTokens(tokens);
          const reserved = { tokens, at: now.getTime() };
          this.open.push(reserved);
          if (this.open.length > MAX_OPEN) this.open.shift();
          return { ok: true, reserved };
        });
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: a model call was refused, its limits could not be read: ${errorText(error)}`);
      return { ok: false, message: NOT_CHECKED, unchecked: true };
    }
  }

  /**
   * Whether what began may go on: the workspace is still active. The other caps hold a run at its start and at each model call. Throws when
   * the row cannot be read: a run that goes then goes on, and a staged ad change is not written.
   */
  async mayGoOn(workspaceId: string): Promise<{ ok: true } | { ok: false; message: string }> {
    return this.deps.database(false, async () => {
      const row = await this.read(workspaceId);
      if (!row) return { ok: false as const, message: GONE };
      const verdict = this.deps.limits({ workspaceId, row, now: this.deps.clock(), killSwitchOn: false }).active();
      return verdict.ok ? { ok: true as const } : { ok: false as const, message: verdict.message };
    });
  }

  /**
   * One web_fetch of a chat (the hook's tools host): the workspace is active and under its fetches of the day, and the fetch
   * is counted, one fetch after the other (`alone`). A failure to read the caps refuses it.
   */
  async webFetch(workspaceId: string): Promise<WebVerdict> {
    try {
      return await this.deps.database(false, async () => {
        const now = this.deps.clock();
        const row = await this.read(workspaceId);
        if (!row) return { ok: false as const, message: GONE };
        const verdict = await this.alone(() => this.deps.limits({ workspaceId, row, now, killSwitchOn: false }).fetchWeb());
        return verdict.ok ? { ok: true as const } : { ok: false as const, message: verdict.message };
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: a web fetch was refused, its limits could not be read: ${errorText(error)}`);
      return { ok: false, message: NOT_CHECKED, unchecked: true };
    }
  }

  /**
   * After a model call: its tokens, in the object's own counters at once (as `used`). With the call's reservation, only
   * the difference: more is added now, less is taken back in the reservation's windows. A failure is logged.
   */
  async recordTokens(workspaceId: string, tokens: number, reserved?: Reservation): Promise<void> {
    if (!(tokens >= 0) || !Number.isFinite(tokens)) return;
    // Only a reservation this object gave, once: any other (a caller's mistake, a second settle) counts as none.
    const given = reserved;
    const index = given ? this.open.findIndex((r) => r.tokens === given.tokens && r.at === given.at) : -1;
    if (index >= 0) this.open.splice(index, 1);
    else reserved = undefined;
    const already = reserved ? reserved.tokens : 0;
    const difference = Math.round(tokens) - already;
    if (difference === 0) return;
    try {
      await this.deps.database(false, async () => {
        const limits = this.deps.counting(workspaceId, this.deps.clock());
        if (difference > 0) await limits.recordTokens(difference);
        else await limits.releaseTokens(-difference, new Date(reserved!.at));
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: ${difference} model tokens not counted: ${errorText(error)}`);
    }
  }

  /**
   * The tokens of the reservations of the last RESERVATION_OPEN_MS that no answer settled yet. Older ones stay in the list, so a long
   * call's answer still settles its own (a job's call can stream for more than 20 minutes), until RESERVATION_KEPT_MS.
   */
  private openReservations(now: number): number {
    this.open = this.open.filter((r) => now - r.at < RESERVATION_KEPT_MS).slice(-MAX_OPEN);
    return this.open.reduce((sum, r) => sum + (now - r.at < RESERVATION_OPEN_MS ? r.tokens : 0), 0);
  }

  /** The web searches one run may make; 0 when the workspace is not active or its caps cannot be read. */
  async webSearchCap(workspaceId: string): Promise<number> {
    try {
      return await this.deps.database(false, async () => {
        const row = await this.read(workspaceId);
        return row?.status === 'active' ? this.deps.webSearchesPerTurn(row.caps) : 0;
      });
    } catch (error) {
      this.deps.log(`limits ${workspaceId}: no web search, the limits could not be read: ${errorText(error)}`);
      return 0;
    }
  }

  /**
   * A check of a cap and its count, with no other one between them. Each await gives another call its turn, also when
   * nothing is waited for: without this, runs that start in the same moment all see the same room under a cap. No network
   * wait goes in here (`mirrorLater`): it would hold back every other check.
   */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => {});
    return mine;
  }

  /** True while runs hold sandbox time, or a sandbox of a run that is over is not stopped yet: some of it comes back. */
  get holding(): boolean {
    return this.holds.length > 0 || this.deps.restarting?.() === true;
  }

  /** The others hold nearly all that is left of the day: a run of some seconds helps nobody, and most of it comes back. */
  private tooLittle(until: { at: Date; reason: StopReason }, now: Date): boolean {
    return this.holding && until.reason === 'sandboxHoursPerDay' && until.at.getTime() - now.getTime() < MIN_RUN_MS;
  }

  /** The caps that a new run and the start of its sandbox share. Null: there is room. */
  private async noRoom(limits: CoreRunLimits, before: RunsBefore): Promise<RunRefusal | null> {
    const { places } = limits;
    // The places that it must leave free are taken for it.
    const running = hasPlace(places, before) ? before.running : Math.max(before.running, places);
    for (const check of [() => limits.canWakeSandbox(running), () => this.tokensLeft(limits)]) {
      const verdict = await check();
      if (!verdict.ok) return this.refusal(verdict, before, limits);
    }
    // The cost of a run is counted at its end: runs that start together must not pass the month's cap together.
    const held = this.holds.reduce((sum, { seconds }) => sum + seconds, 0);
    return held > 0 && !(await limits.roomInSpend(this.deps.sandboxUsage(held))) ? WAIT_SPEND : null;
  }

  /** A cap that refuses a new turn whatever runs now; null when there is none. */
  private async reached(limits: CoreRunLimits): Promise<RunRefusal | null> {
    for (const check of [() => limits.canStartTurn(), () => this.tokensLeft(limits)]) {
      const verdict = await check();
      const no = verdict.ok ? null : this.refusal(verdict, NONE_BEFORE, limits);
      if (no && !no.busy) return no;
    }
    return null;
  }

  /** Whether a new run has model tokens. What the calls that go now only reserve is no reason to wait until tomorrow (`RESERVED`). */
  private async tokensLeft(limits: CoreRunLimits): Promise<Verdict> {
    const verdict = await limits.canCallModel();
    const reserved = this.openReservations(this.deps.clock().getTime());
    if (verdict.ok || verdict.reason !== 'modelTokensPerDay' || reserved === 0 || !(await limits.canCallModel(reserved)).ok) return verdict;
    return { ...verdict, message: WAIT_FOR_CALLS, reason: RESERVED };
  }

  /** A cap's refusal, told apart when only the runs that go now are in the way. */
  private refusal(verdict: { message: string; reason?: string }, { running }: RunsBefore, { places }: CoreRunLimits): RunRefusal {
    if (verdict.reason === 'sandboxHoursPerDay' && this.holding) return WAIT;
    if (verdict.reason === RESERVED) return { ok: false, message: verdict.message, busy: true };
    if (verdict.reason === 'sandboxes' && running > 0) return { ok: false, message: verdict.message, busy: true, places };
    return { ok: false, message: verdict.message };
  }

  /** The workspace's row, kept for the model calls of the next moments (ROW_FRESH_MS). */
  private async read(workspaceId: string): Promise<RunLimitsRow<Caps> | null> {
    const row = await this.deps.readRow(workspaceId);
    this.lastRow = row;
    this.lastReadAt = this.deps.clock().getTime();
    return row;
  }
}

/** The reason of a refusal that is only about tokens which the model calls of now reserve, and mostly give back. */
const RESERVED = 'reserved';
/** The refusal while the runs that go now hold what is left of today's sandbox time. */
const WAIT_FOR_RUNS =
  "The chats and jobs that run now hold the rest of today's agent time. Try again when one of them ends: the time it did not use comes back.";
const WAIT: RunRefusal = { ok: false, message: WAIT_FOR_RUNS, busy: true };
/** The refusal while the runs that go now can still use what is left of the month's spend. */
const WAIT_SPEND: RunRefusal = {
  ok: false,
  message: "The chats and jobs that run now may use the rest of this month's budget. Try again when one of them ends.",
  busy: true,
};
/**
 * Whether the cap `places` has one for a new run that leaves `kept` free. The first run always has one, unless the cap is 0: a cap of 1 has
 * nothing to keep.
 */
export const hasPlace = (places: number, { running, kept }: RunsBefore): boolean =>
  !(running >= Math.max(Math.min(places, 1), places - kept));
const NONE_BEFORE: RunsBefore = { running: 0, kept: 0 };
/** A run that would get less than this of a day that others hold does not start. */
const MIN_RUN_MS = 2 * 60_000;
/** The refusal while other calls' reservations hold the token cap: the CLI tries again. */
const WAIT_FOR_CALLS = 'Madison still works on other answers of this workspace. Try again in a moment.';
/** The most one call reserves (its input part is capped in model-usage.ts `reserveFor`). */
const MAX_RESERVATION = 1_200_000;
/** A reservation older than this no longer holds other calls with a 503: its call was cut off, and it stays counted. */
const RESERVATION_OPEN_MS = 20 * 60_000;
/** How long, and how many, reservations are kept for their answers; after that an answer counts as a new one. */
const RESERVATION_KEPT_MS = 2 * 60 * 60_000;
const MAX_OPEN = 1_000;

/** How long the workspace's row read for a model call is used again. */
const ROW_FRESH_MS = 30_000;

/** An error's message, short: a database error can be long. */
function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : 'unknown').slice(0, 200);
}
