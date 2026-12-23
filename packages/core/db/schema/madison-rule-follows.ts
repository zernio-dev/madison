import { boolean, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * Whether Madison follows a rule that a person made on an ad account (madison/repositories/rule-follows.repository.ts). A rule with no
 * row is followed: that is the default. Madison reads no alert of a rule it does not follow. Only a click of a person on the Rules page
 * writes a row, and nothing here is written to Zernio.
 */
export const madisonRuleFollows = pgTable(
  'madison_rule_follows',
  {
    customerId: text().notNull(),
    /** The rule's id in Zernio. */
    ruleId: text().notNull(),
    follows: boolean().notNull(),
    /** The email of the person who last turned the switch. */
    changedBy: text().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.customerId, table.ruleId] })],
);
