import { sql } from 'drizzle-orm';
import { check, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_NOTE_MAX_LENGTH = 2000;

/** One row per campaign ever noted: staff write their note from the Campaigns tab, jobs replace Madison's. */
export const madisonCampaignNotes = pgTable(
  'madison_campaign_notes',
  {
    customerId: text().notNull(),
    campaignId: text().notNull(),
    campaignName: text(),
    staffNote: text(),
    staffNoteBy: text(),
    staffNoteAt: timestamp(),
    madisonNote: text(),
    madisonNoteAt: timestamp(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [
    workspaceRowSecurity(),
    primaryKey({ columns: [table.workspaceId, table.customerId, table.campaignId] }),
    check(
      'madison_campaign_notes_staff_note_length_check',
      sql`char_length(${table.staffNote}) <= ${sql.raw(String(MADISON_NOTE_MAX_LENGTH))}`,
    ),
    check(
      'madison_campaign_notes_madison_note_length_check',
      sql`char_length(${table.madisonNote}) <= ${sql.raw(String(MADISON_NOTE_MAX_LENGTH))}`,
    ),
  ],
);

export type MadisonCampaignNoteRow = typeof madisonCampaignNotes.$inferSelect;
