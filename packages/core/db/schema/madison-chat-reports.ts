import { sql } from 'drizzle-orm';
import { char, check, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { madisonChatSessions } from './madison-chat-sessions';
import { workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * The latest revision of each report Madison published in a chat with `publish_report`; every revision stays in
 * the chat's events as `session.report` (`madison_chat_events`; in the cloud, the workspace object). Read by id (the permalink) and by session (the Reports tab).
 */
export const madisonChatReports = pgTable(
  'madison_chat_reports',
  {
    /** Minted by madison-agentd, or in the cloud by publishChatReport, so a revision lands on the same row. */
    id: char({ length: 24 }).primaryKey(),
    sessionId: char({ length: 24 })
      .notNull()
      .references(() => madisonChatSessions.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    summary: text(),
    /** The report blocks as `reportSchema` in packages/core/madison/chart-spec.ts checked them before the write. */
    blocks: jsonb().$type<Array<Record<string, unknown>>>().notNull(),
    revision: integer().notNull().default(1),
    /** The owner of the conversation the report was written in. */
    createdByEmail: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_chat_reports_session_idx').on(table.workspaceId, table.sessionId),
    check('madison_chat_reports_revision_check', sql`${table.revision} > 0`),
  ],
);

export type MadisonChatReportRow = typeof madisonChatReports.$inferSelect;
