import { newDatabaseId } from '../../api/database-id';
import { char, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * A staff member's Allow on the card for one of Madison's writes (routines, alerts, chats), recorded by the web app's own
 * staff-authenticated respond route before madison-agentd hears the answer. The agent-actions route runs a write only
 * against an unused approval for the same chat, tool call, tool and input, and marks it used in the same statement, so
 * a caller holding the agent's callback token still cannot write without a person's Allow. Kept as the record of who
 * approved what; a purged chat leaves its approvals.
 */
export const madisonAgentApprovals = pgTable(
  'madison_agent_approvals',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    sessionId: char({ length: 24 }).notNull(),
    /** The tool_use id of the call the card asked about. */
    toolUseId: text().notNull(),
    /** The tool's name on the madison server (`edit_routine`), not the full MCP name. */
    toolName: text().notNull(),
    /** sha256 of the call's input as canonical JSON (`hashAgentInput`). */
    inputHash: text().notNull(),
    approvedBy: text().notNull(),
    approvedAt: timestamp().notNull(),
    /** Set by the write that used it; an approval is good for one write. */
    usedAt: timestamp(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_agent_approvals_tool_use_idx').on(table.workspaceId, table.sessionId, table.toolUseId),
  ],
);

export type MadisonAgentApprovalRow = typeof madisonAgentApprovals.$inferSelect;
