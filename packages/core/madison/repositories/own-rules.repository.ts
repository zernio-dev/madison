import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { madisonOwnRules } from '../../db/schema/madison-own-rules';
import type { MadisonDb } from '../types';

const t = madisonOwnRules;

/** Rule or automation id in Zernio -> the check it stands for (`checkOf` in rules/definitions.ts). */
export type RuleIds = Record<string, string>;

interface Account {
  workspaceId: string;
  customerId: string;
}

const UNDEFINED_TABLE = '42P01';

/** Whether a query failed because its table does not exist: Postgres's code, which Drizzle keeps in the error's cause. */
export function isMissingTable(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === UNDEFINED_TABLE) return true;
  }
  return false;
}

/**
 * Whether another workspace knows a rule of one of these checks as its own on the ad account. `staff`: the login that sees the rows of all
 * workspaces; with the one of a workspace the answer is always no. It gives only yes or no.
 */
export async function anotherWorkspaceHasRule(
  staff: Pick<MadisonDb, 'select'>,
  { workspaceId, customerId, checks }: Account & { checks: readonly string[] },
): Promise<boolean> {
  const isOfCheck = sql`exists (select 1 from jsonb_each_text(${t.ruleChecks}) as rule where ${inArray(sql`rule.value`, [...checks])})`;
  const rows = await staff
    .select({ customerId: t.customerId })
    .from(t)
    .where(and(ne(t.workspaceId, workspaceId), eq(t.customerId, customerId), isOfCheck))
    .limit(1);
  return rows.length > 0;
}

/** Whether another workspace knows this rule as its own. `staff`: as above. */
export async function anotherWorkspaceKnowsRule(
  staff: Pick<MadisonDb, 'select'>,
  { workspaceId, customerId, ruleId }: Account & { ruleId: string },
): Promise<boolean> {
  const rows = await staff
    .select({ customerId: t.customerId })
    .from(t)
    .where(and(ne(t.workspaceId, workspaceId), eq(t.customerId, customerId), sql`jsonb_exists(${t.ruleChecks}, ${ruleId})`))
    .limit(1);
  return rows.length > 0;
}

/** Whether another workspace made one of these rules for this check. `staff`: as above. */
export async function anotherWorkspaceMadeOneOf(
  staff: Pick<MadisonDb, 'select'>,
  { workspaceId, customerId, check, ruleIds }: Account & { check: string; ruleIds: readonly string[] },
): Promise<boolean> {
  if (ruleIds.length === 0) return false;
  const isOneOf = sql`exists (select 1 from jsonb_each_text(${t.ruleChecks}) as rule where rule.value = ${check} and ${inArray(sql`rule.key`, [...ruleIds])})`;
  const rows = await staff
    .select({ customerId: t.customerId })
    .from(t)
    .where(and(ne(t.workspaceId, workspaceId), eq(t.customerId, customerId), isOneOf))
    .limit(1);
  return rows.length > 0;
}

/** The ids of Madison's own rules on the account; null before the account's rules were adopted. */
export async function findOwnRuleIds(db: MadisonDb, { workspaceId, customerId }: Account): Promise<RuleIds | null> {
  const [row] = await db
    .select({ ruleChecks: t.ruleChecks })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId)))
    .limit(1);
  return row?.ruleChecks ?? null;
}

/** The same ids, and when one was last added. */
export async function findOwnRules(
  db: MadisonDb,
  { workspaceId, customerId }: Account,
): Promise<{ ruleChecks: RuleIds; updatedAt: Date } | null> {
  const [row] = await db
    .select({ ruleChecks: t.ruleChecks, updatedAt: t.updatedAt })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId)))
    .limit(1);
  return row ?? null;
}

/** When Madison first stored rules of the account: a rule that it took by name is older, and one that is newer it made itself. */
export async function ownRulesSince(db: MadisonDb, { workspaceId, customerId }: Account): Promise<Date | null> {
  const [row] = await db
    .select({ since: t.createdAt })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId)))
    .limit(1);
  return row?.since ?? null;
}

/** In place of an id that Madison never knew: a person deleted the alert, so it counts as made. */
export const deletedId = (check: string) => `${DELETED}${check}`;
const DELETED = 'deleted:';

/** The ids of Madison's own rules on every ad account that the workspace ever had here. */
export async function findAllOwnRuleIds(db: MadisonDb, workspaceId: string): Promise<string[]> {
  const rows = await db.select({ ruleChecks: t.ruleChecks }).from(t).where(eq(t.workspaceId, workspaceId));
  return rows.flatMap(({ ruleChecks }) => Object.keys(ruleChecks).filter((id) => !id.startsWith(DELETED)));
}

/** Stores the adopted rules. An account is adopted once: a second adoption at the same time changes nothing. */
export async function insertOwnRuleIds(db: MadisonDb, { workspaceId, customerId, ruleIds }: Account & { ruleIds: RuleIds }): Promise<void> {
  await db
    .insert(t)
    .values({ workspaceId, customerId, ruleChecks: ruleIds })
    .onConflictDoNothing({ target: [t.workspaceId, t.customerId] });
}

/** Adds a rule Madison just created. One statement, so two syncs at once both keep their rule. */
export async function addOwnRuleId(
  db: MadisonDb,
  { workspaceId, customerId, ruleId, check }: Account & { ruleId: string; check: string },
): Promise<void> {
  const added: RuleIds = { [ruleId]: check };
  await db
    .insert(t)
    .values({ workspaceId, customerId, ruleChecks: added })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: { ruleChecks: sql`${t.ruleChecks} || ${JSON.stringify(added)}::jsonb`, updatedAt: new Date() },
    });
}
