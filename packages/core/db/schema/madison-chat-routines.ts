import { newDatabaseId } from '../../api/database-id';
import { boolean, char, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

export const MADISON_ROUTINE_DATE_PRESETS = [
  'yesterday',
  'last_7_days',
  'last_14_days',
  'last_30_days',
  'last_week',
  'month_to_date',
  'last_month',
] as const;
export type MadisonRoutineDatePreset = (typeof MADISON_ROUTINE_DATE_PRESETS)[number];
/** A preset is resolved in the routine's zone when it runs; a fixed range is `YYYY-MM-DD` both ends. */
export type MadisonRoutineDates = { preset: MadisonRoutineDatePreset } | { from: string; to: string };

/** Absent fields mean everything: every account, every campaign, whatever period the prompt names. */
export interface MadisonRoutineScope {
  accounts?: string[];
  /** `name` is kept for the prompt and the dialog, so neither needs the scorecards to say what the campaign was. */
  campaigns?: Array<{ customerId: string; campaignId: string; name: string }>;
  dates?: MadisonRoutineDates;
}

export const MADISON_ROUTINE_CADENCES = ['day', 'weekday', 'week'] as const;
/**
 * Recurring at `hour`:`minute` in `timeZone` (no `minute` is :00), or once `at` an instant (a follow-up). `week` runs on `weekdays` (0 is Sunday);
 * a routine saved before several days could be picked holds its one day in `weekday`.
 */
export type MadisonRoutineSchedule =
  | {
      every: (typeof MADISON_ROUTINE_CADENCES)[number];
      weekdays?: number[];
      weekday?: number;
      hour: number;
      minute?: number;
      timeZone: string;
    }
  | { at: string; timeZone: string };

export const MADISON_ROUTINE_THREADS = ['new', 'same'] as const;
export type MadisonRoutineThread = (typeof MADISON_ROUTINE_THREADS)[number];
export const MADISON_ROUTINE_KINDS = ['routine', 'followup'] as const;
export type MadisonRoutineKind = (typeof MADISON_ROUTINE_KINDS)[number];

/** A named prompt staff run on Madison, by hand or on a schedule; shared by all staff. A follow-up is a one-off bound to one chat. */
export const madisonChatRoutines = pgTable(
  'madison_chat_routines',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    name: text().notNull(),
    prompt: text().notNull(),
    userEmail: text().notNull(),
    ...requiredTimestamps(),
    scope: jsonb().$type<MadisonRoutineScope>(),
    schedule: jsonb().$type<MadisonRoutineSchedule>(),
    thread: text().$type<MadisonRoutineThread>().notNull().default('new'),
    /** The chat a `same` routine or a follow-up posts into. */
    threadSessionId: char({ length: 24 }),
    kind: text().$type<MadisonRoutineKind>().notNull().default('routine'),
    enabled: boolean().notNull().default(true),
    /** Moved forward by the run that claims it, so two overlapping crons cannot both run it. */
    nextRunAt: timestamp(),
    lastRunAt: timestamp(),
    lastSessionId: char({ length: 24 }),
    lastError: text(),
    /** Numbers the checks a same-thread routine posts. */
    runCount: integer().notNull().default(0),
    /** Set when staff (or Madison, with a staff Allow) delete the routine: it stays in Deleted 30 days, never runs, then the daily purge removes it. */
    deletedAt: timestamp(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), index('madison_chat_routines_name_idx').on(table.workspaceId, table.name)],
);

export type MadisonChatRoutineRow = typeof madisonChatRoutines.$inferSelect;
