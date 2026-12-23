import { newDatabaseId } from '../../api/database-id';
import { sql } from 'drizzle-orm';
import { char, check, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';
import type { MadisonSeverity } from './madison-findings';
import type { MadisonSweepKind } from './madison-sweeps';

/** `change` is an edit someone made in the ad account, `run-failed` a sweep that broke; the rest happen to a finding. */
export const MADISON_EVENT_TYPES = ['change', 'opened', 'escalated', 'resolved', 'acked', 'snoozed', 'unsnoozed', 'run-failed'] as const;
export type MadisonEventType = (typeof MADISON_EVENT_TYPES)[number];

/** One `change_event` as Google reports it: only the fields it touched, before in `old`, after in `new`, a side left out when empty. */
export interface MadisonAccountChange {
  operation: string;
  resourceType: string | null;
  resourceName: string | null;
  client: string | null;
  old?: Record<string, unknown>;
  new?: Record<string, unknown>;
  /**
   * Set on a change read from a Google Ads "Change history report" export instead of the API: the export says what
   * changed in words (`lines`, headline first) and names the campaign and ad group. `key` identifies the row of the
   * export, so importing the same export twice stores it once.
   */
  report?: { key: string; lines: string[]; campaignName: string | null; adGroupName: string | null };
  /**
   * Set on a change read from Meta's activity log: Meta's own words for it, the names it had then (a removed object's are gone from the live
   * lists) and `extra`, the row's `extra_data` as Meta sent it. `automated` is a test campaign or an audience sync, not a decision someone made.
   */
  activity?: {
    eventType: string;
    label: string | null;
    objectName: string | null;
    campaignName: string | null;
    adSetName: string | null;
    automated: boolean;
    extra: string | null;
  };
}

export interface MadisonEventDetails {
  fromSeverity?: MadisonSeverity;
  toSeverity?: MadisonSeverity;
  until?: string;
  reason?: string;
  change?: MadisonAccountChange;
  run?: { kind: MadisonSweepKind; status: 'failed' | 'parked'; error: string | null };
}

export const madisonEvents = pgTable(
  'madison_events',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    customerId: text().notNull(),
    type: text().$type<MadisonEventType>().notNull(),
    /** When it happened: for a `change`, the moment Google recorded it, not the sweep that read it. */
    at: timestamp().notNull(),
    severity: text().$type<MadisonSeverity>().notNull(),
    campaignId: text(),
    adGroupId: text(),
    findingId: char({ length: 24 }),
    /** `madison` for what a sweep did, the staff email for ack and snooze, the Google Ads user for a `change` (null when Google names none). */
    actor: text(),
    details: jsonb().$type<MadisonEventDetails>(),
    sweepId: char({ length: 24 }),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    index('madison_events_customer_at_idx').on(table.workspaceId, table.customerId, table.at.desc()),
    check(
      'madison_events_type_check',
      sql`${table.type} in ('change','opened','escalated','resolved','acked','snoozed','unsnoozed','run-failed')`,
    ),
  ],
);

export type MadisonEventRow = typeof madisonEvents.$inferSelect;
