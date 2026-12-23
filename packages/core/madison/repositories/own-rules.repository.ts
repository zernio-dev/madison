import { and, eq, sql } from 'drizzle-orm';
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

/** The ids of Madison's own rules on the account; null before the account's rules were adopted. */
export async function findOwnRuleIds(db: MadisonDb, { workspaceId, customerId }: Account): Promise<RuleIds | null> {
  const [row] = await db
    .select({ ruleChecks: t.ruleChecks })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, customerId)))
    .limit(1);
  return row?.ruleChecks ?? null;
}

/** The ids of Madison's own rules on every ad account that the workspace ever had here. */
export async function findAllOwnRuleIds(db: MadisonDb, workspaceId: string): Promise<string[]> {
  const rows = await db.select({ ruleChecks: t.ruleChecks }).from(t).where(eq(t.workspaceId, workspaceId));
  return rows.flatMap(({ ruleChecks }) => Object.keys(ruleChecks));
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
