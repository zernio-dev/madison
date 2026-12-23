import type { MadisonCheckKey } from '../db/schema/madison-findings';

/** What an install with no settings of its own runs on. The browser loads this file, so it imports nothing by value. */

export const DEFAULT_WORKSPACE_ID = 'madison';

/** Five-field crons. Staff pick a routine's minute, so the scheduler looks for due ones every minute. */
export const DEFAULT_SCHEDULES = {
  timeZone: 'UTC',
  hourly: '7 * * * *',
  daily: '20 6 * * *',
  weekly: '40 6 * * 1',
  routines: '* * * * *',
} as const;

/** The classifier's two answers that are no product, for a company whose `searchIntents` do not describe them. */
export const DEFAULT_SEARCH_INTENT_TEXTS = {
  competitor:
    "A product that competes with the company's, or an alternative to one. Searching its name, its pricing, its login, its reviews or alternatives to it all count.",
  offIntent: 'None of these: someone who would not buy any of these products, such as a consumer, a job seeker or a student.',
} as const;

/** The checks an ad rule can express today. */
export const RULE_CHECK_KEYS = [
  'cpc-drift',
  'conversion-health',
  'frequency',
  'zero-delivery',
  'cpc-blowout',
  'spend-pace',
  'budget-limited',
  'search-term-waste',
  'keyword-waste',
  'negative-conflict',
  'term-cpc-outlier',
] as const satisfies readonly MadisonCheckKey[];
export type RuleCheckKey = (typeof RULE_CHECK_KEYS)[number];
