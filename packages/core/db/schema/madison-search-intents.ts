import { newDatabaseId } from '../../api/database-id';
import { char, jsonb, pgTable, real, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** The classifier's `intent` for a searcher who would buy none of the company's products. */
export const MADISON_OFF_INTENT = 'off-intent';
/** The classifier's `intent` for a search about a competitor or an alternative to one: wanted, a company can bid on them. */
export const MADISON_COMPETITOR_INTENT = 'competitor';

/**
 * What the classifier reads a search or keyword as wanting: a product key of the company's `searchIntents`, `competitor` or `off-intent`. Keyed by the normalized text, not by
 * audit, so a text is asked once and every later audit reuses the answer until `model` changes.
 */
export const madisonSearchIntents = pgTable(
  'madison_search_intents',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    text: text().notNull(),
    intent: text().notNull(),
    confidence: real().notNull(),
    probabilities: jsonb().$type<Record<string, number>>().notNull(),
    model: text().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), uniqueIndex('madison_search_intents_text_idx').on(table.workspaceId, table.text)],
);

export type MadisonSearchIntentRow = typeof madisonSearchIntents.$inferSelect;
export type MadisonSearchIntentInsert = typeof madisonSearchIntents.$inferInsert;
