import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/**
 * The save of the check settings of a hosted workspace (setup/check-settings.ts), in one row of `madison_state`. No ad account has this id.
 * `until`: one save holds the row, and lets it go at this time when its process stops. `behind`: some of Madison's alerts at Zernio may
 * not have the settings yet. `rule:<id>`: the marks of what Madison wrote to that alert (`markOf`), so its own change is never taken
 * for a person's. `spend:<ad account>`: the usual daily spend that Madison worked out itself (`SpendNote`). `asked:<ad account>:<check>`:
 * what Madison asked Zernio to make, until its id is stored (`AskedRule`). `repair:<ad account>`: the tries of the hourly check to end a set
 * that an older version left as it is (setup/setup-rules.ts). `settled:<id>`: a rule that Madison makes no more was looked at
 * (setup/spike-rule.ts).
 */
const ROW = 'install:check-save';
const t = madisonState;
const kept = sql`coalesce(${t.pendingFindings}, '{}'::jsonb)`;
const RULE = 'rule:';
const SPEND = 'spend:';
const ASKED = 'asked:';
const SETTLED = 'settled:';
const REPAIR = 'repair:';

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

interface AskedPlace {
  workspaceId: string;
  customerId: string;
  check: string;
}
const askedKey = ({ customerId, check }: Omit<AskedPlace, 'workspaceId'>) => `${ASKED}${customerId}:${check}`;

/** What Madison is about to ask Zernio to make. It is written before the call, so that a process that ends in the middle leaves it behind. */
export interface AskedRule {
  /** The last call. Before it, Madison looked and found no alert of an earlier one. */
  at: Date;
  /** The Idempotency-Key of the call, and when it was first sent. Empty: the next call needs a new one. */
  key: string;
  keyAt: Date;
  /** The connection at Zernio. Null, and `body` too: a note of up to 0.1.9, which has only the time. */
  login: string | null;
  body: Record<string, unknown> | null;
  /** Zernio itself answered the last call with an error, so it does nothing more with it. Else it can still make the alert. */
  isOver: boolean;
}
/** A note as it is stored: only the one that a try read or wrote is changed or ended by it. */
export type KeptAskedRule = AskedRule & { text: string };
const askedRule = z.object({
  at: z.coerce.date(),
  key: z.string(),
  keyAt: z.coerce.date(),
  login: z.string().nullable(),
  body: z.record(z.string(), z.unknown()).nullable(),
  isOver: z.boolean(),
});

function askedRuleOf(text: string): KeptAskedRule {
  const at = new Date(text);
  if (!Number.isNaN(at.getTime())) return { at, key: '', keyAt: at, login: null, body: null, isOver: false, text };
  try {
    return { ...askedRule.parse(JSON.parse(text)), text };
  } catch {
    // It proves nothing, and the next try writes its own in its place.
    const never = new Date(0);
    return { at: never, key: '', keyAt: never, login: null, body: null, isOver: true, text };
  }
}

/** The notes of the ad account by check: alerts that Zernio may have made, and whose id Madison did not store. */
export async function readAskedRules(
  db: MadisonDb,
  { workspaceId, customerId }: Omit<AskedPlace, 'check'>,
): Promise<ReadonlyMap<string, KeptAskedRule>> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  const start = askedKey({ customerId, check: '' });
  return new Map(
    Object.entries(row?.values ?? {}).flatMap(([key, text]) =>
      key.startsWith(start) ? [[key.slice(start.length), askedRuleOf(text)] as const] : [],
    ),
  );
}

/** Writes `next` in place of `seen`, the note that the caller read. Null: another try wrote one meanwhile, and nothing changes. */
export async function replaceAskedRule(
  db: MadisonDb,
  { workspaceId, ...rule }: AskedPlace,
  { seen, next }: { seen: KeptAskedRule | null; next: AskedRule },
): Promise<KeptAskedRule | null> {
  const key = askedKey(rule);
  const { at, key: sent, keyAt, login, body, isOver } = next;
  const text = JSON.stringify({ at, key: sent, keyAt, login, body, isOver });
  const values = { [key]: text };
  const written = await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { pendingFindings: plus(values), updatedAt: new Date() },
      setWhere: sql`${kept} ->> ${key}::text is not distinct from ${seen?.text ?? null}::text`,
    })
    .returning({ id: t.customerId });
  return written.length > 0 ? { ...next, text } : null;
}

/** Zernio's answer was clear, or the rule was found. */
export async function endAskedRule(
  db: MadisonDb,
  { workspaceId, ...rule }: AskedPlace,
  { text }: Pick<KeptAskedRule, 'text'>,
): Promise<void> {
  const key = askedKey(rule);
  await db
    .update(t)
    .set({ pendingFindings: sql`${kept} - ${key}::text` })
    .where(and(rowOf(workspaceId), sql`${kept} ->> ${key}::text = ${text}::text`));
}

/** The time of a note. One of up to 0.1.9 is the time alone. */
const ASKED_AT = '^(?:[{]"at":")?([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z)';

/**
 * Whether another workspace asked Zernio for an alert of this check on the ad account in this time, and does not know its id. `staff`: the
 * login that sees the rows of all workspaces. It gives only yes or no.
 */
export async function anotherWorkspaceAsked(
  staff: Pick<MadisonDb, 'select'>,
  { workspaceId, from, to, ...rule }: AskedPlace & { from: Date; to: Date },
): Promise<boolean> {
  // As text, in the one form that Madison writes: a note that is anything else is no answer, and no error.
  const at = sql`substring(${t.pendingFindings} ->> ${askedKey(rule)}::text from ${ASKED_AT}::text) collate "C"`;
  const rows = await staff
    .select({ customerId: t.customerId })
    .from(t)
    .where(
      and(
        ne(t.workspaceId, workspaceId),
        eq(t.customerId, ROW),
        sql`${at} between ${from.toISOString()}::text and ${to.toISOString()}::text`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The tries of the hourly check to end a set that an older version left, and the alert that its problem named. */
export interface RepairTries {
  tries: number;
  name: string | null;
}
const repairTries = z.object({ tries: z.number(), name: z.string().nullable() });

/** Null: the set-up of the ad account needs no repair. */
export async function readRepairTries(db: MadisonDb, { workspaceId, customerId }: Omit<AskedPlace, 'check'>): Promise<RepairTries | null> {
  const [row] = await db.select({ values: t.pendingFindings }).from(t).where(rowOf(workspaceId)).limit(1);
  const text = row?.values?.[`${REPAIR}${customerId}`];
  return text === undefined ? null : repairTries.parse(JSON.parse(text));
}

/** `tries`: null when the set-up of the ad account needs no repair any more. */
export async function noteRepairTries(
  db: MadisonDb,
  { workspaceId, customerId }: Omit<AskedPlace, 'check'>,
  tries: RepairTries | null,
): Promise<void> {
  const key = `${REPAIR}${customerId}`;
  if (tries === null) {
    await db
      .update(t)
      .set({ pendingFindings: sql`${kept} - ${key}::text` })
      .where(and(rowOf(workspaceId), sql`${kept} ->> ${key}::text is not null`));
    return;
  }
  const values = { [key]: JSON.stringify(tries) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings: plus(values), updatedAt: new Date() } });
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
