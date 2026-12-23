import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { boolean, char, check, doublePrecision, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { MadisonSeverity } from './madison-findings';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_REVIEW_VERDICTS = ['real', 'expected', 'noise'] as const;
export type MadisonReviewVerdict = (typeof MADISON_REVIEW_VERDICTS)[number];

/** What Madison would change; nothing ever applies it. */
export interface MadisonProposedFix {
  action: string;
  target: string;
  rationale: string;
}

/** Madison's read of one finding after a sweep; the row of the latest sweep per finding is the one the page shows. */
export const madisonFindingReviews = pgTable(
  'madison_finding_reviews',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    findingId: char({ length: 24 }).notNull(),
    /** When the reviewed sweep started: reviews are ordered by it, so a job that finishes late never overrides a newer sweep's review. */
    sweepStartedAt: timestamp().notNull(),
    /** The madison-agentd `sweep-review` job the review came from. */
    jobId: char({ length: 24 }).notNull(),
    important: boolean().notNull(),
    /** The finding's severity when it was reviewed; once the finding escalates past it, the verdict no longer hides it. */
    findingSeverity: text().$type<MadisonSeverity>().notNull(),
    verdict: text().$type<MadisonReviewVerdict>().notNull(),
    confidence: doublePrecision().notNull(),
    cause: text().notNull(),
    explanation: text().notNull(),
    proposedFix: jsonb().$type<MadisonProposedFix>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_finding_reviews_finding_idx').on(
      table.workspaceId,
      table.findingId,
      table.sweepStartedAt.desc(),
      table.createdAt.desc(),
    ),
    uniqueIndex('madison_finding_reviews_job_finding_idx').on(table.workspaceId, table.jobId, table.findingId),
    check('madison_finding_reviews_verdict_check', sql`${table.verdict} in ('real','expected','noise')`),
  ],
);

export type MadisonFindingReviewRow = typeof madisonFindingReviews.$inferSelect;
