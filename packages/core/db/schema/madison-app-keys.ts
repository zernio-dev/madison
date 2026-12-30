import { char, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { newDatabaseId } from '../../api/database-id';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';
import { madisonAuthUsers } from './madison-auth';

/**
 * The keys with which another program (a coding agent) talks to a self-hosted Madison at its MCP address (madison/app-keys/app-keys.ts).
 * A key acts as the person who made it, and goes with them.
 */
export const madisonAppKeys = pgTable(
  'madison_app_keys',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    /** What the person called it, such as the computer that has it. */
    name: text().notNull(),
    /** SHA-256 of the key, in hex. The key itself is shown one time and is nowhere. */
    keyHash: text().notNull(),
    userId: text()
      .notNull()
      .references(() => madisonAuthUsers.id, { onDelete: 'cascade' }),
    /** Written at most one time a minute. */
    lastUsedAt: timestamp(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), uniqueIndex('madison_app_keys_hash_idx').on(table.workspaceId, table.keyHash)],
);

export type MadisonAppKeyRow = typeof madisonAppKeys.$inferSelect;
