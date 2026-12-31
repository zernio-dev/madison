import { and, eq, gte, inArray, isNull, like, lt, lte, or, sql } from 'drizzle-orm';
import { madisonRulesSetup, type MadisonRulesSetupRow } from '../../db/schema/madison-rules-setup';
import type { MadisonPlatform } from '../config';
import type { MadisonDb } from '../types';

const t = madisonRulesSetup;

interface Account {
  workspaceId: string;
  customerId: string;
}

/**
 * A run that holds the row of an ad account. `until` also names the run: `finish` changes the row only while it has this value, so a
 * run that outlived its lock never writes over the run that took the row after it. A run that holds it longer (`holdRulesLonger`) gets a
 * new `until`, and `before` is the one that it had: the answer of the database can be lost, so the row can have either.
 */
export interface RulesLease extends Account {
  until: Date;
  before?: Date;
  /** The failed tries before this one. */
  failures: number;
}

/**
 * Takes the row of the ad account for one run, in one statement, so that of two runs at the same time (the web app and the scheduler,
 * or two clicks) only one gets it. Null when another run holds it. `choice`: a person chose the ad account now, so the waits start
 * again. `retry`: the scheduler, which takes it only when there is no row yet, when the last try failed and its wait is over, or when
 * the last try stopped with its process. With `takesOlderTries` (the cloud) also a failed try of an earlier version (`made` null).
 */
export async function claimRulesSetup(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    platform,
    trigger,
    now,
    holdMs,
    takesOlderTries = false,
    takesProblem,
  }: Account & {
    platform: MadisonPlatform;
    trigger: 'choice' | 'retry';
    now: Date;
    holdMs: number;
    /** The cloud: a retry also takes a failed try of a version before `MAKING_RULES` (`made` null), with or without a next try. */
    takesOlderTries?: boolean;
    /** A retry also takes a failed try with no next one, when its problem starts with this. */
    takesProblem?: string;
  },
): Promise<RulesLease | null> {
  const until = new Date(now.getTime() + holdMs);
  const free = or(isNull(t.lockedUntil), lt(t.lockedUntil, now));
  const due = or(
    eq(t.state, 'making'),
    and(eq(t.state, 'failed'), lte(t.nextTryAt, now)),
    takesOlderTries ? and(eq(t.state, 'failed'), isNull(t.made)) : undefined,
    takesProblem ? and(eq(t.state, 'failed'), isNull(t.nextTryAt), like(t.problem, `${takesProblem}%`)) : undefined,
  );
  const [row] = await db
    .insert(t)
    .values({ workspaceId, customerId, platform, state: 'making', failures: 0, lockedUntil: until, made: 0 })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: {
        platform,
        state: 'making',
        lockedUntil: until,
        updatedAt: now,
        // The mark of a try that began to make rules stays, and so does the null of a try of an earlier version; the count of a
        // try that ended well is 0 now, so that a new try that fails early leaves no set to finish.
        made: sql`case when ${t.made} is null or ${t.made} = ${MAKING_RULES} then ${t.made} else 0 end`,
        ...(trigger === 'choice' ? { failures: 0 } : {}),
      },
      // A retry takes a try that stopped with its process (`making`, and its hold is over), or a failed one whose wait is over. Never
      // a failed one with no next try (a person must act there), except, in the cloud, one of an earlier version that may be part made.
      setWhere: trigger === 'choice' ? free : and(free, due),
    })
    .returning({ failures: t.failures });
  return row ? { workspaceId, customerId, until, failures: row.failures } : null;
}

/**
 * `made` while a try makes rules, and after it failed there: a try reached the step that makes rules, so some may be made. A row of
 * this version is never null in `making` or `failed`: null there is of a version before the mark, whose try may have made some.
 */
export const MAKING_RULES = -1;

/**
 * The try that holds the row is about to make rules: `made` says so, also after it fails or stops. False when the try holds the row
 * no more: then it must make nothing.
 */
export async function markMakingRules(db: MadisonDb, lease: RulesLease): Promise<boolean> {
  const marked = await db.update(t).set({ made: MAKING_RULES }).where(heldBy(lease)).returning({ made: t.made });
  return marked.length > 0;
}

/**
 * Ends the run: the rules are there (`made`, 0 when they were there already), or the try failed and the scheduler tries again at
 * `nextTryAt` (null: it does not, because a rule of Madison is on the ad account now). A failed try keeps `made`: `MAKING_RULES`
 * says that it, or a try before it, began to make rules.
 */
export async function finishRulesSetup(
  db: MadisonDb,
  lease: RulesLease,
  outcome: { made: number } | { problem: string; nextTryAt: Date | null },
): Promise<void> {
  const failed = 'problem' in outcome;
  await db
    .update(t)
    .set({
      state: failed ? 'failed' : 'ready',
      failures: failed ? lease.failures + 1 : 0,
      nextTryAt: failed ? outcome.nextTryAt : null,
      lockedUntil: null,
      // A failed try of an earlier version (null) counts as one that began to make rules: it may have.
      made: failed ? sql`coalesce(${t.made}, ${MAKING_RULES})` : outcome.made,
      problem: failed ? outcome.problem : null,
    })
    .where(heldBy(lease));
}

const heldBy = ({ workspaceId, customerId, until, before }: RulesLease) =>
  and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId), inArray(t.lockedUntil, before ? [until, before] : [until]));

/** The run makes nothing now. The row stays `making`, as that of an order (`until` is over from the start): the next run takes it. */
export async function letRulesSetupGo(db: MadisonDb, lease: RulesLease, until: Date): Promise<void> {
  await db.update(t).set({ lockedUntil: until }).where(heldBy(lease));
}

/**
 * The try holds the row for `holdMs` more. In one statement with the look if it still does. False: this try must make nothing more. Another
 * run took the row, or the hold was over for a moment, and a save of the settings can have changed the alerts since (check-settings.ts).
 * The parts of a try ask one after the other, never two at once.
 */
export async function holdRulesLonger(db: MadisonDb, lease: RulesLease, { now, holdMs }: { now: Date; holdMs: number }): Promise<boolean> {
  const held = and(heldBy(lease), gte(t.lockedUntil, now));
  // Never the same time twice, and never an earlier one.
  const until = new Date(Math.max(now.getTime() + holdMs, lease.until.getTime() + 1));
  lease.before = lease.until;
  lease.until = until;
  const rows = await db.update(t).set({ lockedUntil: until }).where(held).returning({ customerId: t.customerId });
  return rows.length > 0;
}

/**
 * Takes the row of an ad account that is `ready`, to add the rules that were left out. In one statement: of two runs only one gets it.
 * The try counts, with its next one, before it starts: one that stops with its process does not begin again every hour. `failures`: what
 * the caller read. The row stays `ready`, and keeps its time: the page reads from it when the rules were made.
 */
export async function claimLeftOutRules(
  db: MadisonDb,
  { workspaceId, customerId, failures, nextTryAt, now, holdMs }: Account & { failures: number; nextTryAt: Date; now: Date; holdMs: number },
): Promise<RulesLease | null> {
  const until = new Date(now.getTime() + holdMs);
  const taken = await db
    .update(t)
    .set({ lockedUntil: until, failures: failures + 1, nextTryAt, updatedAt: sql`${t.updatedAt}` })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.customerId, customerId),
        eq(t.state, 'ready'),
        eq(t.failures, failures),
        or(isNull(t.lockedUntil), lt(t.lockedUntil, now)),
        or(isNull(t.nextTryAt), lte(t.nextTryAt, now)),
      ),
    )
    .returning({ customerId: t.customerId });
  return taken.length > 0 ? { workspaceId, customerId, until, failures } : null;
}

/**
 * Ends that run. `added`: the rules are there. `failed`: the try and its next one stay as the claim wrote them. `waits`: something that is
 * no failure stands in the way, so the try does not count; `problem`: only a person can change it.
 */
export async function finishLeftOutRules(
  db: MadisonDb,
  lease: RulesLease,
  outcome: 'added' | 'failed' | { waits: Date; problem: string | null },
): Promise<void> {
  const ended =
    outcome === 'added'
      ? { failures: 0, nextTryAt: null, problem: null, updatedAt: new Date() }
      : outcome === 'failed'
        ? { problem: null, updatedAt: sql`${t.updatedAt}` }
        : { failures: lease.failures, nextTryAt: outcome.waits, problem: outcome.problem, updatedAt: sql`${t.updatedAt}` };
  await db
    .update(t)
    .set({ ...ended, lockedUntil: null })
    .where(heldBy(lease));
}

/**
 * The next hourly check tries the rules that were left out again. After a try that failed, one stays counted: Zernio can have made a rule
 * then without an answer, and the next try looks for it. A row that a run holds stays as it is.
 */
export async function tryLeftOutRulesAgain(db: MadisonDb, { workspaceId, customerId, now }: Account & { now: Date }): Promise<void> {
  await db
    .update(t)
    .set({ failures: sql`least(${t.failures}, 1)`, nextTryAt: null, problem: null, updatedAt: sql`${t.updatedAt}` })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.customerId, customerId),
        eq(t.state, 'ready'),
        or(isNull(t.lockedUntil), lt(t.lockedUntil, now)),
      ),
    );
}

/** After `sync-rules --apply` made the rules of the ad account: a failed row is ready now. A row that a try holds stays as it is. */
export async function markRulesReady(db: MadisonDb, { workspaceId, customerId, now }: Account & { now: Date }): Promise<void> {
  await db
    .update(t)
    .set({ state: 'ready', failures: 0, nextTryAt: null, problem: null })
    .where(
      and(
        eq(t.workspaceId, workspaceId),
        eq(t.customerId, customerId),
        eq(t.state, 'failed'),
        or(isNull(t.lockedUntil), lt(t.lockedUntil, now)),
      ),
    );
}

/** The row of the ad account, for the page; null before its first run. */
export async function findRulesSetup(db: MadisonDb, { workspaceId, customerId }: Account): Promise<MadisonRulesSetupRow | null> {
  const [row] = await db
    .select()
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId)))
    .limit(1);
  return row ?? null;
}
