import type { ChatRoutine } from '@madison/core/madison';
import { nextRunAt } from '@madison/core/madison/chat/routine-message';
import { accountClock, accountInstant, shiftDate } from '@madison/core/madison/schedule';

interface CalendarRun {
  routine: ChatRoutine;
  at: Date;
  time: string;
}

export interface CalendarDay {
  date: string;
  runs: CalendarRun[];
}

/** A guard against a schedule that never moves past `until`; an every-day routine has seven runs a week. */
const MAX_RUNS_PER_WEEK = 14;

const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export function weekStart(date: string): string {
  return shiftDate(date, -((dayOfWeek(date) + 6) % 7));
}

export const todayIn = ({ now, timeZone }: { now: Date; timeZone: string }) => accountClock({ now, timeZone }).date;

/** Past days of the week list what the schedule said, not what actually ran; paused routines are left out. */
export function weekOfRuns({ routines, monday, timeZone }: { routines: ChatRoutine[]; monday: string; timeZone: string }): CalendarDay[] {
  const from = accountInstant({ dateTime: `${monday} 00:00:00`, timeZone });
  const until = accountInstant({ dateTime: `${shiftDate(monday, 7)} 00:00:00`, timeZone });
  const days: CalendarDay[] = Array.from({ length: 7 }, (_, offset) => ({ date: shiftDate(monday, offset), runs: [] }));
  for (const routine of routines) {
    if (!routine.enabled || !routine.schedule) continue;
    let after = new Date(from.getTime() - 1);
    for (let n = 0; n < MAX_RUNS_PER_WEEK; n++) {
      const at = nextRunAt(routine.schedule, after);
      if (!at || at >= until) break;
      const clock = accountClock({ now: at, timeZone });
      const day = days.find((one) => one.date === clock.date);
      if (day) day.runs.push({ routine, at, time: timeOf({ at, timeZone }) });
      after = at;
    }
  }
  for (const day of days) day.runs.sort((a, b) => a.at.getTime() - b.at.getTime() || a.routine.name.localeCompare(b.routine.name));
  return days;
}

function timeOf({ at, timeZone }: { at: Date; timeZone: string }): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at);
}
