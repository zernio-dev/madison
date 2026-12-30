'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Repeat } from '@/components/ui/icons';
import { CalendarClock } from '@/components/ui/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import type { FilterOption } from '@/components/ui/filter-dropdown';
import { FormView } from '@/components/ui/form-view';
import type { FormViewField } from '@/components/ui/form-view-types';
import { DateTimePicker } from '@/components/ui/date-time-picker';
import { ROUTINE_ISSUES } from '@madison/core/madison/chat/routine-issues';
import { formatDateTime } from '@madison/core/madison/format';
import { NoModelGiven, useModelNeed } from '../model-provider/model-need';
import { useAccess } from '../access';
import { MADISON_QUERY_KEY } from '../paged-list';
import { useWatchedAccounts } from '../platform';
import { browserTimeZone, createFollowup, deleteRoutine, listFollowups, runRoutine, type FollowupDraft } from './chat-api';
import { saveOrExplain } from './routine-errors';
import { useOtherRuntime } from './RoutineDialog';
import { parseTime, promptField, scopeFields, scopeOf, scopeValues, timeField, type ScopeValues } from './RoutineFields';

const PICK = 'pick';
const DAY_MS = 24 * 60 * 60 * 1000;
const WHEN_OPTIONS: FilterOption[] = [
  { value: '1', label: 'Tomorrow' },
  { value: '3', label: 'In 3 days' },
  { value: '7', label: 'In a week' },
  { value: PICK, label: 'On a day I pick' },
];

interface FollowupForm extends ScopeValues {
  when: string;
  day: string;
  time: string;
  note: string;
}

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const localMinute = (date: Date) =>
  `${localDay(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** The instant of the time on the chosen local day in the browser's zone, which is where the follow-up is read from; null while no day or time is picked. */
function instantOf(values: FollowupForm): Date | null {
  const day = values.when === PICK ? values.day : localDay(new Date(Date.now() + Number(values.when) * DAY_MS));
  const time = parseTime(values.time);
  if (!time || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, time.hour, time.minute);
}

/**
 * A follow-up runs in its chat, on the chat's provider. When new chats run on another one, the dialog says so first and offers a new
 * chat: `onNewChat` closes the dialog and opens an empty one.
 */
function FollowupDialog({
  sessionId,
  onCreate,
  onClose,
  onNewChat,
}: {
  sessionId: string;
  onCreate: (draft: FollowupDraft) => Promise<unknown>;
  onClose: () => void;
  onNewChat: (() => void) | null;
}) {
  const watched = useWatchedAccounts();
  const otherRuntime = useOtherRuntime(sessionId);
  const timeZone = browserTimeZone();
  const fields: FormViewField<FollowupForm>[] = [
    { type: 'select', name: 'when', label: 'When', required: true, options: WHEN_OPTIONS },
    {
      type: 'custom',
      name: 'day',
      label: 'Day and time',
      required: true,
      help: `${timeZone} time`,
      hidden: (values) => values.when !== PICK,
      render: ({ values, setValue }) => (
        <DateTimePicker
          value={values.day ? `${values.day}T${values.time}` : ''}
          min={localMinute(new Date())}
          placeholder="Pick a day"
          className="w-full"
          onChange={(picked) => {
            setValue('day', picked.slice(0, 10));
            setValue('time', picked.slice(11, 16));
          }}
        />
      ),
    },
    timeField<FollowupForm>({ help: `${timeZone} time`, hidden: (values) => values.when === PICK }),
    promptField<FollowupForm, 'note'>({ name: 'note', label: 'What to check', placeholder: 'Did CPA recover after the bid change?' }),
    ...scopeFields<FollowupForm>({ timeZone, noneLabel: 'As the chat says' }),
  ];

  const save = (values: FollowupForm) => {
    const at = instantOf(values);
    const scope = scopeOf({ values, watched });
    const note = values.note.trim();
    return saveOrExplain({
      save: () => onCreate({ at: at?.toISOString() ?? '', ...(note ? { note } : {}), ...(scope ? { scope } : {}) }),
      values,
      gone: 'This chat was deleted.',
    });
  };

  return (
    <FormView<FollowupForm>
      as="sheet"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Follow up"
      intro={
        otherRuntime ? (
          <Callout
            tone="warning"
            actionBelow
            action={
              onNewChat ? (
                <Button type="button" variant="outline" size="sm" onClick={onNewChat}>
                  Start a new chat
                </Button>
              ) : null
            }
          >
            {otherRuntime}
          </Callout>
        ) : null
      }
      initialValues={{ when: '1', day: '', time: '09:00', note: '', ...scopeValues({ scope: null, watched }) }}
      fields={fields}
      validate={(values) => {
        const at = instantOf(values);
        if (at && at.getTime() <= Date.now())
          return values.when === PICK ? { day: ROUTINE_ISSUES.timeInPast } : { time: ROUTINE_ISSUES.timeInPast };
        return {};
      }}
      onSubmit={save}
      submitLabel="Add follow-up"
    />
  );
}

/**
 * Which routine opened the chat, the follow-ups still to run in it, and the form that adds one. The form stays out of the
 * composer that opens it: React bubbles its submit through the portal, which would send the composer's draft as well.
 */
export function ChatContextBar({
  sessionId,
  routineName,
  adding,
  onCloseAdding,
  onNewChat = null,
  onError,
}: {
  sessionId: string;
  routineName: string | null;
  adding: boolean;
  onCloseAdding: () => void;
  /** Opens an empty chat; the follow-up dialog offers it when this chat runs on another provider than new chats. */
  onNewChat?: (() => void) | null;
  onError: (error: Error) => void;
}) {
  const key = [...MADISON_QUERY_KEY, 'chat', 'followups', sessionId];
  const queryClient = useQueryClient();
  const followups = useQuery({
    queryKey: key,
    queryFn: () => listFollowups(sessionId),
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: false,
  });
  const { withModel } = useModelNeed();
  const { canChat } = useAccess();
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const cancel = useMutation({ mutationFn: deleteRoutine, onSettled: refresh, onError });
  const run = useMutation({
    mutationFn: (routineId: string) => withModel(() => runRoutine({ routineId })),
    onSettled: refresh,
    onError: (error: Error) => {
      if (!(error instanceof NoModelGiven)) onError(error);
    },
  });
  const items = followups.data?.items ?? [];
  const pending = items.filter(({ enabled }) => enabled);
  // Its time passed while no run could start. It never starts by itself later: a person says whether it still matters.
  const missed = items.filter(({ enabled }) => !enabled);
  return (
    <>
      {routineName || pending.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {routineName ? (
            <Badge variant="outline" className="gap-1">
              <Repeat className="size-3" aria-hidden />
              Run of {routineName}
            </Badge>
          ) : null}
          {pending.map((followup) => (
            <Badge
              key={followup.id}
              variant="outline"
              className="gap-1"
              onRemove={canChat ? () => cancel.mutate(followup.id) : undefined}
              removeLabel="Cancel follow-up"
            >
              <CalendarClock className="size-3" aria-hidden />
              Follow-up {followup.nextRunAt ? formatDateTime({ iso: followup.nextRunAt, timeZone: browserTimeZone() }) : ''}
            </Badge>
          ))}
        </div>
      ) : null}
      {missed.map(({ id, prompt, schedule }) => (
        <Callout
          key={id}
          tone="warning"
          title={`This did not run${schedule && 'at' in schedule ? ` on ${formatDateTime({ iso: schedule.at, timeZone: browserTimeZone() })}` : ''}`}
          action={
            canChat ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={run.isPending && run.variables === id}
                  onClick={() => run.mutate(id)}
                >
                  Run now
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => cancel.mutate(id)}>
                  Delete
                </Button>
              </>
            ) : null
          }
        >
          {prompt}
        </Callout>
      ))}
      {adding && canChat ? (
        <FollowupDialog
          sessionId={sessionId}
          onCreate={async (draft) => {
            await createFollowup({ sessionId, draft });
            await refresh();
          }}
          onClose={onCloseAdding}
          onNewChat={
            onNewChat
              ? () => {
                  onCloseAdding();
                  onNewChat();
                }
              : null
          }
        />
      ) : null}
    </>
  );
}
