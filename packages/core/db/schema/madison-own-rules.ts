import { jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * The Zernio rules that Madison made on an ad account, by id. One row per ad account of a workspace. A row means the
 * account's rules were adopted (madison/services/read-own-rules.ts): from then on a rule is Madison's only if its id is
 * here, whatever its name says. Every other rule on the account is a person's.
 */
export const madisonOwnRules = pgTable(
  'madison_own_rules',
  {
    customerId: text().notNull(),
    /** Rule or automation id in Zernio -> the check it stands for, `cpc-drift` or `cpc-drift (goal watch)` (`checkOf`). */
    ruleChecks: jsonb().$type<Record<string, string>>().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.customerId] })],
);
