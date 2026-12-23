import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { bigint, boolean, char, check, doublePrecision, index, integer, jsonb, pgTable, real, text } from 'drizzle-orm/pg-core';
import type { MadisonCheckKey } from './madison-findings';
import { madisonKeywordAudits } from './madison-keyword-audits';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** A keyword we bid on, or a search term Google matched to the account. */
export const MADISON_AUDIT_ITEM_KINDS = ['keyword', 'search-term'] as const;
export type MadisonAuditItemKind = (typeof MADISON_AUDIT_ITEM_KINDS)[number];

export const MADISON_AUDIT_VERDICTS = ['mistake', 'fine', 'watch'] as const;
export type MadisonAuditVerdict = (typeof MADISON_AUDIT_VERDICTS)[number];

/** Who set an item's verdict: the classifier when it was sure of the search's intent at the sweep, Madison for the rest. */
export const MADISON_AUDIT_VERDICT_SOURCES = ['classifier', 'madison'] as const;
export type MadisonAuditVerdictSource = (typeof MADISON_AUDIT_VERDICT_SOURCES)[number];

export const MADISON_AUDIT_ACTION_TYPES = [
  'pause-keyword',
  'remove-keyword',
  'narrow-match-type',
  'negative-exact',
  'negative-phrase',
  'url-exclusion',
  'disable-stm',
  'add-keyword',
  'none',
] as const;
export type MadisonAuditActionType = (typeof MADISON_AUDIT_ACTION_TYPES)[number];

export const MADISON_AUDIT_ACTION_LEVELS = ['campaign', 'ad-group', 'account'] as const;
export type MadisonAuditActionLevel = (typeof MADISON_AUDIT_ACTION_LEVELS)[number];

/** What Madison would do about an item; nothing ever applies it. */
export interface MadisonAuditAction {
  type: MadisonAuditActionType;
  level: MadisonAuditActionLevel;
  target: string;
}

/** One keyword or search term of one audit, with the checks that flagged it and, after the review, Madison's verdict. */
export const madisonKeywordAuditItems = pgTable(
  'madison_keyword_audit_items',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    auditId: char({ length: 24 })
      .notNull()
      .references(() => madisonKeywordAudits.id, { onDelete: 'cascade' }),
    kind: text().$type<MadisonAuditItemKind>().notNull(),
    campaignId: text().notNull(),
    campaignName: text(),
    adGroupId: text(),
    adGroupName: text(),
    text: text().notNull(),
    matchType: text(),
    matchSource: text(),
    criterionId: text(),
    qualityScore: integer(),
    keywordStatus: text(),
    termStatus: text(),
    impressions: integer().notNull(),
    clicks: integer().notNull(),
    costMicros: bigint({ mode: 'number' }).notNull(),
    conversions: doublePrecision().notNull(),
    signals: text().array().$type<MadisonCheckKey[]>().notNull().default([]),
    negated: boolean().notNull().default(false),
    headlines: jsonb().$type<string[]>(),
    landingPage: text(),
    /** The classifier's answer on the text at the sweep, kept with the item: the cached answer moves on, the verdict it set does not. */
    intent: text(),
    intentConfidence: real(),
    verdict: text().$type<MadisonAuditVerdict>(),
    verdictSource: text().$type<MadisonAuditVerdictSource>(),
    reason: text(),
    /** In the account's currency. The column kept the name it had when every account was in euros (renaming it needs a manual migration). */
    lostAmount: doublePrecision('lost_eur'),
    action: jsonb().$type<MadisonAuditAction>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_keyword_audit_items_spend_idx').on(table.workspaceId, table.auditId, table.kind, table.costMicros.desc()),
    index('madison_keyword_audit_items_campaign_idx').on(table.workspaceId, table.auditId, table.campaignId),
    index('madison_keyword_audit_items_verdict_idx').on(table.workspaceId, table.auditId, table.verdict),
    check('madison_keyword_audit_items_kind_check', sql`${table.kind} in ('keyword','search-term')`),
    check('madison_keyword_audit_items_verdict_check', sql`${table.verdict} in ('mistake','fine','watch')`),
    check('madison_keyword_audit_items_verdict_source_check', sql`${table.verdictSource} in ('classifier','madison')`),
  ],
);

export type MadisonKeywordAuditItemRow = typeof madisonKeywordAuditItems.$inferSelect;
export type MadisonKeywordAuditItemInsert = typeof madisonKeywordAuditItems.$inferInsert;
