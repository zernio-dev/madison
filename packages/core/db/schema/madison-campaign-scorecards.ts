import { newDatabaseId } from '../../api/database-id';
import { char, date, index, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export interface MadisonScorecardTotals {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface MadisonScorecardWindow extends MadisonScorecardTotals {
  cpa: number | null;
  ctr: number | null;
}

/** The last seven full days ending yesterday, newest data first: what the Monitoring page shows. Not settled, so no check reads it. */
export interface MadisonScorecardRecent extends MadisonScorecardTotals {
  from: string;
  to: string;
}

/** `w0` is the final week ending on the scored date, `w1` and `w2` the two before it. `recent` is absent on scorecards built before it existed. */
export interface MadisonScorecardWindows {
  w0: MadisonScorecardWindow;
  w1: MadisonScorecardWindow;
  w2: MadisonScorecardWindow;
  recent?: MadisonScorecardRecent;
}

export interface MadisonScorecardCpa {
  /** Median and MAD of the previous weekly CPAs. */
  baseline: { median: number; mad: number; n: number } | null;
  vsBaseline: number | null;
}

export interface MadisonScorecardEfficiency {
  conversionShare: number;
  spendShare: number;
  /** `conversionShare / spendShare`; null when the campaign spent nothing. */
  index: number | null;
}

export interface MadisonScorecardImpressionShare {
  share: number;
  lostToBudget: number;
  lostToRank: number;
  impressions: number;
  spend: number;
}

export const MADISON_AD_STRENGTHS = ['EXCELLENT', 'GOOD', 'AVERAGE', 'POOR', 'UNSPECIFIED'] as const;
export type MadisonAdStrength = (typeof MADISON_AD_STRENGTHS)[number];
export type MadisonAdStrengthCounts = Record<MadisonAdStrength, number>;

/** One row per delivering campaign per scored date (D-2, the last final day). */
export const madisonCampaignScorecards = pgTable(
  'madison_campaign_scorecards',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    campaignId: text().notNull(),
    date: date().notNull(),
    campaignName: text(),
    channelType: text(),
    day: jsonb().$type<MadisonScorecardTotals>().notNull(),
    windows: jsonb().$type<MadisonScorecardWindows>().notNull(),
    cpa: jsonb().$type<MadisonScorecardCpa>().notNull(),
    efficiency: jsonb().$type<MadisonScorecardEfficiency>().notNull(),
    /** Google's search impression share; null on Meta and on campaigns with no search impressions. */
    impressionShare: jsonb().$type<MadisonScorecardImpressionShare>(),
    /** Google's ad strength counts; null on Meta, which has none. */
    adStrength: jsonb().$type<MadisonAdStrengthCounts>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_campaign_scorecards_campaign_date_idx').on(table.workspaceId, table.customerId, table.campaignId, table.date),
    index('madison_campaign_scorecards_date_idx').on(table.workspaceId, table.customerId, table.date.desc()),
  ],
);

export type MadisonCampaignScorecardRow = typeof madisonCampaignScorecards.$inferSelect;
export type MadisonCampaignScorecardInsert = typeof madisonCampaignScorecards.$inferInsert;
