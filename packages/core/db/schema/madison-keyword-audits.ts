import { newDatabaseId } from '../../api/database-id';
import { char, date, doublePrecision, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { MadisonCheckKey } from './madison-findings';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** What matched a search term: one of our keywords, or an AI Max expansion. */
export const MADISON_MATCH_SOURCES = ['ADVERTISER_PROVIDED_KEYWORD', 'AI_MAX_BROAD_MATCH', 'AI_MAX_KEYWORDLESS'] as const;
export type MadisonMatchSource = (typeof MADISON_MATCH_SOURCES)[number];

export interface MadisonAuditTotals {
  items: number;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
}

export interface MadisonAuditSourceEconomics extends MadisonAuditTotals {
  cpa: number | null;
  cpc: number | null;
  zeroConversionSpend: number;
}

export interface MadisonKeywordAuditTotals {
  keywords: { enabled: number; withTraffic: number; flagged: number; spend: number; conversions: number };
  /** `truncated` counts the search terms left out once the audit was full. */
  searchTerms: { audited: number; truncated: number; bySource: Partial<Record<MadisonMatchSource | 'OTHER', MadisonAuditTotals>> };
  flagged: Partial<Record<MadisonCheckKey, number>>;
}

/** One campaign's keyword and AI Max economics over the audit window, as the worker computed them. */
export interface MadisonKeywordAuditCampaign {
  campaignId: string;
  campaignName: string | null;
  aiMaxEnabled: boolean | null;
  textCustomization: boolean | null;
  finalUrlExpansion: boolean | null;
  /** Ad groups where search term matching is switched off, by name. */
  stmDisabledAdGroups: string[];
  keywords: { count: number; flagged: number };
  keyword: MadisonAuditSourceEconomics;
  aiMax: MadisonAuditSourceEconomics;
  /** AI Max spend over the campaign's search-term spend; null without spend. */
  aiShare: number | null;
  landingPages: string[];
}

export interface MadisonKeywordAuditCampaignReview {
  campaignId: string;
  verdict: string;
  comment: string;
}

/**
 * One row per weekly keyword audit: the scope the worker built and, once Madison answered, her summary. `campaigns` is the
 * worker's and `campaignReviews` Madison's, so neither side rewrites the other's column.
 */
export const madisonKeywordAudits = pgTable(
  'madison_keyword_audits',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    weekEnding: date().notNull(),
    fromDate: date().notNull(),
    toDate: date().notNull(),
    sweepId: char({ length: 24 }),
    totals: jsonb().$type<MadisonKeywordAuditTotals>().notNull(),
    campaigns: jsonb().$type<MadisonKeywordAuditCampaign[]>().notNull(),
    campaignReviews: jsonb().$type<MadisonKeywordAuditCampaignReview[]>(),
    summary: text(),
    /** In the account's currency. The column kept the name it had when every account was in euros (renaming it needs a manual migration). */
    lostAmount: doublePrecision('lost_eur'),
    reviewedAt: timestamp(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_keyword_audits_week_idx').on(table.workspaceId, table.customerId, table.weekEnding),
    index('madison_keyword_audits_recent_idx').on(table.workspaceId, table.customerId, table.weekEnding.desc()),
  ],
);

export type MadisonKeywordAuditRow = typeof madisonKeywordAudits.$inferSelect;
export type MadisonKeywordAuditInsert = typeof madisonKeywordAudits.$inferInsert;
