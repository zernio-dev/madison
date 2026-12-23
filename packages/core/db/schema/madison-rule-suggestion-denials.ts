import { pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * The starter rules that a person denied on an ad account (madison/user-rules/rule-suggestions.ts): the Rules page does not suggest
 * them again there. One row per ad account and starter rule of a workspace. Only a click of a person writes a row.
 */
export const madisonRuleSuggestionDenials = pgTable(
  'madison_rule_suggestion_denials',
  {
    customerId: text().notNull(),
    /** The `key` of the starter rule (user-rules/starter-rules.ts). */
    key: text().notNull(),
    /** The email of the person who denied it. */
    deniedBy: text().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.customerId, table.key] })],
);
