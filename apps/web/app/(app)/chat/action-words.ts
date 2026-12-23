import { z } from 'zod';
import type { ChatRoutine, ChatRoutineScope } from '@madison/core/madison';
import type { ChatRoutineSchedule } from '@madison/core/madison/chat/contract';
import { ROUTINE_DATE_PRESET_LABELS, routineWeekdays } from '@madison/core/madison/chat/routine-message';

type Preset = keyof typeof ROUTINE_DATE_PRESET_LABELS;
const PRESETS = Object.keys(ROUTINE_DATE_PRESET_LABELS) as Preset[];

/**
 * What a call of Madison's own tools changes, in the words of the app: the card that asks a person to allow it, on every install. A call
 * whose input has a field that has no words here is null: the card then shows the fields as they are, so nothing stays unseen.
 */
const scheduleSchema = z.strictObject({
  every: z.enum(['day', 'weekday', 'week']),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).optional(),
  hour: z.number(),
  minute: z.number().optional(),
  timeZone: z.string(),
});
const scopeSchema = z.strictObject({
  accounts: z.array(z.string()).optional(),
  campaigns: z.array(z.strictObject({ customerId: z.string(), campaignId: z.string(), name: z.string() })).optional(),
  dates: z.union([z.strictObject({ preset: z.enum(PRESETS) }), z.strictObject({ from: z.string(), to: z.string() })]).optional(),
});
const routineFields = {
  name: z.string(),
  prompt: z.string(),
  scope: scopeSchema.nullable().optional(),
  schedule: scheduleSchema.nullable().optional(),
  thread: z.enum(['new', 'same']).optional(),
  enabled: z.boolean().optional(),
};
const id = z.string();
const calls = {
  mcp__madison__create_routine: z.strictObject(routineFields),
  mcp__madison__edit_routine: z.strictObject({ ...z.strictObject(routineFields).partial().shape, routineId: id }),
  mcp__madison__delete_routine: z.strictObject({ routineId: id, name: z.string() }),
  mcp__madison__edit_alert: z.strictObject({
    alertId: id,
    action: z.enum(['feedback', 'clear', 'restore', 'review']),
    feedback: z.enum(['agree', 'disagree']).optional(),
    note: z.string().optional(),
  }),
  mcp__madison__delete_alert: z.strictObject({ alertId: id }),
  mcp__madison__delete_chat: z.strictObject({ sessionId: id }),
  mcp__madison__launch_chat: z.strictObject({
    message: z.string(),
    title: z.string().optional(),
    permissionMode: z.enum(['default', 'plan']).optional(),
  }),
};
type Calls = { [K in keyof typeof calls as K extends `mcp__madison__${infer T}` ? T : never]: z.infer<(typeof calls)[K]> };
type RoutineFields = Partial<Calls['create_routine']>;
export type ActionCall = { [K in keyof Calls]: { tool: K; input: Calls[K] } }[keyof Calls];

/** The call, when every field of it has words; null for any other tool or input. */
export function actionCall({ name, input }: { name: string; input: Record<string, unknown> }): ActionCall | null {
  if (!Object.hasOwn(calls, name)) return null;
  const parsed = calls[name as keyof typeof calls].safeParse(input);
  return parsed.success ? ({ tool: name.slice('mcp__madison__'.length), input: parsed.data } as ActionCall) : null;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const twoDigits = (value: number) => String(value).padStart(2, '0');
const listed = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

/** `Europe/Madrid` is `Madrid time`; a zone with no city keeps its name. */
const zoneWords = (timeZone: string): string =>
  timeZone.includes('/') && !timeZone.startsWith('Etc/') ? `${timeZone.split('/').at(-1)!.replaceAll('_', ' ')} time` : timeZone;

/** `Every Monday at 08:00 (Madrid time)`; the days of a week start on Monday. */
export function scheduleWords(schedule: ChatRoutineSchedule | null): string {
  if (!schedule) return 'Only when a person runs it';
  if ('at' in schedule) return `Once, ${schedule.at} (${zoneWords(schedule.timeZone)})`;
  const days = [...new Set(routineWeekdays(schedule))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => DAYS[day]!);
  const every = { day: 'Every day', weekday: 'Every weekday', week: `Every ${listed(days)}` }[schedule.every];
  return `${every} at ${twoDigits(schedule.hour)}:${twoDigits(schedule.minute ?? 0)} (${zoneWords(schedule.timeZone)})`;
}

export interface ActionLine {
  label: string;
  value: string;
  /** What it is now, when the call changes it. */
  before?: string;
}

function scopeLines(scope: ChatRoutineScope | null, accountName: (customerId: string) => string): ActionLine[] {
  const { accounts = [], campaigns = [], dates } = scope ?? {};
  return [
    { label: 'Ad accounts', value: accounts.length > 0 ? listed(accounts.map(accountName)) : 'All' },
    // With the account and the id: the name comes from the call, and the run goes by the id.
    {
      label: 'Campaigns',
      value:
        campaigns.length > 0
          ? listed(campaigns.map(({ name, customerId, campaignId }) => `${name} (${accountName(customerId)}, ${campaignId})`))
          : 'All',
    },
    {
      label: 'Dates',
      value: !dates ? 'As the text says' : 'preset' in dates ? ROUTINE_DATE_PRESET_LABELS[dates.preset] : `${dates.from} to ${dates.to}`,
    },
  ];
}

/** A line for each field that `fields` has. */
function routineLines(fields: RoutineFields, accountName: (customerId: string) => string): ActionLine[] {
  const { name, prompt, scope, schedule, thread, enabled } = fields;
  return [
    ...(name === undefined ? [] : [{ label: 'Name', value: name }]),
    ...(schedule === undefined ? [] : [{ label: 'When', value: scheduleWords(schedule) }]),
    ...(enabled === undefined ? [] : [{ label: 'Schedule', value: enabled ? 'On' : 'Paused' }]),
    ...(scope === undefined ? [] : scopeLines(scope, accountName)),
    ...(thread === undefined ? [] : [{ label: 'Chat', value: thread === 'same' ? 'All runs in one chat' : 'A new chat for each run' }]),
    ...(prompt === undefined ? [] : [{ label: 'Text', value: prompt }]),
  ];
}

/** What a new routine is, with what the app sets for the fields that the call leaves out. */
export const newRoutineLines = (
  { name: _title, prompt, schedule, scope, thread, enabled }: Calls['create_routine'],
  accountName: (customerId: string) => string,
): ActionLine[] =>
  routineLines(
    {
      prompt,
      schedule: schedule ?? null,
      ...(scope ? { scope } : {}),
      ...(thread === 'same' ? { thread } : {}),
      ...(enabled === false ? { enabled } : {}),
    },
    accountName,
  );

/**
 * Each field that the call names, from what it is now (`saved`, null while that is not known) to what it becomes. `whole`: also all that
 * the routine does and the call leaves as it is.
 */
export function changedRoutineLines({
  call: { routineId: _id, ...named },
  saved,
  whole,
  accountName,
}: {
  call: Calls['edit_routine'];
  saved: Pick<ChatRoutine, 'name' | 'prompt' | 'scope' | 'schedule' | 'thread' | 'enabled'> | null;
  whole: boolean;
  accountName: (customerId: string) => string;
}): ActionLine[] {
  const work = saved as RoutineFields | null;
  const change: RoutineFields = whole && work ? { ...work, name: undefined, ...named } : named;
  const now = saved ? new Map(routineLines(saved as RoutineFields, accountName).map(({ label, value }) => [label, value])) : null;
  const lines = routineLines(change, accountName).map((line) => {
    const before = now?.get(line.label);
    return before === undefined || before === line.value ? line : { ...line, before };
  });
  // A new scope has three lines: those that stay as they are say nothing.
  const same = ({ label, before }: ActionLine) =>
    !whole && now !== null && before === undefined && ['Ad accounts', 'Campaigns', 'Dates'].includes(label);
  const told = lines.filter((line) => !same(line));
  return told.length > 0 ? told : lines;
}

/** The change in one line. `subject` is the name of the routine, alert or chat, when it is known. */
export function actionTitle(call: ActionCall, subject: string | null = null): string {
  const of = (words: string, alone: string) => (subject ? `${words}: ${subject}` : alone);
  switch (call.tool) {
    case 'create_routine':
      return `Create a routine: ${call.input.name}`;
    case 'edit_routine':
      return of('Change the routine', 'Change a routine');
    case 'delete_routine':
      return `Delete the routine: ${call.input.name}`;
    case 'delete_chat':
      return of('Delete the chat', 'Delete a chat');
    case 'launch_chat':
      return call.input.title ? `Start a chat: ${call.input.title}` : 'Start a chat';
    case 'delete_alert':
      return of('Clear the alert', 'Clear an alert');
    case 'edit_alert':
      if (call.input.action === 'clear') return of('Clear the alert', 'Clear an alert');
      if (call.input.action === 'restore') return of('Bring back the alert', 'Bring back an alert');
      if (call.input.action === 'review') return of('Review the alert again', 'Review an alert again');
      return call.input.feedback === 'agree'
        ? of('Agree with the alert', 'Agree with an alert')
        : of('Disagree with the alert', 'Disagree with an alert');
  }
}
