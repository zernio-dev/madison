import { z } from 'zod';

export const AD_RULE_EVERY_MINUTES = [15, 30, 60, 180, 360, 720, 1440] as const;
export const AD_RULE_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const MAX_RUN_TIMES = 24;

const runTimeSchema = z
  .object({
    days: z.array(z.enum(AD_RULE_WEEKDAYS)).min(1).max(7),
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'A time is "HH:MM", 24-hour' }),
  })
  .strict();

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const adRuleQuietHoursSchema = z
  .object({
    from: z.string().regex(CLOCK, { error: 'A time is "HH:MM", 24-hour' }),
    to: z.string().regex(CLOCK, { error: 'A time is "HH:MM", 24-hour' }),
  })
  .strict()
  .refine(({ from, to }) => from !== to, { error: 'Quiet hours need different from and to times', path: ['to'] });

const absentWhenNull = <T extends z.ZodType>(schema: T) =>
  schema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional();

export const adRuleScheduleSchema = z
  .object({
    everyMinutes: absentWhenNull(z.literal(AD_RULE_EVERY_MINUTES)),
    times: absentWhenNull(z.array(runTimeSchema).min(1).max(MAX_RUN_TIMES)),
    startsAt: absentWhenNull(z.iso.datetime({ offset: true })),
    endsAt: absentWhenNull(z.iso.datetime({ offset: true })),
    quietHours: absentWhenNull(adRuleQuietHoursSchema),
  })
  .refine((schedule) => schedule.everyMinutes === undefined || schedule.times === undefined, {
    error: 'Set either everyMinutes or times, not both',
  })
  .refine((schedule) => !schedule.startsAt || !schedule.endsAt || new Date(schedule.startsAt) < new Date(schedule.endsAt), {
    error: 'endsAt must be after startsAt',
    path: ['endsAt'],
  });

export const adRuleRunTimesSchema = z.array(runTimeSchema);

export type AdRuleQuietHours = z.infer<typeof adRuleQuietHoursSchema>;
export type AdRuleRunTime = z.infer<typeof runTimeSchema>;
export type AdRuleSchedule = z.infer<typeof adRuleScheduleSchema>;
