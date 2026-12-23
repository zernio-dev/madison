import { pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * Keys that a person typed in the web app of a self-hosted Madison, one row per key. The key itself is only here sealed
 * (madison/secrets/seal.ts): without MADISON_SECRET_KEY, which is not in the database, a copy of this table opens nothing.
 */
export const madisonSecrets = pgTable(
  'madison_secrets',
  {
    /** `zernio-api-key`. */
    name: text().notNull(),
    sealed: text().notNull(),
    /** The last 4 characters, so a person can tell which key this is. */
    last4: text().notNull(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.name] })],
);
