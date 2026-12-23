import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_PROPOSAL_KINDS = ['new-campaign', 'ad-group', 'keywords', 'ad-copy', 'video-ad'] as const;
export type MadisonProposalKind = (typeof MADISON_PROPOSAL_KINDS)[number];

export const MADISON_PROPOSAL_PRIORITIES = ['high', 'medium', 'low'] as const;
export type MadisonProposalPriority = (typeof MADISON_PROPOSAL_PRIORITIES)[number];

export const MADISON_PROPOSAL_DECISIONS = ['accepted', 'rejected'] as const;
export type MadisonProposalDecision = (typeof MADISON_PROPOSAL_DECISIONS)[number];

export const MADISON_KEYWORD_MATCH_TYPES = ['exact', 'phrase', 'broad'] as const;
export type MadisonKeywordMatchType = (typeof MADISON_KEYWORD_MATCH_TYPES)[number];

/** A keyword that Madison sized; a figure that its source did not return is null. */
export interface MadisonProposalKeyword {
  text: string;
  matchType: MadisonKeywordMatchType;
  volume: number | null;
  cpc: number | null;
  difficulty: number | null;
}

/** What a proposal would build; nothing ever applies it to Google Ads. */
export interface MadisonProposalDraft {
  keywords: MadisonProposalKeyword[];
  headlines: string[];
  descriptions: string[];
  landingUrl: string | null;
  videoIdea: string | null;
}

/** A campaign idea Madison drew from what the company shipped, and what staff decided about it (`decision` null while open). */
export const madisonProposals = pgTable(
  'madison_proposals',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    /** The proposals job that made it; for one Madison made in a chat (`create_proposal`), that chat's id. */
    jobId: char({ length: 24 }).notNull(),
    kind: text().$type<MadisonProposalKind>().notNull(),
    campaignId: text(),
    title: text().notNull(),
    why: text().notNull(),
    priority: text().$type<MadisonProposalPriority>().notNull(),
    /** The `madison_proposal_inputs` ids that inspired it. */
    inputIds: text().array().notNull().default([]),
    draft: jsonb().$type<MadisonProposalDraft>().notNull(),
    decision: text().$type<MadisonProposalDecision>(),
    decisionNote: text(),
    decidedBy: text(),
    decidedAt: timestamp(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_proposals_recent_idx').on(table.workspaceId, table.customerId, table.createdAt.desc()),
    index('madison_proposals_job_idx').on(table.workspaceId, table.jobId),
    check('madison_proposals_kind_check', sql`${table.kind} in ('new-campaign','ad-group','keywords','ad-copy','video-ad')`),
    check('madison_proposals_priority_check', sql`${table.priority} in ('high','medium','low')`),
    check('madison_proposals_decision_check', sql`${table.decision} in ('accepted','rejected')`),
  ],
);

export type MadisonProposalRow = typeof madisonProposals.$inferSelect;
export type MadisonProposalInsert = typeof madisonProposals.$inferInsert;
