import type { FormViewErrors } from '@/components/ui/form-view-types';
import { ROUTINE_ISSUES } from '@madison/core/madison/chat/routine-issues';
import { NoAnswerError } from '@/libs/timed-fetch';
import { NoModelGiven } from '../model-provider/model-need';
import { ChatApiError } from './chat-api';

/** The fields of the routine, follow-up and run dialogs a refusal can point at. */
type RoutineField = 'name' | 'prompt' | 'note' | 'when' | 'platform' | 'campaigns' | 'dates' | 'every' | 'weekdays' | 'time';

const KNOWN_ISSUES = new Set<string>(Object.values(ROUTINE_ISSUES));

const FIELD_OF_PARAM: Array<[RegExp, RoutineField]> = [
  [/^name\b/, 'name'],
  [/^prompt\b/, 'prompt'],
  [/^note\b/, 'note'],
  [/^at\b/, 'when'],
  [/^(scope\.)?accounts\b/, 'platform'],
  [/^(scope\.)?campaigns\b/, 'campaigns'],
  [/^(scope\.)?dates\b/, 'dates'],
  [/^schedule\.weekdays?\b/, 'weekdays'],
  [/^schedule\.(hour|minute)\b/, 'time'],
  [/^schedule\b/, 'every'],
];

/** Said when the server's own words are a validator's default, which reads like code. */
const FIELD_FALLBACK: Record<RoutineField, string> = {
  name: 'Use a name of up to 80 characters.',
  prompt: 'The prompt is too long for Madison.',
  note: 'The note is too long for Madison.',
  when: ROUTINE_ISSUES.timeInPast,
  platform: ROUTINE_ISSUES.unknownAccount,
  campaigns: ROUTINE_ISSUES.campaignOutsideAccounts,
  dates: 'Pick a range that has already started.',
  every: 'Pick how often the routine runs.',
  weekdays: 'Pick at least one day.',
  time: 'Pick a time.',
};

const NOT_THE_FIELDS = new Set([401, 403, 409, 429]);

const UNREACHABLE = "Madison couldn't be reached. Try again.";

type RoutineIssue = { field: RoutineField; message: string } | { field: null; message: string };

/** Turns a failed save into a plain sentence, next to the field it is about when the server named one. `gone` is said when the thing saved to no longer exists. */
function routineIssue({ error, gone }: { error: unknown; gone: string }): RoutineIssue {
  // It can still be done: a second press could make a second one. A 504 of the server says so in its own words.
  if (error instanceof NoAnswerError) return { field: null, message: error.message };
  if (!(error instanceof ChatApiError)) return { field: null, message: UNREACHABLE };
  // The server's own words, with the error id when it has one.
  if (error.status >= 500) return { field: null, message: error.message };
  if (error.status === 404) return { field: null, message: gone };
  const field = error.param ? FIELD_OF_PARAM.find(([pattern]) => pattern.test(error.param ?? ''))?.[1] : undefined;
  const known = KNOWN_ISSUES.has(error.message) ? error.message : null;
  if (field) return { field, message: known ?? FIELD_FALLBACK[field] };
  // Not about what the person typed: the login, the workspace, the set-up, a limit.
  if (NOT_THE_FIELDS.has(error.status)) return { field: null, message: error.message };
  return { field: null, message: known ?? "Madison couldn't save this. Check the fields and try again." };
}

/** Runs a dialog's save and turns a refusal into what FormView shows: an error under the field at fault, or a sentence above the buttons. */
export async function saveOrExplain<V extends object>({
  save,
  values,
  gone,
}: {
  save: () => Promise<unknown>;
  values: V;
  gone: string;
}): Promise<{ fieldErrors: FormViewErrors<V> } | undefined> {
  try {
    await save();
    return undefined;
  } catch (error) {
    // The person closed the panel of the model: the form stays as it is, and nothing went wrong.
    if (error instanceof NoModelGiven) return { fieldErrors: {} };
    const issue = routineIssue({ error, gone });
    if (issue.field && issue.field in values) return { fieldErrors: { [issue.field]: issue.message } as FormViewErrors<V> };
    throw new Error(issue.message);
  }
}
