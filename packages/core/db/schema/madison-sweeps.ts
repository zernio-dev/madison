import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export type MadisonSweepKind = 'hourly' | 'daily' | 'weekly';
export type MadisonSweepTrigger = 'cron' | 'manual';
export type MadisonSweepStatus = 'running' | 'ok' | 'skipped' | 'parked' | 'failed';
export type MadisonSourceStatus = 'ok' | 'failed' | 'cached' | 'skipped';

export interface MadisonSweepSummary {
  checks: Record<string, 'ran' | 'skipped'>;
  sources: Record<string, { status: MadisonSourceStatus; error?: string; rows?: number }>;
  counts: {
    opened: number;
    escalated: number;
    resolved: number;
    refreshed: number;
    /** Only on sweeps from when a finding could be snoozed. */ unsnoozed?: number;
  };
  /** A daily check that read nothing and is tried once more on its day (madison/second-check.ts). */
  second?: { hour: string; of: string; why: string };
}

export interface MadisonDailyReport {
  kind: 'daily';
  /** The last day the report's week counts. */
  date: string;
}

export interface MadisonWeeklyReport {
  kind: 'weekly';
  weekEnding: string;
}

export type MadisonSweepReport = MadisonDailyReport | MadisonWeeklyReport;

export const madisonSweeps = pgTable(
  'madison_sweeps',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    kind: text().$type<MadisonSweepKind>().notNull(),
    trigger: text().$type<MadisonSweepTrigger>().notNull(),
    customerId: text().notNull(),
    startedAt: timestamp().notNull(),
    finishedAt: timestamp(),
    status: text().$type<MadisonSweepStatus>().notNull().default('running'),
    summary: jsonb().$type<MadisonSweepSummary>(),
    report: jsonb().$type<MadisonSweepReport>(),
    error: text(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_sweeps_kind_started_idx').on(table.workspaceId, table.kind, table.startedAt.desc()),
    // The sweep lock: at most one running sweep of a kind per ad account. A second insert of a running row is refused,
    // so two schedulers, two deliveries of one queue message or a cron beside a manual run cannot both start one.
    uniqueIndex('madison_sweeps_running_idx')
      .on(table.workspaceId, table.customerId, table.kind)
      .where(sql`${table.status} = 'running'`),
    check('madison_sweeps_kind_check', sql`${table.kind} in ('hourly','daily','weekly')`),
    check('madison_sweeps_trigger_check', sql`${table.trigger} in ('cron','manual')`),
    check('madison_sweeps_status_check', sql`${table.status} in ('running','ok','skipped','parked','failed')`),
  ],
);

export type MadisonSweepRow = typeof madisonSweeps.$inferSelect;
