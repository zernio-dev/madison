/** How many routines and follow-ups a workspace of a hosted Madison has at most: see `routine-limit.ts`. */
export const LIVE_ROUTINES_MAX = 50;
/** The same for the routines in Deleted, which wait there until the purge or "Delete forever". */
export const DELETED_ROUTINES_MAX = 500;

/** What the routine checks say when they refuse a draft: plain sentences the dialogs show under the field at fault. */
export const ROUTINE_ISSUES = {
  noSuchDay: "That day doesn't exist.",
  rangeReversed: 'The range starts after it ends.',
  rangeInFuture: "The range can't end in the future.",
  rangeTooLong: 'That range is longer than a year.',
  unknownAccount: "Madison doesn't watch that ad account.",
  campaignOutsideAccounts: "That campaign isn't on the chosen platform.",
  weekdayWithoutWeek: 'Pick days only for a routine that runs on specific days.',
  unknownTimeZone: "Your browser's time zone isn't one Madison knows.",
  timeInPast: 'Pick a time in the future.',
  tooMany: `This workspace has ${LIVE_ROUTINES_MAX} routines and follow-ups, the most it can have. Delete one, then try again.`,
  tooManyDeleted: `This workspace has ${DELETED_ROUTINES_MAX} routines in Deleted, the most it can have. Delete some of them for good, then try again.`,
} as const;

export const ROUTINE_RANGE_MAX_DAYS = 365;
