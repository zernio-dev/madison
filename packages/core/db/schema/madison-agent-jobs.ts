import { sql } from 'drizzle-orm';
import { char, check, doublePrecision, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { MadisonFindingEvidence, MadisonSeverity } from './madison-findings';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/** The kinds that run. The table's check also allows `proposals`, the removed proposals job, whose old rows stay. */
export const MADISON_AGENT_JOB_KINDS = ['hourly-triage', 'daily-review', 'weekly-review', 'keyword-audit'] as const;
export type MadisonAgentJobKind = (typeof MADISON_AGENT_JOB_KINDS)[number];

export const MADISON_AGENT_JOB_REASONS = ['opened', 'escalated', 'moved', 'stale', 'requested', 'scheduled'] as const;
export type MadisonAgentJobReason = (typeof MADISON_AGENT_JOB_REASONS)[number];

export const MADISON_AGENT_JOB_STATUSES = ['requested', 'not-accepted', 'succeeded', 'failed', 'invalid-result'] as const;
export type MadisonAgentJobStatus = (typeof MADISON_AGENT_JOB_STATUSES)[number];

export type MadisonJobCandidateWhy = Exclude<MadisonAgentJobReason, 'scheduled'>;

/** A live problem the job was asked about, with the evidence the gate measures the next sweep's movement against. */
export interface MadisonJobCandidate {
  findingId: string;
  severity: MadisonSeverity;
  evidence: MadisonFindingEvidence;
  why: MadisonJobCandidateWhy;
  /**
   * Not shown to Madison: the job is the first review of its account, and stands for all the old problems
   * (decide-triage.ts). The evidence is kept, so that the problem comes back when it moves.
   */
  leftOut?: true;
}

export interface MadisonJobOutcome {
  stored: number;
  items: number;
  skipped: number;
  /** Why the job did not come back as a result: what madison-agentd answered, or what in the result did not fit. */
  error?: string;
}

/** One row per madison-agentd job the app requested; `id` is the job id agentd assigned. */
export const madisonAgentJobs = pgTable(
  'madison_agent_jobs',
  {
    id: char({ length: 24 }).primaryKey(),
    customerId: text().notNull(),
    kind: text().$type<MadisonAgentJobKind>().notNull(),
    sweepId: char({ length: 24 }),
    params: jsonb().$type<Record<string, string>>().notNull(),
    reason: text().$type<MadisonAgentJobReason>().notNull(),
    candidates: jsonb().$type<MadisonJobCandidate[]>().notNull(),
    status: text().$type<MadisonAgentJobStatus>().notNull().default('requested'),
    costUsd: doublePrecision(),
    requestedAt: timestamp().notNull(),
    finishedAt: timestamp(),
    outcome: jsonb().$type<MadisonJobOutcome>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_agent_jobs_requested_idx').on(table.workspaceId, table.customerId, table.requestedAt.desc()),
    check(
      'madison_agent_jobs_kind_check',
      sql`${table.kind} in ('hourly-triage','daily-review','weekly-review','keyword-audit','proposals')`,
    ),
    check('madison_agent_jobs_reason_check', sql`${table.reason} in ('opened','escalated','moved','stale','requested','scheduled')`),
    check('madison_agent_jobs_status_check', sql`${table.status} in ('requested','not-accepted','succeeded','failed','invalid-result')`),
  ],
);

export type MadisonAgentJobRow = typeof madisonAgentJobs.$inferSelect;
export type MadisonAgentJobInsert = typeof madisonAgentJobs.$inferInsert;
