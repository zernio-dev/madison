'use client';

import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { FormView } from '@/components/ui/form-view';
import type { FormViewField } from '@/components/ui/form-view-types';
import type { FilterOption } from '@/components/ui/filter-dropdown';
import { WarningMark } from '@/components/ui/marks';
import type { ChatRoutine } from '@madison/core/madison';
import { PROVIDER_LABELS } from '@madison/core/madison/providers/providers';
import { useWatchedAccounts, type WatchedAccount } from '../platform';
import { MADISON_QUERY_KEY } from '../paged-list';
import { browserTimeZone, readChatRuntimes, type ChatRuntimes, type RoutineDraft } from './chat-api';
import { saveOrExplain } from './routine-errors';
import {
  CADENCE_OPTIONS,
  daysField,
  nextRunCaption,
  promptField,
  scheduleOf,
  scheduleValues,
  scopeFields,
  scopeOf,
  scopeValues,
  timeField,
  type ScheduleValues,
  type ScopeValues,
} from './RoutineFields';
import { draftOf } from './use-routines';

interface RoutineForm extends ScopeValues, ScheduleValues {
  name: string;
  prompt: string;
  thread: RoutineDraft['thread'];
}

const THREAD_OPTIONS: FilterOption[] = [
  { value: 'new', label: 'A new chat each run' },
  { value: 'same', label: 'The same chat every run' },
];

function initialForm({ routine, watched }: { routine: ChatRoutine | null; watched: readonly WatchedAccount[] }): RoutineForm {
  const draft = routine ? draftOf(routine) : null;
  return {
    name: draft?.name ?? '',
    prompt: draft?.prompt ?? '',
    ...scopeValues({ scope: draft?.scope, watched }),
    ...scheduleValues({ schedule: draft?.schedule ?? null, enabled: draft?.enabled ?? true }),
    thread: draft?.thread ?? 'new',
  };
}

/**
 * The line when the routine's chat runs on another provider than new chats: a run in that chat keeps the chat's provider. Null when
 * they are the same, or when the agent service does not say one of them.
 */
export function runtimeLine(runtimes: ChatRuntimes | undefined): string | null {
  if (!runtimes?.runtime || !runtimes.newChats || runtimes.runtime === runtimes.newChats) return null;
  return `This chat runs on ${PROVIDER_LABELS[runtimes.runtime]}. New chats run on ${PROVIDER_LABELS[runtimes.newChats]}.`;
}

const isFixedRange = (values: RoutineForm) => values.every !== 'off' && values.dates !== null && 'from' in values.dates;

/** `runtimeLine` for the chat `sessionId`, read fresh each time a dialog opens; null with no chat, while it loads, or when the read fails. */
export function useOtherRuntime(sessionId: string | null): string | null {
  const runtimes = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'chat', 'runtime', sessionId],
    queryFn: () => readChatRuntimes(sessionId ?? ''),
    enabled: sessionId !== null,
    staleTime: 0,
    retry: false,
  });
  return runtimeLine(runtimes.data);
}

/** `routine` null opens the form empty for a new routine. It closes only once `onSave` resolves. */
export function RoutineDialog({
  routine,
  onSave,
  onClose,
}: {
  routine: ChatRoutine | null;
  onSave: (draft: RoutineDraft) => Promise<unknown>;
  onClose: () => void;
}) {
  const watched = useWatchedAccounts();
  const timeZone = routine?.schedule?.timeZone ?? browserTimeZone();
  const threadSessionId = routine?.threadSessionId ?? null;
  const otherRuntime = useOtherRuntime(threadSessionId);
  const off = (values: RoutineForm) => values.every === 'off';

  const fields: FormViewField<RoutineForm>[] = [
    { type: 'text', name: 'name', label: 'Name', required: true, maxLength: 80, autoFocus: true, placeholder: 'Weekly CPA report' },
    promptField<RoutineForm, 'prompt'>({ name: 'prompt', label: 'Prompt', required: true, rows: 6, placeholder: 'What Madison should do' }),
    ...scopeFields<RoutineForm>({
      timeZone,
      noneLabel: 'As the prompt says',
      datesHelp: (values) =>
        isFixedRange(values) ? (
          <span className="text-foreground">
            <WarningMark />A fixed range covers the same days on every scheduled run.
          </span>
        ) : null,
    }),
    { type: 'select', name: 'every', label: 'Repeat', required: true, group: 'Schedule', options: CADENCE_OPTIONS },
    daysField<RoutineForm>(),
    timeField<RoutineForm>({ hidden: off, help: (values) => nextRunCaption({ values, timeZone }) }),
    {
      type: 'switch',
      name: 'enabled',
      label: 'Run on this schedule',
      hidden: off,
      help: 'Nobody watches a scheduled run. To keep what it learned, open its chat.',
    },
    {
      type: 'select',
      name: 'thread',
      label: 'Runs go to',
      required: true,
      options: THREAD_OPTIONS,
      help: (values, setValue) =>
        values.thread === 'same' && threadSessionId ? (
          <span className="flex flex-col items-start gap-1">
            {otherRuntime ? (
              <>
                <span className="text-foreground">
                  <WarningMark />
                  {otherRuntime}
                </span>
                <Button type="button" variant="outline" size="sm" onClick={() => setValue('thread', 'new')}>
                  A new chat each run
                </Button>
              </>
            ) : null}
            <Button asChild variant="link" size="inline" className="type-caption">
              <a href={`/chat?conversation=${threadSessionId}`}>Open the current chat</a>
            </Button>
          </span>
        ) : null,
    },
  ];

  const save = (values: RoutineForm) => {
    const draft: RoutineDraft = {
      name: values.name.trim(),
      prompt: values.prompt.trim(),
      scope: scopeOf({ values, watched }),
      schedule: scheduleOf({ values, timeZone }),
      thread: values.thread,
      enabled: values.enabled,
    };
    return saveOrExplain({
      save: () => onSave(draft),
      values,
      gone: 'This routine was deleted. Restore it from Deleted routines, then edit it.',
    });
  };

  return (
    <FormView<RoutineForm>
      as="sheet"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={routine ? 'Edit routine' : 'New routine'}
      initialValues={initialForm({ routine, watched })}
      fields={fields}
      onSubmit={save}
      submitDisabledReason={(values) => (!values.name.trim() || !values.prompt.trim() ? 'Add a name and a prompt first.' : null)}
    />
  );
}
