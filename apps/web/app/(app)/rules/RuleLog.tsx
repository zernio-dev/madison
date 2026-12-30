'use client';

import { AskForAccess } from '../access';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { History } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { StatusPill } from '@/components/ui/status-pill';
import { withUnseenShown } from '@/libs/unseen-signs';
import { formatDateTime } from '@madison/core/madison/format';
import type { RuleLogEntry } from '@madison/core/madison/user-rules/contract';
import { browserTimeZone } from '../chat/chat-api';
import { sameProblem } from '@/components/ui/wait-status';
import { ErrorMark } from '@/components/ui/marks';
import { ErrorBanner, MADISON_QUERY_KEY, POLLING } from '../paged-list';
import { RuleName } from './RuleName';
import type { Tone } from '../tone';
import { listChanges, undoChange } from './rules-api';
import { changeText, reasonLabel, undoText } from './rule-words';

export const LOG_KEY = [...MADISON_QUERY_KEY, 'rule-log'];

const RESULTS: Record<string, { label: string; tone: Tone }> = {
  applied: { label: 'Changed', tone: 'success' },
  skipped: { label: 'Left out', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
};
/** Zernio writes a change that waits for a person as one it left out. */
const resultOf = ({ status, reason }: RuleLogEntry) =>
  reason === 'awaiting_approval'
    ? { label: 'Waiting', tone: 'warning' as const }
    : (RESULTS[status] ?? { label: reasonLabel(status), tone: 'warning' as const });

/** What rules changed, tried or left out, with the old and the new value. An undo is a click, and then a line of its own here. */
export function RuleLog({
  refresh,
  canUndo,
  shownError,
}: {
  refresh: () => Promise<unknown>;
  /** Whether this person may approve ad changes: an undo changes the live ad. */
  canUndo: boolean;
  /** An error that the page already shows. */
  shownError?: string;
}) {
  const log = useInfiniteQuery({
    queryKey: LOG_KEY,
    queryFn: ({ pageParam }) => listChanges(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    ...POLLING,
  });
  const [undoing, setUndoing] = useState<RuleLogEntry | null>(null);
  const undo = useMutation({
    mutationFn: undoChange,
    onSuccess: ({ status, reason }) => {
      setUndoing(null);
      if (status === 'applied') toast.success('Change undone');
      else if (status === 'skipped') toast.error(`Nothing was undone${reason ? `: ${reasonLabel(reason)}` : ''}`, { duration: 6000 });
      else toast.error('The ad platform gave no clear answer. Look there before you try again.', { duration: 8000 });
    },
    onSettled: () => {
      void refresh();
    },
  });
  const columns: DataTableColumn<RuleLogEntry>[] = [
    {
      id: 'change',
      header: 'Change',
      cell: (entry) => (
        <div className="min-w-0 space-y-0.5">
          <RuleName name={entry.name} platform={entry.platform} />
          <span className="block whitespace-normal pl-7 text-xs text-muted-foreground">
            {withUnseenShown(`${changeText(entry)}. Rule: ${entry.ruleName}`)}
          </span>
        </div>
      ),
    },
    {
      id: 'result',
      header: 'Result',
      headerClassName: 'w-44',
      cell: (entry) => {
        const { label, tone } = resultOf(entry);
        const { reason } = entry;
        return (
          <>
            <StatusPill size="sm" label={label} variant={tone} />
            {reason ? <span className="block whitespace-normal text-xs text-muted-foreground">{reasonLabel(reason)}</span> : null}
          </>
        );
      },
    },
    {
      id: 'checked',
      header: 'Time',
      hideBelow: 'md',
      className: 'whitespace-nowrap tabular-nums',
      headerClassName: 'w-40',
      cell: ({ createdAt }) => formatDateTime({ iso: createdAt, timeZone: browserTimeZone() }),
    },
    {
      id: 'undo',
      header: 'Undo',
      interactive: true,
      headerClassName: 'w-24',
      cell: (entry) =>
        entry.canUndo && canUndo ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Undo the change of ${withUnseenShown(entry.name)}`}
            onClick={() => {
              undo.reset();
              setUndoing(entry);
            }}
          >
            Undo
          </Button>
        ) : null,
    },
  ];
  return (
    <section aria-label="Changes made by rules" className="space-y-2">
      {log.error && !sameProblem(log.error.message, shownError) ? <ErrorBanner message={log.error.message} /> : null}
      {log.error && !log.data ? null : (
        <DataTable
          columns={columns}
          rows={log.data?.pages.flatMap(({ items }) => items) ?? []}
          rowKey={({ id }) => id}
          loading={log.isPending}
          empty={{
            icon: History,
            title: log.hasNextPage ? 'No change on your ad accounts in the newest part of the log.' : 'No rule has changed an ad yet.',
          }}
          className="rounded-lg"
        />
      )}
      {canUndo ? null : <AskForAccess to="let you undo a change" />}
      {log.hasNextPage ? (
        <Button size="sm" variant="outline" loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
          Show older changes
        </Button>
      ) : null}
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => {
          if (!open && !undo.isPending) setUndoing(null);
        }}
        destructive={false}
        title="Undo this change?"
        confirmLabel="Undo it"
        loading={undo.isPending}
        onConfirm={() => {
          if (undoing) undo.mutate(undoing);
        }}
        description={
          <>
            {undoing
              ? `This changes your live ads now. ${withUnseenShown(undoText(undoing))} Zernio refuses it when someone changed it since.`
              : null}
            {undo.error ? (
              <span role="alert" className="mt-2 block text-foreground">
                <ErrorMark />
                {undo.error.message}
              </span>
            ) : null}
          </>
        }
      />
    </section>
  );
}
