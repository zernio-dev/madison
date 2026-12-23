import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_CHAT_SESSION_STATUSES = ['idle', 'queued', 'running', 'waiting', 'closed'] as const;
export type MadisonChatSessionStatus = (typeof MADISON_CHAT_SESSION_STATUSES)[number];

export const MADISON_CHAT_PERMISSION_MODES = ['default', 'plan'] as const;
export type MadisonChatPermissionMode = (typeof MADISON_CHAT_PERMISSION_MODES)[number];

export const madisonChatSessions = pgTable(
  'madison_chat_sessions',
  {
    /** Minted by the app and reused by madison-agentd as its own session id. */
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    sdkSessionId: text(),
    userEmail: text().notNull(),
    title: text(),
    status: text().$type<MadisonChatSessionStatus>().notNull().default('idle'),
    permissionMode: text().$type<MadisonChatPermissionMode>().notNull().default('default'),
    model: text(),
    /** Highest seq stored with no gap below it; the ack madison-agentd resumes its callback from. */
    lastSeq: integer().notNull().default(0),
    /** Set when staff delete the chat: it moves to Deleted, a restore clears it, and the daily purge removes the chat for good 30 days later (madison/chat/purge-chats.ts). */
    deletedAt: timestamp(),
    ...requiredTimestamps(),
    /** The routine whose run opened this chat. */
    routineId: char({ length: 24 }),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_chat_sessions_updated_idx').on(table.workspaceId, table.updatedAt.desc()),
    // The Deleted view and the daily purge read only deleted chats, a few among all of them.
    index('madison_chat_sessions_deleted_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} is not null`),
    check('madison_chat_sessions_status_check', sql`${table.status} in ('idle','queued','running','waiting','closed')`),
    check('madison_chat_sessions_permission_mode_check', sql`${table.permissionMode} in ('default','plan')`),
  ],
);

export type MadisonChatSessionRow = typeof madisonChatSessions.$inferSelect;
