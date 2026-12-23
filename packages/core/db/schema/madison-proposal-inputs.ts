import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** `email` stays only for rows stored before; Madison no longer collects it. */
export const MADISON_PROPOSAL_SOURCES = ['changelog', 'landing', 'email', 'youtube'] as const;
export type MadisonProposalSource = (typeof MADISON_PROPOSAL_SOURCES)[number];

/** `baseline`: there before the first collection, never proposed. `new`: waits for a proposals job. `used`: a job read it. */
export const MADISON_PROPOSAL_INPUT_STATUSES = ['baseline', 'new', 'used'] as const;
export type MadisonProposalInputStatus = (typeof MADISON_PROPOSAL_INPUT_STATUSES)[number];

export const MADISON_PROPOSAL_SUMMARY_MAX = 1000;
export const MADISON_PROPOSAL_OUTCOME_MAX = 200;

/** Something the company shipped that the daily sweep collected for Madison's proposals: a changelog entry, a landing page or a video. */
export const madisonProposalInputs = pgTable(
  'madison_proposal_inputs',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    source: text().$type<MadisonProposalSource>().notNull(),
    /** The changelog entry id, the page URL or the video id. */
    externalId: text().notNull(),
    title: text().notNull(),
    url: text(),
    summary: text(),
    /** Null for landing pages: the sitemap's lastmod is the build time. */
    publishedAt: timestamp(),
    status: text().$type<MadisonProposalInputStatus>().notNull(),
    usedByJobId: char({ length: 24 }),
    /** Madison's reason when the job that read it made no proposal from it. */
    outcome: text(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    uniqueIndex('madison_proposal_inputs_external_idx').on(table.workspaceId, table.customerId, table.source, table.externalId),
    index('madison_proposal_inputs_status_idx').on(table.workspaceId, table.customerId, table.status, table.createdAt.desc()),
    index('madison_proposal_inputs_job_idx').on(table.workspaceId, table.usedByJobId),
    check('madison_proposal_inputs_source_check', sql`${table.source} in ('changelog','landing','email','youtube')`),
    check('madison_proposal_inputs_status_check', sql`${table.status} in ('baseline','new','used')`),
  ],
);

export type MadisonProposalInputRow = typeof madisonProposalInputs.$inferSelect;
export type MadisonProposalInputInsert = typeof madisonProposalInputs.$inferInsert;
