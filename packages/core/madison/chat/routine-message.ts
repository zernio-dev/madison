import { sitesLine } from '@madison/chat-tools';
import { madisonAccounts, madisonConfig, MADISON_PLATFORM_NAMES } from '../config';
import { formatDate } from '../format';
import { accountClock, accountInstant, shiftDate } from '../schedule';
import type { ChatRoutine, ChatRoutineDates, ChatRoutineSchedule } from './contract';

type Preset = Extract<ChatRoutineDates, { preset: string }>['preset'];

export const ROUTINE_DATE_PRESET_LABELS: Record<Preset, string> = {
  yesterday: 'yesterday',
  last_7_days: 'last 7 days',
  last_14_days: 'last 14 days',
  last_30_days: 'last 30 days',
  last_week: 'last week (Mon to Sun)',
  month_to_date: 'month to date',
  last_month: 'last month',
};

/**
 * madison-agentd (apps/server/src/agent-actions.ts, UNATTENDED_MARK) and the agent-actions route (`isUnattendedRun`) refuse
 * the routine and alert writes in a turn whose message holds this line: keep its start as it is.
 */
const UNATTENDED = 'Nobody is watching this run: do not ask questions, state any assumption you make, and finish with a short summary.';
const COMPARE = 'Compare with your earlier checks in this conversation and say what changed since the last one.';
/**
 * madison-agentd's message body takes no metadata, so a scheduled run is told apart by its header. The stopwatch makes
 * that header one staff do not type: a staff message starting "Follow-up, " is not a scheduled one.
 */
const SCHEDULED_MARK = '⏱';
const SCHEDULED_CHECK = new RegExp(`^${SCHEDULED_MARK} (Scheduled check \\d+|Follow-up), `);

const dayOfWeek = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const firstOfMonth = (day: string) => `${day.slice(0, 8)}01`;

/** `today` is the routine zone's date: "yesterday" in a time zone east of UTC is not yesterday in UTC for the first hours of a day. */
function presetRange({ preset, today }: { preset: Preset; today: string }): { from: string; to: string } {
  const yesterday = shiftDate(today, -1);
  if (preset === 'yesterday') return { from: yesterday, to: yesterday };
  if (preset === 'last_7_days') return { from: shiftDate(today, -7), to: yesterday };
  if (preset === 'last_14_days') return { from: shiftDate(today, -14), to: yesterday };
  if (preset === 'last_30_days') return { from: shiftDate(today, -30), to: yesterday };
  if (preset === 'month_to_date') return { from: firstOfMonth(yesterday), to: yesterday };
  if (preset === 'last_month') {
    const end = shiftDate(firstOfMonth(today), -1);
    return { from: firstOfMonth(end), to: end };
  }
  const thisMonday = shiftDate(today, -((dayOfWeek(today) + 6) % 7));
  return { from: shiftDate(thisMonday, -7), to: shiftDate(thisMonday, -1) };
}

export function resolveRoutineDates(
  dates: ChatRoutineDates,
  { now, timeZone }: { now: Date; timeZone: string },
): { from: string; to: string; label: string } {
  if ('from' in dates) return { from: dates.from, to: dates.to, label: `${dates.from} → ${dates.to}` };
  const { from, to } = presetRange({ preset: dates.preset, today: accountClock({ now, timeZone }).date });
  return { from, to, label: `${ROUTINE_DATE_PRESET_LABELS[dates.preset]} = ${from} → ${to} (${timeZone})` };
}

type RecurringSchedule = Extract<ChatRoutineSchedule, { every: string }>;

/** The days a weekly schedule runs on, whichever way it was saved. */
export const routineWeekdays = ({ weekdays, weekday }: Pick<RecurringSchedule, 'weekdays' | 'weekday'>): number[] =>
  weekdays ?? (weekday === undefined ? [] : [weekday]);

function runsOn({ schedule, day }: { schedule: RecurringSchedule; day: string }): boolean {
  const weekday = dayOfWeek(day);
  if (schedule.every === 'weekday') return weekday >= 1 && weekday <= 5;
  if (schedule.every === 'week') return routineWeekdays(schedule).includes(weekday);
  return true;
}

const twoDigits = (value: number) => String(value).padStart(2, '0');

/** The first run strictly after `after`, at the time in the schedule's zone across DST changes; null once a one-off has passed. */
export function nextRunAt(schedule: ChatRoutineSchedule, after: Date): Date | null {
  if ('at' in schedule) {
    const at = new Date(schedule.at);
    return at > after ? at : null;
  }
  const today = accountClock({ now: after, timeZone: schedule.timeZone }).date;
  for (let offset = 0; offset <= 8; offset++) {
    const day = shiftDate(today, offset);
    if (!runsOn({ schedule, day })) continue;
    const at = accountInstant({
      dateTime: `${day} ${twoDigits(schedule.hour)}:${twoDigits(schedule.minute ?? 0)}:00`,
      timeZone: schedule.timeZone,
    });
    if (at > after) return at;
  }
  return null;
}

/** The zone a routine's dates resolve in: its schedule's, else the one the caller gives, else the Google account's. */
function routineTimeZone({ routine, timeZone }: { routine: Pick<ChatRoutine, 'schedule'>; timeZone?: string }): string {
  return routine.schedule?.timeZone ?? timeZone ?? madisonConfig().timeZone;
}

function accountLabel(customerId: string): string {
  const account = madisonAccounts().find((one) => one.customerId === customerId);
  return account ? `${MADISON_PLATFORM_NAMES[account.platform]} ${customerId}` : customerId;
}

function scopeBlock({ scope, now, timeZone }: { scope: NonNullable<ChatRoutine['scope']>; now: Date; timeZone: string }): string[] {
  const lines: string[] = [];
  if (scope.accounts?.length) lines.push(`- Accounts: ${scope.accounts.map(accountLabel).join('; ')}`);
  if (scope.campaigns?.length)
    lines.push(
      `- Campaigns: ${scope.campaigns.map((one) => `"${one.name}" (${accountLabel(one.customerId).split(' ')[0]} ${one.campaignId})`).join(', ')}`,
    );
  if (scope.dates) lines.push(`- Dates: ${resolveRoutineDates(scope.dates, { now, timeZone }).label}`);
  return lines.length > 0 ? ['Routine scope', ...lines] : [];
}

/**
 * The message a run sends: the scope block, then the prompt. `check` numbers a run posted into an existing conversation
 * (a same-thread routine or a follow-up), which then opens with a header the chat shows as scheduled and asks for a comparison.
 */
export function buildRoutineMessage({
  routine,
  now,
  unattended,
  check,
  dates,
  timeZone,
  website,
}: {
  routine: Pick<ChatRoutine, 'prompt' | 'scope' | 'schedule' | 'kind'>;
  now: Date;
  unattended: boolean;
  check?: number;
  /** Replaces the routine's own period for this run only. */
  dates?: ChatRoutineDates;
  timeZone?: string;
  /** The company's own website, as a person typed it in the set-up: an unattended run may open it. */
  website?: string | null;
}): string {
  const zone = routineTimeZone({ routine, timeZone });
  const scope = { ...routine.scope, ...(dates ? { dates } : {}) };
  const day = formatDate({ iso: now.toISOString(), timeZone: zone });
  const header =
    check === undefined ? [] : [`${SCHEDULED_MARK} ${routine.kind === 'followup' ? 'Follow-up' : `Scheduled check ${check}`}, ${day}`];
  const block = scopeBlock({ scope, now, timeZone: zone });
  // The sites are of the prompt only: the scope has names of campaigns, which are not of the person who wrote the routine. This stays the
  // last section, because sitesOfRun reads it there.
  const footer = [
    ...(check === undefined ? [] : [COMPARE]),
    ...(unattended ? [UNATTENDED, sitesLine({ prompt: routine.prompt, website })] : []),
  ];
  const sections = [header.join('\n'), block.join('\n'), routine.prompt, footer.join('\n')].filter((section) => section.length > 0);
  return sections.join('\n\n');
}

/** Whether a message is a scheduled, unattended run's (it ends with the line telling Madison nobody is watching). */
export function isUnattendedRun(text: string): boolean {
  return text.includes(UNATTENDED);
}

/** Whether a message in a chat came from a scheduled run rather than from staff. */
export function isScheduledCheck(text: string): boolean {
  return SCHEDULED_CHECK.test(text);
}
