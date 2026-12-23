import { z } from 'zod';
import { MADISON_ROUTINE_CADENCES, MADISON_ROUTINE_DATE_PRESETS, MADISON_ROUTINE_THREADS } from '../../db/schema/madison-chat-routines';
import { madisonCustomerIds } from '../config';
import { shiftDate } from '../schedule';
import { CHAT_MESSAGE_MAX_LENGTH } from './contract';
import { ROUTINE_ISSUES, ROUTINE_RANGE_MAX_DAYS } from './routine-issues';
import { isTimeZone } from '../format';

const CHAT_ROUTINE_NAME_MAX_LENGTH = 80;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A calendar day that exists: `2025-13-01` matches the shape but not the calendar. */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Use YYYY-MM-DD' })
  .refine((day) => !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day), {
    error: ROUTINE_ISSUES.noSuchDay,
  });

const timeZoneSchema = z.string().min(1).max(64).refine(isTimeZone, { error: ROUTINE_ISSUES.unknownTimeZone });

const routineDatesSchema = z.union([z.object({ preset: z.enum(MADISON_ROUTINE_DATE_PRESETS) }), z.object({ from: isoDay, to: isoDay })]);

const madisonCustomerId = z.string().refine((id) => madisonCustomerIds().includes(id), { error: ROUTINE_ISSUES.unknownAccount });

/** A fixed range may end today in the furthest-ahead zone, hence one day past UTC's today. Both ends count as days of the range. */
function checkFixedRange({ dates, ctx }: { dates: z.infer<typeof routineDatesSchema>; ctx: z.RefinementCtx }) {
  if (!('from' in dates)) return;
  const latest = shiftDate(new Date().toISOString().slice(0, 10), 1);
  if (dates.from > dates.to) ctx.addIssue({ code: 'custom', path: ['dates', 'from'], message: ROUTINE_ISSUES.rangeReversed });
  if (dates.to > latest) ctx.addIssue({ code: 'custom', path: ['dates', 'to'], message: ROUTINE_ISSUES.rangeInFuture });
  if ((Date.parse(dates.to) - Date.parse(dates.from)) / DAY_MS + 1 > ROUTINE_RANGE_MAX_DAYS) {
    ctx.addIssue({ code: 'custom', path: ['dates'], message: ROUTINE_ISSUES.rangeTooLong });
  }
}

const routineScopeSchema = z
  .object({
    accounts: z.array(madisonCustomerId).max(10).optional(),
    campaigns: z
      .array(z.object({ customerId: madisonCustomerId, campaignId: z.string().min(1).max(64), name: z.string().max(300) }))
      .max(200)
      .optional(),
    dates: routineDatesSchema.optional(),
  })
  .superRefine(({ accounts, campaigns, dates }, ctx) => {
    campaigns?.forEach((campaign, index) => {
      if (accounts?.length && !accounts.includes(campaign.customerId)) {
        ctx.addIssue({ code: 'custom', path: ['campaigns', index], message: ROUTINE_ISSUES.campaignOutsideAccounts });
      }
    });
    if (dates) checkFixedRange({ dates, ctx });
  });

const weekdaySchema = z.number().int().min(0).max(6);

/** Days are set exactly when the routine runs weekly: `weekdays`, or the single `weekday` a routine saved earlier still holds. */
const recurringScheduleSchema = z
  .object({
    every: z.enum(MADISON_ROUTINE_CADENCES),
    weekdays: z.array(weekdaySchema).min(1).max(7).optional(),
    weekday: weekdaySchema.optional(),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59).optional(),
    timeZone: timeZoneSchema,
  })
  .refine(({ every, weekdays, weekday }) => (every === 'week') === (weekdays !== undefined || weekday !== undefined), {
    error: ROUTINE_ISSUES.weekdayWithoutWeek,
    path: ['weekdays'],
  });

/** What a staff member saves; the run state (next and last run, errors) is the server's. */
export const chatRoutineDraftSchema = z.object({
  name: z.string().trim().min(1).max(CHAT_ROUTINE_NAME_MAX_LENGTH),
  prompt: z.string().trim().min(1).max(CHAT_MESSAGE_MAX_LENGTH),
  scope: routineScopeSchema.nullable().optional().default(null),
  schedule: recurringScheduleSchema.nullable().optional().default(null),
  thread: z.enum(MADISON_ROUTINE_THREADS).optional().default('new'),
  enabled: z.boolean().optional().default(true),
});
/** Pause or resume, from the routine list: the whole of the request. */
export const chatRoutineEnabledSchema = z.strictObject({ enabled: z.boolean() });
export type ChatRoutineDraft = z.infer<typeof chatRoutineDraftSchema>;

/** A follow-up runs once, `at` an instant still ahead, in the chat it was set from. */
export const chatFollowupDraftSchema = z.object({
  at: z.iso.datetime({ offset: true }).refine((at) => Date.parse(at) > Date.now(), { error: ROUTINE_ISSUES.timeInPast }),
  timeZone: timeZoneSchema,
  note: z.string().trim().max(CHAT_MESSAGE_MAX_LENGTH).optional(),
  scope: routineScopeSchema.optional(),
});
export type ChatFollowupDraft = z.infer<typeof chatFollowupDraftSchema>;

/** A one-off run with its period changed for that run only. */
export const chatRoutineRunSchema = z
  .object({ dates: routineDatesSchema.optional(), timeZone: timeZoneSchema.optional() })
  .superRefine(({ dates }, ctx) => {
    if (dates) checkFixedRange({ dates, ctx });
  });
