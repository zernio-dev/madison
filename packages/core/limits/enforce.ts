/**
 * The checks that the workspace's Durable Object (chat, sandbox), the queue consumer (sweeps, jobs), the brain store
 * (uploads), the email sender and the outbound hook (model calls) run before they spend anything. Each check answers
 * `{ ok: true }` or a refusal with a message a person can read ("Limit reached (60 chat turns per hour), try again at
 * 2026-12-21 15:00 UTC.": the browser says it in the person's own time, retry-time.ts). `start*` and `record*` count what was done.
 *
 * At 80% of the monthly infra cap `spend` answers `warning`, and `takeSpendWarning` is true once,
 * for one message; at 100% chat and jobs pause until the next month, and reads stay open. A suspended
 * workspace starts nothing. When the global kill switch is on (kill-switch.ts), jobs queue and chat keeps working.
 */
import { SERVICE_STOPPED_MESSAGE } from './service-stop';
import { type CounterStore, type Metric, type UsageEvent, type UsageSink, type Window, windowEnd } from './counters';
import { infraCostUsd, type ResourceUsage } from './cost';
import { type CapName, type Caps, capLabel, SPEND_WARNING_SHARE } from './policy';
import { aboutText, LOW_SECONDS, lowTimeText } from './agent-time';
import { momentText } from './retry-time';

/** `stopped`: active itself, but the whole service is stopped (service-stop.ts). It is never stored. */
export type WorkspaceStatus = 'active' | 'suspended' | 'deleting' | 'stopped';

/** Why something was refused: a cap, or the state of the workspace or of the whole service. */
export type RefusalReason = CapName | 'suspended' | 'killSwitch';

export type Refusal = {
  ok: false;
  reason: RefusalReason;
  message: string;
  /** When it can work again; null when that is not a time (suspended, a file too large). */
  retryAt: Date | null;
  /** True when the work should wait in its queue and run later, not be dropped (jobs, sweeps). */
  queue: boolean;
};
export type Verdict = { ok: true } | Refusal;

export type SpendState = {
  usd: number;
  capUsd: number;
  /** `warning` from 80%. `paused` from 100%: chat and jobs wait for `resetsAt`. */
  state: 'ok' | 'warning' | 'paused';
  resetsAt: Date;
};

/** Why a running turn or job must stop at its deadline. */
export type StopReason = 'turnMinutes' | 'jobMinutes' | 'sandboxHoursPerDay';
export type Deadline = { at: Date; reason: StopReason };

export type WorkspaceLimitsOptions = {
  workspaceId: string;
  /** The workspace's caps: `effectiveCaps` of the install's caps and its overrides. */
  caps: Caps;
  status: WorkspaceStatus;
  store: CounterStore;
  sinks?: readonly UsageSink[];
  now?: () => Date;
  /** Whether the global kill switch is on (kill-switch.ts). Only jobs read it. */
  killSwitchOn?: () => Promise<boolean>;
  /** Called when a mirror fails; the count in the store still holds. */
  onSinkError?: (error: unknown, event: UsageEvent) => void;
};

const OK: Verdict = { ok: true };
const SECOND = 1000;

export class WorkspaceLimits {
  readonly workspaceId: string;
  readonly caps: Caps;
  readonly status: WorkspaceStatus;
  private readonly store: CounterStore;
  private readonly sinks: readonly UsageSink[];
  private readonly now: () => Date;
  private readonly killSwitchOn: () => Promise<boolean>;
  private readonly onSinkError: (error: unknown, event: UsageEvent) => void;

  constructor(options: WorkspaceLimitsOptions) {
    this.workspaceId = options.workspaceId;
    this.caps = options.caps;
    this.status = options.status;
    this.store = options.store;
    this.sinks = options.sinks ?? [];
    this.now = options.now ?? (() => new Date());
    this.killSwitchOn = options.killSwitchOn ?? (async () => false);
    this.onSinkError = options.onSinkError ?? (() => {});
  }

  // ----- Reading the meters -----

  private count(metric: Metric, window: Window, at = this.now()): Promise<number> {
    return this.store.get(this.workspaceId, metric, window, at);
  }

  private async add(metric: Metric, amount: number, at = this.now()): Promise<void> {
    if (!(amount > 0) || !Number.isFinite(amount)) return;
    await this.store.add(this.workspaceId, metric, amount, at);
    const event = { workspaceId: this.workspaceId, metric, amount, at };
    for (const sink of this.sinks) {
      try {
        await sink.record(event);
      } catch (error) {
        this.onSinkError(error, event);
      }
    }
  }

  /** This month's infra spend against the cap. */
  async spend(): Promise<SpendState> {
    const now = this.now();
    const usd = await this.count('infraUsd', 'month', now);
    const capUsd = this.caps.infraUsdPerMonth;
    const state = usd >= capUsd ? 'paused' : usd >= capUsd * SPEND_WARNING_SHARE ? 'warning' : 'ok';
    return { usd, capUsd, state, resetsAt: windowEnd('month', now) };
  }

  /** True once a month, the first time the spend is at 80% or more: the moment for one message. */
  async takeSpendWarning(): Promise<boolean> {
    if ((await this.spend()).state === 'ok') return false;
    if ((await this.count('spendWarned', 'month')) > 0) return false;
    await this.store.add(this.workspaceId, 'spendWarned', 1, this.now());
    return true;
  }

  private async sandboxSecondsLeft(now = this.now()): Promise<number> {
    return this.caps.sandboxHoursPerDay * 3600 - (await this.count('sandboxSeconds', 'day', now));
  }

  /** Today's sandbox time as the counters have it: what runs hold (`holdSandboxTime`) is in `usedSeconds`. */
  async sandboxTime(): Promise<{ usedSeconds: number; totalSeconds: number; resetsAt: Date }> {
    const now = this.now();
    const usedSeconds = await this.count('sandboxSeconds', 'day', now);
    return { usedSeconds, totalSeconds: this.caps.sandboxHoursPerDay * 3600, resetsAt: windowEnd('day', now) };
  }

  /**
   * What a chat says when little of today's sandbox time is left; null: enough is left. `cutAfter`: the day's time ends this answer
   * after so many seconds. A cut within 30 minutes always has a line: about the answer when other runs hold the rest (that is clearly
   * less than what is left), else about the workspace.
   */
  lowTimeMessage(leftSeconds: number, cutAfter: number | null = null): string | null {
    const early = cutAfter !== null && cutAfter <= LOW_SECONDS;
    const cut = early && leftSeconds - cutAfter >= 60;
    const left = early ? aboutText(cutAfter) : lowTimeText(leftSeconds, this.caps.sandboxHoursPerDay * 3600);
    if (!left) return null;
    const who = cut ? 'this answer' : 'this workspace';
    return `About ${left} of agent time ${left === '1 minute' ? 'is' : 'are'} left today for ${who}. It starts again at ${momentText(windowEnd('day', this.now()))}.`;
  }

  // ----- Refusals -----

  private refusal(reason: RefusalReason, message: string, retryAt: Date | null = null, queue = false): Refusal {
    return { ok: false, reason, message, retryAt, queue };
  }

  private windowRefusal(cap: CapName, window: Window, queue = false): Refusal {
    const now = this.now();
    const retryAt = windowEnd(window, now);
    const message = `Limit reached (${capLabel(cap, this.caps[cap])}), try again at ${momentText(retryAt)}.`;
    return this.refusal(cap, message, retryAt, queue);
  }

  private statusRefusal(): Refusal | null {
    if (this.status === 'active') return null;
    if (this.status === 'stopped') return this.refusal('suspended', SERVICE_STOPPED_MESSAGE);
    return this.refusal(
      'suspended',
      this.status === 'deleting'
        ? 'This workspace is being deleted.'
        : 'This workspace is suspended. Chat, jobs and emails are off; the brain and data stay readable. Write to zernio.com/support.',
    );
  }

  private async spendRefusal(): Promise<Refusal | null> {
    const spend = await this.spend();
    if (spend.state !== 'paused') return null;
    return this.refusal(
      'infraUsdPerMonth',
      `This workspace reached its limit of ${capLabel('infraUsdPerMonth', spend.capUsd)}. Chat and jobs are paused until ${momentText(spend.resetsAt)}; the brain and data stay readable.`,
      spend.resetsAt,
    );
  }

  private async sandboxTimeRefusal(queue = false): Promise<Refusal | null> {
    return (await this.sandboxSecondsLeft()) <= 0 ? this.windowRefusal('sandboxHoursPerDay', 'day', queue) : null;
  }

  /** The workspace is active: neither suspended nor being deleted. No cap is read. */
  active(): Verdict {
    return this.statusRefusal() ?? OK;
  }

  // ----- Chat turns -----

  async canStartTurn(): Promise<Verdict> {
    const blocked = this.statusRefusal() ?? (await this.spendRefusal());
    if (blocked) return blocked;
    if ((await this.count('turns', 'hour')) >= this.caps.turnsPerHour) return this.windowRefusal('turnsPerHour', 'hour');
    if ((await this.count('turns', 'day')) >= this.caps.turnsPerDay) return this.windowRefusal('turnsPerDay', 'day');
    return (await this.sandboxTimeRefusal()) ?? OK;
  }

  /** `canStartTurn`, and counts the turn when it may start. */
  async startTurn(): Promise<Verdict> {
    const verdict = await this.canStartTurn();
    if (verdict.ok) await this.add('turns', 1);
    return verdict;
  }

  // ----- Jobs and sweeps -----

  async canStartJob(): Promise<Verdict> {
    const blocked = this.statusRefusal() ?? (await this.spendRefusal());
    if (blocked) return blocked;
    if (await this.killSwitchOn())
      return this.refusal('killSwitch', 'Madison is busy: this job waits in the queue and starts later.', null, true);
    if ((await this.count('jobs', 'day')) >= this.caps.jobRunsPerDay) return this.windowRefusal('jobRunsPerDay', 'day', true);
    return (await this.sandboxTimeRefusal(true)) ?? OK;
  }

  /** `canStartJob`, and counts the run when it may start. */
  async startJob(): Promise<Verdict> {
    const verdict = await this.canStartJob();
    if (verdict.ok) await this.add('jobs', 1);
    return verdict;
  }

  /** Sweeps read ads data outside the sandbox, so a paused spend does not stop them; their jobs wait instead. */
  async canSweep(): Promise<Verdict> {
    const blocked = this.statusRefusal();
    if (blocked) return blocked;
    if ((await this.count('sweeps', 'hour')) >= this.caps.sweepsPerHour) return this.windowRefusal('sweepsPerHour', 'hour', true);
    return OK;
  }

  async startSweep(): Promise<Verdict> {
    const verdict = await this.canSweep();
    if (verdict.ok) await this.add('sweeps', 1);
    return verdict;
  }

  // ----- The sandbox -----

  /** Before the sandbox wakes: `running` is how many sandboxes of the workspace are awake now. */
  async canWakeSandbox(running: number): Promise<Verdict> {
    const blocked = this.statusRefusal() ?? (await this.spendRefusal());
    if (blocked) return blocked;
    // A count that is not a number 0 or more is a caller's bug: refuse rather than let it through.
    if (!(Number.isFinite(running) && running >= 0) || running >= this.caps.sandboxes)
      return this.refusal(
        'sandboxes',
        `Limit reached (${capLabel('sandboxes', this.caps.sandboxes)}), try again when the chat or job that runs now ends.`,
      );
    return (await this.sandboxTimeRefusal()) ?? OK;
  }

  /** The cap of sandboxes at once. */
  get places(): number {
    return this.caps.sandboxes;
  }

  /** Whether this month's spend stays under its cap when `held`, what the runs that go now can still use, is counted too. */
  async roomInSpend(held: ResourceUsage): Promise<boolean> {
    return (await this.spend()).usd + infraCostUsd(held) < this.caps.infraUsdPerMonth;
  }

  private async deadline(startedAt: Date, cap: 'turnMinutes' | 'jobMinutes'): Promise<Deadline> {
    const own = new Date(startedAt.getTime() + this.caps[cap] * 60 * SECOND);
    const now = this.now();
    const left = new Date(now.getTime() + Math.max(0, await this.sandboxSecondsLeft(now)) * SECOND);
    return left < own ? { at: left, reason: 'sandboxHoursPerDay' } : { at: own, reason: cap };
  }

  /** When a turn that started at `startedAt` must stop: its own limit, or the end of today's sandbox time. */
  turnDeadline(startedAt: Date): Promise<Deadline> {
    return this.deadline(startedAt, 'turnMinutes');
  }

  jobDeadline(startedAt: Date): Promise<Deadline> {
    return this.deadline(startedAt, 'jobMinutes');
  }

  /** The message for a turn or job that was stopped at its deadline. */
  stopMessage(reason: StopReason): string {
    if (reason === 'sandboxHoursPerDay') {
      return `Stopped: limit reached (${capLabel(reason, this.caps[reason])}), try again at ${momentText(windowEnd('day', this.now()))}.`;
    }
    const after = `was stopped after ${this.caps[reason].toLocaleString('en-US')} minutes.`;
    return reason === 'turnMinutes' ? `This answer ${after} Ask for less in one message.` : `This job ${after}`;
  }

  /**
   * Holds sandbox time for a run that starts, before any network wait: runs that start together each see what the others
   * hold, so together they cannot pass the day's hours. Counted in the store only (not mirrored, no cost): when the sandbox
   * stops, `releaseSandboxTime` takes it back and `recordUsage` counts the real time.
   */
  holdSandboxTime(seconds: number): Promise<void> {
    return seconds > 0 && Number.isFinite(seconds)
      ? this.store.add(this.workspaceId, 'sandboxSeconds', seconds, this.now())
      : Promise.resolve();
  }

  /** Takes a hold back, in the windows of the time it was made. */
  releaseSandboxTime(seconds: number, at: Date): Promise<void> {
    return seconds > 0 && Number.isFinite(seconds) ? this.store.add(this.workspaceId, 'sandboxSeconds', -seconds, at) : Promise.resolve();
  }

  /** Counts what the sandbox and the rest used, and its cost in dollars (cost.ts). Call it as the sandbox runs and when it stops. */
  async recordUsage(usage: ResourceUsage): Promise<void> {
    const at = this.now();
    await this.add('sandboxSeconds', usage.sandboxSeconds ?? 0, at);
    await this.add('cpuSeconds', usage.cpuSeconds ?? 0, at);
    await this.add('infraUsd', infraCostUsd(usage), at);
  }

  // ----- Storage, email, model tokens -----

  /** Before an upload to the brain: `usedBytes` is what the brain and images hold now. */
  canStore({ fileBytes, usedBytes }: { fileBytes: number; usedBytes: number }): Verdict {
    const blocked = this.statusRefusal();
    if (blocked) return blocked;
    const mb = 1024 * 1024;
    // A size that is not a number 0 or more (a missing Content-Length) is refused, never let through.
    if (!(Number.isFinite(fileBytes) && fileBytes >= 0 && Number.isFinite(usedBytes) && usedBytes >= 0))
      return this.refusal('fileMb', 'Upload refused: the size of the file is unknown.');
    if (fileBytes > this.caps.fileMb * mb)
      return this.refusal('fileMb', `Upload refused: the file is larger than ${capLabel('fileMb', this.caps.fileMb)}.`);
    if (usedBytes + fileBytes > this.caps.storageMb * mb)
      return this.refusal(
        'storageMb',
        `Upload refused: the brain and images would pass ${this.caps.storageMb.toLocaleString('en-US')} MB.`,
      );
    return OK;
  }

  async canEmail(): Promise<Verdict> {
    const blocked = this.statusRefusal();
    if (blocked) return blocked;
    if ((await this.count('emails', 'day')) >= this.caps.emailsPerDay) return this.windowRefusal('emailsPerDay', 'day');
    return OK;
  }

  /** `canEmail`, and counts the email and its cost when it may go. A refused email is dropped; log the refusal. */
  async sendEmail(): Promise<Verdict> {
    const verdict = await this.canEmail();
    if (verdict.ok) {
      const at = this.now();
      await this.add('emails', 1, at);
      await this.add('infraUsd', infraCostUsd({ emails: 1 }), at);
    }
    return verdict;
  }

  /**
   * Before a chat's web_fetch (the outbound hook's tools host): counts the fetch when the day has one left. The
   * caller runs one check at a time (`alone` in infra/worker/src/run-limits.ts): each await here lets another call in.
   */
  async fetchWeb(): Promise<Verdict> {
    const blocked = this.statusRefusal();
    if (blocked) return blocked;
    if ((await this.count('webFetches', 'day')) >= this.caps.webFetchesPerDay) return this.windowRefusal('webFetchesPerDay', 'day');
    await this.add('webFetches', 1);
    return OK;
  }

  /**
   * Before a model call leaves the sandbox (the outbound hook). AI Gateway's own limit is the second line.
   * `reserved`: tokens in today's count that are left out (what calls that go now reserve and mostly give back).
   */
  async canCallModel(reserved = 0): Promise<Verdict> {
    const blocked = this.statusRefusal();
    if (blocked) return blocked;
    if ((await this.count('tokens', 'day')) - reserved >= this.caps.modelTokensPerDay)
      return this.windowRefusal('modelTokensPerDay', 'day');
    return OK;
  }

  /** After a model call: the input and output tokens of its answer. */
  recordTokens(tokens: number): Promise<void> {
    return this.add('tokens', tokens);
  }

  /**
   * Takes back tokens that a reservation counted at `at` (the cloud's outbound hook counts a call's most before it
   * goes, and the answer's real tokens at its end). In the windows of `at`, so a reservation of yesterday is not taken
   * from today. The mirrors get nothing: they get no tokens.
   */
  async releaseTokens(tokens: number, at: Date): Promise<void> {
    if (!(tokens > 0) || !Number.isFinite(tokens)) return;
    await this.store.add(this.workspaceId, 'tokens', -tokens, at);
  }
}

/**
 * Before a new workspace is made (the sign-up). `signUpsToday` is how many workspaces were made since 00:00 UTC
 * (pg.ts `countSignUpsToday`). Past the cap, or with the kill switch on, the person joins the waitlist.
 */
export function canSignUp({
  caps,
  signUpsToday,
  killSwitchOn,
  now = new Date(),
}: {
  caps: Caps;
  signUpsToday: number;
  killSwitchOn: boolean;
  now?: Date;
}): Verdict {
  if (killSwitchOn)
    return { ok: false, reason: 'killSwitch', message: 'Sign-ups are paused for now. Join the waitlist.', retryAt: null, queue: false };
  // A cap of 0 closes sign-ups: every new person joins the waitlist, and the next day has no room either.
  if (caps.signUpsPerDay === 0)
    return { ok: false, reason: 'signUpsPerDay', message: 'Sign-ups are closed for now. Join the waitlist.', retryAt: null, queue: false };
  if (signUpsToday >= caps.signUpsPerDay)
    return {
      ok: false,
      reason: 'signUpsPerDay',
      message: 'Madison is full for today. Join the waitlist.',
      retryAt: windowEnd('day', now),
      queue: false,
    };
  return OK;
}
