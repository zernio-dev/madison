import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/**
 * The save of the check settings of a hosted workspace (setup/check-settings.ts), in one row of `madison_state`. No ad account has this id.
 * `until`: one save holds the row, and lets it go at this time when its process stops. `behind`: some of Madison's alerts at Zernio may
 * not have the settings yet. `rule:<id>`: the marks of what Madison wrote to that alert (`markOf`), so its own change is never taken
 * for a person's. `spend:<ad account>`: the usual daily spend that Madison worked out itself (`SpendNote`). `asked:<ad account>:<check>`:
 * when Madison asked Zernio to make this rule, until Zernio's clear answer. `settled:<id>`: a rule that Madison makes no more was looked at
 * (setup/spike-rule.ts).
 */
const ROW = 'install:check-save';
const t = madisonState;
const kept = sql`coalesce(${t.pendingFindings}, '{}'::jsonb)`;
const RULE = 'rule:';
const SPEND = 'spend:';
const ASKED = 'asked:';
const SETTLED = 'settled:';

/** The usual daily spend that Madison took for an ad account by itself. A number in the settings that has no such note is a person's. */
export interface SpendNote {
  amount: number;
  /** The number before it, which the settings still have when Madison stopped before it stored the new one. */
  before: number | null;
  at: Date;
  /** Some alerts still have the limits of the number before. */
  waits: boolean;
}

const spendNote = z.object({ amount: z.number(), before: z.number().nullable(), at: z.coerce.date(), waits: z.boolean() });

function spendNoteOf(text: string): SpendNote[] {
  try {
    return [spendNote.parse(JSON.parse(text))];
  } catch {
    return [];
  }
}

export interface CheckSaveState {
  behind: boolean;
  /** Rule id -> the marks of Madison's own versions of it. */
  written: Record<string, string[]>;
  /** Ad account -> Madison's own number of its usual daily spend. */
  spend: Record<string, SpendNote>;
}

const rowOf = (workspaceId: string) => and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW));
const heldBy = (workspaceId: string, until: string) => and(rowOf(workspaceId), sql`${kept}->>'until' = ${until}`);
const plus = (values: Record<string, string>) => sql`(${kept} || ${JSON.stringify(values)}::jsonb)`;

export async function readCheckSave(db: MadisonDb, workspaceId: string): Promise<CheckSaveState> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  const values = row?.values ?? {};
  return {
    behind: values.behind !== undefined,
    written: Object.fromEntries(
      Object.entries(values).flatMap(([key, marks]) => (key.startsWith(RULE) ? [[key.slice(RULE.length), marks.split(' ')]] : [])),
    ),
    spend: Object.fromEntries(
      Object.entries(values).flatMap(([key, note]) =>
        key.startsWith(SPEND) ? spendNoteOf(note).map((read) => [key.slice(SPEND.length), read]) : [],
      ),
    ),
  };
}

const untilOf = (now: Date, holdMs: number) => new Date(now.getTime() + holdMs).toISOString();

/** Takes the row for one save, in one statement. Null while another save holds it. */
export async function claimCheckSave(
  db: MadisonDb,
  { workspaceId, now, holdMs }: { workspaceId: string; now: Date; holdMs: number },
): Promise<string | null> {
  const until = untilOf(now, holdMs);
  const taken = await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: { until } })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { pendingFindings: plus({ until }), updatedAt: now },
      setWhere: sql`coalesce((${kept}->>'until')::timestamptz, '-infinity') < ${now.toISOString()}::timestamptz`,
    })
    .returning({ id: t.customerId });
  return taken.length > 0 ? until : null;
}

/**
 * Whether a save has the row now. A save that stopped with its process lets it go at its time. One that stores the settings holds the row
 * again in the same transaction, and `share` waits for the end of that: the answer is then of after it.
 */
export async function isCheckSaveHeld(db: MadisonDb, workspaceId: string): Promise<boolean> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1).for('share');
  const until = row?.values?.until;
  return until !== undefined && new Date(until) > new Date();
}

/** Holds the row for longer, before each change at Zernio. Null when another save has it: then this one must stop. */
export async function holdCheckSave(
  db: MadisonDb,
  { workspaceId, until, now, holdMs }: { workspaceId: string; until: string; now: Date; holdMs: number },
): Promise<string | null> {
  const next = untilOf(now, holdMs);
  const held = await db
    .update(t)
    .set({ pendingFindings: plus({ until: next }) })
    .where(heldBy(workspaceId, until))
    .returning({ id: t.customerId });
  return held.length > 0 ? next : null;
}

const valuesOf = (written: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(written).map(([ruleId, marks]) => [`${RULE}${ruleId}`, marks.join(' ')]));

/**
 * Before the first change at Zernio: what Madison is about to write, and (`behind`) that the alerts are behind until the save is done, which
 * asks an owner to bring them together. False when another save has the row.
 */
export async function noteAlertWrites(
  db: MadisonDb,
  {
    workspaceId,
    until,
    written,
    behind = true,
  }: { workspaceId: string; until: string; written: Record<string, string[]>; behind?: boolean },
): Promise<boolean> {
  const noted = await db
    .update(t)
    .set({ pendingFindings: plus({ ...valuesOf(written), ...(behind && { behind: '1' }) }) })
    .where(heldBy(workspaceId, until))
    .returning({ id: t.customerId });
  return noted.length > 0;
}

/** What Madison made these alerts from. An alert that has marks already keeps them; no mark (a person changed it then) is replaced. */
export async function noteMadeAlerts(db: MadisonDb, workspaceId: string, written: Record<string, string[]>): Promise<void> {
  const values = valuesOf(written);
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: {
        pendingFindings: sql`${JSON.stringify(values)}::jsonb || (select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each_text(${kept}) where value <> '')`,
        updatedAt: new Date(),
      },
    });
}

interface AskedRule {
  workspaceId: string;
  customerId: string;
  check: string;
}
const askedKey = ({ customerId, check }: Omit<AskedRule, 'workspaceId'>) => `${ASKED}${customerId}:${check}`;

/** Just before Madison asks Zernio to make a rule: with no answer, the rule can be there all the same. */
export async function noteAskedRule(db: MadisonDb, { workspaceId, ...rule }: AskedRule, at: Date): Promise<void> {
  const values = { [askedKey(rule)]: at.toISOString() };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings: plus(values), updatedAt: new Date() } });
}

/** Zernio's answer was clear, or the rule was found. */
export async function endAskedRule(db: MadisonDb, { workspaceId, ...rule }: AskedRule): Promise<void> {
  await db
    .update(t)
    .set({ pendingFindings: sql`${kept} - ${askedKey(rule)}::text` })
    .where(rowOf(workspaceId));
}

/** When Madison asked for the rule of this check, if Zernio gave no clear answer. */
export async function findAskedRule(db: MadisonDb, { workspaceId, ...rule }: AskedRule): Promise<Date | null> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  const at = row?.values?.[askedKey(rule)];
  return at ? new Date(at) : null;
}

export async function readSettledRules(db: MadisonDb, workspaceId: string): Promise<ReadonlySet<string>> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  return new Set(Object.keys(row?.values ?? {}).flatMap((key) => (key.startsWith(SETTLED) ? [key.slice(SETTLED.length)] : [])));
}

/** These rules are gone, or stay for good: nobody looks at them again. */
export async function noteSettledRules(db: MadisonDb, workspaceId: string, ruleIds: readonly string[]): Promise<void> {
  const values = Object.fromEntries(ruleIds.map((id) => [`${SETTLED}${id}`, '1']));
  await db
    .update(t)
    .set({ pendingFindings: plus(values) })
    .where(rowOf(workspaceId));
}

/** Madison's own number of the usual daily spend of an ad account. The row can be free or held: only this key changes. */
export async function noteSpend(db: MadisonDb, workspaceId: string, customerId: string, note: SpendNote): Promise<void> {
  const values = { [`${SPEND}${customerId}`]: JSON.stringify(note) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings: plus(values), updatedAt: new Date() } });
}

/**
 * Some alerts of the ad account have other money limits than its usual spend asks for: the next daily check looks at them. In one statement,
 * and nothing else of the note changes: a daily check can store a new number at the same time. Without a note nothing happens.
 */
export async function noteSpendWaits(db: MadisonDb, workspaceId: string, customerId: string): Promise<void> {
  const note = sql`(${kept}->>${`${SPEND}${customerId}`}::text)`;
  await db
    .update(t)
    .set({
      pendingFindings: sql`${kept} || jsonb_build_object(${`${SPEND}${customerId}`}::text, jsonb_set(${note}::jsonb, '{waits}', 'true')::text)`,
      updatedAt: new Date(),
    })
    .where(and(rowOf(workspaceId), sql`${note} is not null`));
}

/** An ad account got other settings than its alerts have (an account that was chosen before, and is chosen again). */
export async function markAlertsBehind(db: MadisonDb, workspaceId: string): Promise<void> {
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: { behind: '1' } })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings: plus({ behind: '1' }), updatedAt: new Date() } });
}

/**
 * Lets the row go. `written`: the save is done, and these are the only marks that the alerts have now (none for an alert that a person
 * changed). So a person who puts an old value back changed the alert. Null: the save stopped, and every mark stays. `keepsBehind`: it was
 * no owner's save of all the alerts, so alerts that are behind, also since a moment ago, still are.
 */
export async function endCheckSave(
  db: MadisonDb,
  {
    workspaceId,
    until,
    written,
    keepsBehind = false,
  }: { workspaceId: string; until: string; written: Record<string, string[]> | null; keepsBehind?: boolean },
): Promise<void> {
  const free = sql`${plus(valuesOf(written ?? {}))} - 'until'`;
  await db
    .update(t)
    .set({ pendingFindings: written && !keepsBehind ? sql`${free} - 'behind'` : free })
    .where(heldBy(workspaceId, until));
}
