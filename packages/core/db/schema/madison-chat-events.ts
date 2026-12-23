import { newDatabaseId } from '../../api/database-id';
import { char, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** Persisted madison-agentd events only; token deltas are live-only and never stored. */
export const madisonChatEvents = pgTable(
  'madison_chat_events',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    sessionId: char({ length: 24 }).notNull(),
    seq: integer().notNull(),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    /** When madison-agentd emitted the event, not when the callback delivered it. */
    ts: timestamp().notNull(),
    createdAt: timestamp()
      .notNull()
      .$defaultFn(() => new Date()),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), uniqueIndex('madison_chat_events_session_seq_idx').on(table.workspaceId, table.sessionId, table.seq)],
);

export type MadisonChatEventRow = typeof madisonChatEvents.$inferSelect;
