'use client';

import type { EventType, HistoryItem, HistoryPage, HistoryTone } from '@madison/core/madison';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { History } from '@/components/ui/icons';
import { FilterField, SeverityFilter } from './filters';
import { LIST_TABLE } from './list-table';
import { ALL, EmptyState, ListPager, type Pager } from './paged-list';
import { Tag, type Tone } from './tone';
import { useMoment } from './use-moment';

const TYPE_LABELS: Record<Exclude<EventType, 'change'>, string> = {
  opened: 'New problems',
  escalated: 'Got worse',
  resolved: 'Back to normal',
  acked: 'Cleared',
  snoozed: 'Snoozed',
  unsnoozed: 'Snooze ended',
  'run-failed': 'Failed checks',
};
const TYPE_OPTIONS = [{ value: ALL, label: 'All activity' }, ...Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }))];

const EVENT_TONE: Record<HistoryTone, Tone> = { critical: 'danger', warn: 'warning', info: 'info', good: 'neutral', muted: 'neutral' };

export function HistoryFilters({
  severity,
  type,
  onSeverity,
  onType,
}: {
  severity: string;
  type: string;
  onSeverity: (severity: string) => void;
  onType: (type: string) => void;
}) {
  return (
    <>
      <SeverityFilter value={severity} onChange={onSeverity} />
      <FilterField label="Type" value={type} options={TYPE_OPTIONS} onChange={onType} />
    </>
  );
}

function historyColumns(moment: ReturnType<typeof useMoment>): DataTableColumn<HistoryItem>[] {
  return [
    {
      id: 'when',
      header: 'When',
      hideBelow: 'sm',
      headerClassName: 'w-44',
      className: 'tabular-nums text-muted-foreground',
      cell: (item) => <time dateTime={item.at}>{moment(item.at)}</time>,
    },
    { id: 'event', header: 'Event', headerClassName: 'w-36', cell: (item) => <Tag tone={EVENT_TONE[item.tone]}>{item.label}</Tag> },
    {
      id: 'what',
      header: 'What happened',
      className: 'look-v2:max-sm:whitespace-normal',
      cell: (item) => (
        <span title={[item.text, item.detail].filter(Boolean).join('. ')}>
          {item.text}
          {item.detail ? <span className="text-muted-foreground"> · {item.detail}</span> : null}
        </span>
      ),
    },
  ];
}

export function HistoryList({ history, pager, filtered }: { history: HistoryPage; pager: Pager; filtered: boolean }) {
  const moment = useMoment();
  if (history.items.length === 0) {
    return <EmptyState>{filtered ? 'Nothing in the history matches these filters.' : 'Nothing has happened yet.'}</EmptyState>;
  }
  return (
    <div>
      <DataTable
        columns={historyColumns(moment)}
        rows={history.items}
        rowKey={(item) => item.id}
        fitsPhone
        empty={{ icon: History, title: 'Nothing has happened yet.' }}
        className={LIST_TABLE}
      />
      <ListPager pager={pager} total={history.total} />
    </div>
  );
}
