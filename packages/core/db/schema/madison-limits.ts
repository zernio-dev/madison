import { jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * What staff changed about one workspace's limits on the admin page (packages/core/limits): its own caps, and the flag of
 * the CPU guard, which nothing runs yet. No row means the install's caps and no flag. Suspending a workspace is `madison_workspaces.status`.
 * Every change here has a `madison_audit` row (`limits.*`).
 */
export const madisonWorkspaceLimits = pgTable(
  'madison_workspace_limits',
  {
    /** Caps of this workspace that differ from the install's (`CapOverrides` of limits/policy.ts), by cap name. */
    caps: jsonb().$type<Record<string, number>>().notNull().default({}),
    /** When the workspace was flagged for a look (for the CPU guard, which nothing runs yet); null when not flagged. */
    flaggedAt: timestamp(),
    flagReason: text(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  // No foreign key to madison_workspaces, as for every data table (db/__tests__/workspace-column.test.ts). A workspace's
  // delete removes its row with the rest of its data; a change never lands once the delete started (limits/pg.ts `apply`
  // locks the workspace's row and refuses `deleting`), so a later workspace with the same id inherits no caps or flag.
  (table) => [primaryKey({ columns: [table.workspaceId] }), workspaceRowSecurity()],
);
