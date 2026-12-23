import { jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export interface MadisonCampaignSnapshot {
  id: string;
  name: string;
  status: string;
  servingStatus: string | null;
  primaryStatus: string | null;
  primaryStatusReasons: string[];
  budgetMicros: number | null;
  /** Null on snapshots taken before the budget was read: a budget-level change then reaches no campaign. */
  budgetId: string | null;
  biddingStrategyType: string | null;
  channelType: string | null;
}

export interface MadisonSnapshotPayload {
  campaigns: MadisonCampaignSnapshot[];
}

/** One row per ad account of a workspace. */
export const madisonState = pgTable(
  'madison_state',
  {
    customerId: text().notNull(),
    /** Google's `change_date_time` of the newest account change stored (account-local); the next hourly sweep reads what is newer. */
    changeEventCursor: text(),
    /** Finding key -> ISO time it was first detected; a confirmed check inserts it on the next consecutive sweep. `miss:<finding key>` -> consecutive sweeps a live condition went undetected. */
    pendingFindings: jsonb().$type<Record<string, string>>(),
    /** The newest object snapshot (campaigns, budgets, statuses) the hourly sweep took. */
    snapshot: jsonb().$type<{ takenAt: string; payload: MadisonSnapshotPayload }>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), primaryKey({ columns: [table.workspaceId, table.customerId] })],
);

export type MadisonStateRow = typeof madisonState.$inferSelect;
