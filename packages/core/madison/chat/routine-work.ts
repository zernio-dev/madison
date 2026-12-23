import type { ChatRoutineSchedule, ChatRoutineScope } from './contract';
import { routineWeekdays } from './routine-message';

/** What a routine does at each run. */
export interface RoutineWork {
  prompt: string;
  scope: ChatRoutineScope | null;
  schedule: ChatRoutineSchedule | null;
}

/** One form for the same work: keys in any order, an empty scope is none, days in order, and a schedule saved in either of its forms. */
function workOf({ prompt, scope, schedule }: RoutineWork): string {
  const { accounts = [], campaigns = [], dates } = scope ?? {};
  const when =
    schedule && 'every' in schedule
      ? {
          ...schedule,
          minute: schedule.minute ?? 0,
          weekday: undefined,
          weekdays: [...new Set(routineWeekdays(schedule))].sort((a, b) => a - b),
        }
      : schedule;
  return JSON.stringify([prompt.trim(), accounts, campaigns, dates ?? null, when], (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/**
 * Whether a routine then does something else: another text, scope or schedule. Its runs act in the name of the person who last said what
 * they do, so the save (`edit-routine.ts`) and the card that asks for it use this one answer.
 */
export const changesWork = (saved: RoutineWork, next: RoutineWork): boolean => workOf(saved) !== workOf(next);
