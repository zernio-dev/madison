import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_FEED_KINDS = ['alert', 'brief', 'digest', 'weekly'] as const;
export type MadisonFeedKind = (typeof MADISON_FEED_KINDS)[number];

export const MADISON_FEED_FEEDBACK = ['agree', 'disagree'] as const;
export type MadisonFeedFeedback = (typeof MADISON_FEED_FEEDBACK)[number];

export const MADISON_FEED_IMPORTANCES = ['high', 'normal', 'low'] as const;
export type MadisonFeedImportance = (typeof MADISON_FEED_IMPORTANCES)[number];

/** What Madison would do; nothing ever applies it. */
export interface MadisonFeedAction {
  label: string;
  action: string;
  target: string;
  rationale: string;
}

export const MADISON_WATCHLIST_CONCERNS = [
  'cpa',
  'spend-no-conversions',
  'budget-limited',
  'rank-limited',
  'ctr',
  'volume',
  'other',
] as const;
export type MadisonWatchlistConcern = (typeof MADISON_WATCHLIST_CONCERNS)[number];

export interface MadisonWatchlistEntry {
  campaignId: string;
  concern: MadisonWatchlistConcern;
  level: 'watch' | 'act';
  reason: string;
  value: number | null;
  reference: number | null;
  /** The date the campaign first entered the watchlist for this concern. */
  since: string;
}

/** What Madison wrote for a daily or weekly report next to its numbers. The headline is the item's title and the actions are the item's actions. */
export interface MadisonReportWriteup {
  noticing: string[];
  fyi: string[];
  /** Campaigns to keep an eye on; empty on weekly reports. */
  watchlist: MadisonWatchlistEntry[];
  /** One short read per running campaign. */
  campaigns: Array<{ campaignId: string; read: string }>;
  /** The few account changes worth revisiting, one line each. */
  changes: string[];
}

/** Madison's stream: only what a job wrote. `dedupeKey` is `alert:<finding key>`, `brief:<date>` or `weekly:<weekEnding>`. */
export const madisonFeedItems = pgTable(
  'madison_feed_items',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    kind: text().$type<MadisonFeedKind>().notNull(),
    dedupeKey: text().notNull(),
    campaignId: text(),
    title: text().notNull(),
    /** Markdown. */
    body: text().notNull(),
    actions: jsonb().$type<MadisonFeedAction[]>().notNull(),
    importance: text().$type<MadisonFeedImportance>().notNull(),
    findingIds: jsonb().$type<string[]>().notNull(),
    /** The date or week ending the item is about. */
    period: text().notNull(),
    writeup: jsonb().$type<MadisonReportWriteup>(),
    sourceJobId: char({ length: 24 }).notNull(),
    publishedAt: timestamp().notNull(),
    feedback: text().$type<MadisonFeedFeedback>(),
    feedbackNote: text(),
    feedbackBy: text(),
    feedbackAt: timestamp(),
    dismissedAt: timestamp(),
    dismissedBy: text(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_feed_items_dedupe_idx').on(table.workspaceId, table.customerId, table.dedupeKey),
    index('madison_feed_items_published_idx').on(table.workspaceId, table.customerId, table.publishedAt.desc()),
    index('madison_feed_items_campaign_idx').on(table.workspaceId, table.customerId, table.campaignId, table.publishedAt.desc()),
    check('madison_feed_items_kind_check', sql`${table.kind} in ('alert','brief','digest','weekly')`),
    check('madison_feed_items_importance_check', sql`${table.importance} in ('high','normal','low')`),
    check('madison_feed_items_feedback_check', sql`${table.feedback} in ('agree','disagree')`),
  ],
);

export type MadisonFeedItemRow = typeof madisonFeedItems.$inferSelect;
export type MadisonFeedItemInsert = typeof madisonFeedItems.$inferInsert;
