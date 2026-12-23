import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_CHECK_KEYS = [
  'spend-pace',
  'zero-delivery',
  'status-flip',
  'cpc-blowout',
  'cpc-drift',
  'conversion-health',
  'budget-limited',
  'frequency',
  'search-term-waste',
  'keyword-waste',
  'negative-conflict',
  'off-brand',
  'term-cpc-outlier',
  // The open alert of an ad rule that a person on the team made, on Madison's Rules page or in Zernio.
  'user-rule',
] as const;
export type MadisonCheckKey = (typeof MADISON_CHECK_KEYS)[number];

export const MADISON_SEVERITIES = ['info', 'warn', 'critical'] as const;
export type MadisonSeverity = (typeof MADISON_SEVERITIES)[number];
export type MadisonFindingState = 'open' | 'acked' | 'snoozed' | 'resolved';
/** A condition resolves when a sweep that ran its check no longer detects it; an event resolves on ack or after a TTL. */
export type MadisonFindingLifecycle = 'condition' | 'event';

export interface MadisonFindingScope {
  campaignId?: string;
  campaignName?: string | null;
  adGroupId?: string;
  adGroupName?: string | null;
  adId?: string;
  objectType?: string;
  objectId?: string;
  term?: string;
}

export type MadisonFindingEvidence = Record<string, string | number | boolean | null>;

export interface MadisonBaselineSummary {
  median: number;
  mad: number;
  n: number;
  label: string;
}

export const madisonFindings = pgTable(
  'madison_findings',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    key: text().notNull(),
    checkKey: text().$type<MadisonCheckKey>().notNull(),
    lifecycle: text().$type<MadisonFindingLifecycle>().notNull(),
    title: text().notNull(),
    scope: jsonb().$type<MadisonFindingScope>().notNull(),
    severity: text().$type<MadisonSeverity>().notNull(),
    state: text().$type<MadisonFindingState>().notNull().default('open'),
    firstSeenAt: timestamp().notNull(),
    lastSeenAt: timestamp().notNull(),
    occurrences: integer().notNull().default(1),
    resolvedAt: timestamp(),
    snoozedUntil: timestamp(),
    ackedBy: text(),
    evidence: jsonb().$type<MadisonFindingEvidence>().notNull(),
    baseline: jsonb().$type<MadisonBaselineSummary>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_findings_live_key_idx')
      .on(table.workspaceId, table.customerId, table.key)
      .where(sql`${table.state} <> 'resolved'`),
    index('madison_findings_state_seen_idx').on(table.workspaceId, table.customerId, table.state, table.lastSeenAt.desc()),
    check('madison_findings_severity_check', sql`${table.severity} in ('info','warn','critical')`),
    check('madison_findings_state_check', sql`${table.state} in ('open','acked','snoozed','resolved')`),
    check('madison_findings_lifecycle_check', sql`${table.lifecycle} in ('condition','event')`),
  ],
);

export type MadisonFindingRow = typeof madisonFindings.$inferSelect;
export type MadisonFindingInsert = typeof madisonFindings.$inferInsert;
