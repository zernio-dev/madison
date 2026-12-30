'use client';

import { useAccess } from './access';
import { useMutation } from '@tanstack/react-query';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { useState, type ReactNode } from 'react';
import { ChevronRight, Download, History, MessageSquareText } from '@/components/ui/icons';
import type { ChangedField, ChangeItem, ChangesPage } from '@madison/core/madison';
import { sentenceEnum } from '@madison/core/madison/format';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterToggle } from '@/components/ui/filter-panel';
import { toast } from '@/components/ui/sonner';
import { downloadFile } from '@/libs/download';
import { changeAsk, useAskMadison } from './ask-madison';
import { FilterButton, FilterField } from './filters';
import { LIST_TABLE } from './list-table';
import { ALL, EmptyState, filterParams, ListPager, type ListFilters, type Pager } from './paged-list';
import { PlatformBadge, usePlatform } from './platform';
import { Tag } from './tone';
import { useMoment } from './use-moment';

export const NO_CHANGE_FILTERS = { actor: ALL, origin: ALL, resourceType: ALL, operation: ALL, client: ALL, movesSpend: ALL };
export type ChangeNarrowing = typeof NO_CHANGE_FILTERS;

const OPERATION_OPTIONS = [
  { value: ALL, label: 'Any action' },
  { value: 'CREATE', label: 'Created' },
  { value: 'UPDATE', label: 'Changed' },
  { value: 'REMOVE', label: 'Removed' },
];
const ORIGIN_OPTIONS = [
  { value: ALL, label: 'Made by anyone' },
  { value: 'staff', label: 'Made by staff' },
  { value: 'platform', label: 'Made by the platform' },
  { value: 'automation', label: 'Automation and tests' },
];
const CLIENT_LABELS: Record<string, string> = {
  GOOGLE_ADS_API: 'Google Ads API',
  GOOGLE_ADS_WEB_CLIENT: 'Google Ads website',
  GOOGLE_ADS_EDITOR: 'Google Ads Editor',
  GOOGLE_ADS_MOBILE_APP: 'Google Ads app',
  GOOGLE_ADS_RECOMMENDATIONS: 'Google auto-applied recommendation',
  GOOGLE_ADS_AUTOMATED_RULE: 'Google automated rule',
  GOOGLE_ADS_SCRIPTS: 'Google Ads script',
  INTERNAL_TOOL: 'Google internal tool',
  CHANGE_HISTORY_REPORT: 'Imported from a Google Ads export',
  'Power Editor': 'Meta Ads Manager',
  'Social Media Connector': 'Zernio',
};

/** A value picked under other dates stays in its menu, so the trigger never shows a blank. */
function menu({ all, values, picked, label }: { all: string; values: string[]; picked: string; label: (value: string) => string }) {
  const listed = picked === ALL || values.includes(picked) ? values : [picked, ...values];
  return [{ value: ALL, label: all }, ...listed.map((value) => ({ value, label: label(value) }))];
}

const DETAIL_FIELDS: Array<keyof ChangeNarrowing> = ['origin', 'movesSpend', 'actor', 'resourceType', 'operation', 'client'];
/** The dates and one "Filters" button that counts what is set; the download is on the other side. */
export function ChangeFilters({
  days,
  scope,
  scopeSet = 0,
  value,
  options,
  filters,
  onChange,
  onReset,
}: {
  days?: ReactNode;
  /** The campaign and ad group fields, and how many of them are set. */
  scope?: ReactNode;
  scopeSet?: number;
  value: ChangeNarrowing;
  options: ChangesPage['options'] | undefined;
  /** Everything the list is filtered by, dates included: the download holds the same changes, every page of them. */
  filters: ListFilters;
  onChange: (value: ChangeNarrowing) => void;
  onReset: () => void;
}) {
  const platform = usePlatform();
  const timeZone = useViewerTimeZone();
  const file = useMutation({
    mutationFn: () => downloadFile(`/api/changes/export?${filterParams({ ...filters, platform, timeZone })}`, 'madison-changes.csv'),
    // It can say what to choose for a file that can be made.
    onError: (error: Error) => toast.error(error.message, { duration: 10_000 }),
  });
  const pick = (field: keyof ChangeNarrowing) => (picked: string) => onChange({ ...value, [field]: picked });
  const detailsSet = DETAIL_FIELDS.filter((field) => value[field] !== ALL).length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter changes">
        {days}
        <FilterButton count={detailsSet + scopeSet} onReset={onReset}>
          {scope}
          <FilterField label="Made by" value={value.origin} options={ORIGIN_OPTIONS} onChange={pick('origin')} />
          <FilterField
            label="Changed by"
            value={value.actor}
            options={menu({ all: 'Anyone', values: options?.actors ?? [], picked: value.actor, label: (person) => person })}
            searchPlaceholder="Find a person..."
            onChange={pick('actor')}
          />
          <FilterField
            label="What changed"
            value={value.resourceType}
            options={menu({ all: 'Anything', values: options?.resourceTypes ?? [], picked: value.resourceType, label: sentenceEnum })}
            onChange={pick('resourceType')}
          />
          <FilterField label="Action" value={value.operation} options={OPERATION_OPTIONS} onChange={pick('operation')} />
          <FilterField
            label="Made in"
            value={value.client}
            options={menu({
              all: 'Anywhere',
              values: options?.clients ?? [],
              picked: value.client,
              label: (client) => CLIENT_LABELS[client] ?? sentenceEnum(client),
            })}
            onChange={pick('client')}
          />
          <FilterToggle
            label="Budget or bidding only"
            checked={value.movesSpend !== ALL}
            onCheckedChange={(only) => pick('movesSpend')(only ? 'true' : ALL)}
          />
        </FilterButton>
      </div>
      <Button type="button" variant="outline" size="sm" loading={file.isPending} onClick={() => file.mutate()}>
        {file.isPending ? null : <Download className="h-3.5 w-3.5" />}
        Download CSV
      </Button>
    </>
  );
}

function FieldDiff({ fields }: { fields: ChangedField[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[14rem_minmax(0,1fr)]">
      {fields.map((field, index) => (
        <div key={index} className="contents">
          <dt className="text-muted-foreground">{field.label}</dt>
          <dd className="min-w-0 break-words font-mono">
            {field.from !== null ? <del className="text-danger">{field.from}</del> : null}
            {field.from !== null && field.to !== null ? <span className="text-muted-foreground"> → </span> : null}
            {field.to !== null ? <ins className="text-success no-underline">{field.to}</ins> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const hasDetails = (change: ChangeItem) => change.fields.length > 0 || change.notes.length > 0;

function ChangeDetails({ change }: { change: ChangeItem }) {
  return (
    <div className="space-y-4 whitespace-normal bg-muted/40 px-4 py-3 text-sm sm:ml-56">
      {change.fields.length > 0 ? <FieldDiff fields={change.fields} /> : null}
      {change.notes.length > 0 ? (
        <pre className="whitespace-pre-wrap break-words font-mono text-foreground">{change.notes.join('\n')}</pre>
      ) : null}
    </div>
  );
}

function changeColumns({
  opened,
  onToggle,
  onAsk,
  moment,
}: {
  opened: string | null;
  onToggle: (change: ChangeItem) => void;
  /** Null for a person who only views. */
  onAsk: ((change: ChangeItem) => void) | null;
  moment: ReturnType<typeof useMoment>;
}): DataTableColumn<ChangeItem>[] {
  return [
    {
      id: 'when',
      header: 'When',
      hideBelow: 'sm',
      headerClassName: 'w-60',
      className: 'tabular-nums text-muted-foreground',
      cell: (change) => <time dateTime={change.at}>{moment(change.at, change.platform, { withYear: true })}</time>,
    },
    {
      id: 'change',
      header: 'Change',
      className: 'look-v2:max-sm:whitespace-normal',
      cell: (change) => (
        <span className="flex min-w-0 items-center gap-3">
          <PlatformBadge platform={change.platform} always={change.origin === 'platform'} />
          <span className="min-w-0 sm:truncate" title={change.text}>
            {change.text}
          </span>
        </span>
      ),
    },
    {
      id: 'where',
      header: 'Where',
      hideBelow: 'lg',
      headerClassName: 'w-52',
      className: 'text-muted-foreground',
      cell: (change) => {
        const where = [change.campaign, change.adGroup].filter((name) => name !== null).join(' · ');
        return where ? <span title={where}>{where}</span> : null;
      },
    },
    {
      id: 'affects',
      header: 'Affects',
      hideBelow: 'lg',
      headerClassName: 'w-36',
      cell: (change) => (change.movesSpend ? <Tag tone="neutral">Budget or bidding</Tag> : null),
    },
    {
      id: 'actions',
      header: '',
      interactive: true,
      className: 'w-28',
      cell: (change) => (
        <span className="flex items-center justify-end gap-1">
          {onAsk ? (
            <Button variant="ghost" size="icon-xs" aria-label={`Ask Madison about ${change.text}`} onClick={() => onAsk(change)}>
              <MessageSquareText aria-hidden />
            </Button>
          ) : null}
          {hasDetails(change) ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Show what changed: ${change.text}`}
              aria-expanded={opened === change.id}
              onClick={() => onToggle(change)}
            >
              <ChevronRight className={`transition-transform ${opened === change.id ? 'rotate-90' : ''}`} aria-hidden />
            </Button>
          ) : (
            <span className="size-7" aria-hidden />
          )}
        </span>
      ),
    },
  ];
}

/** What changed in the ad account, one line each; a click opens the old and new values. */
export function ChangesList({ changes, pager, filtered }: { changes: ChangesPage; pager: Pager; filtered: boolean }) {
  const askMadison = useAskMadison();
  const { canChat } = useAccess();
  const moment = useMoment();
  const [opened, setOpened] = useState<string | null>(null);
  if (changes.items.length === 0) {
    return <EmptyState>{filtered ? 'No account change matches these filters.' : 'Nobody has changed the ad account yet.'}</EmptyState>;
  }
  const toggle = (change: ChangeItem) => setOpened((before) => (before === change.id ? null : change.id));
  return (
    <div>
      <DataTable
        columns={changeColumns({ opened, onToggle: toggle, onAsk: canChat ? (change) => askMadison(changeAsk(change)) : null, moment })}
        rows={changes.items}
        rowKey={(change) => change.id}
        onRowClick={toggle}
        rowOpens={hasDetails}
        expandedRow={(change) => (opened === change.id ? <ChangeDetails change={change} /> : null)}
        fitsPhone
        empty={{ icon: History, title: 'No change yet.' }}
        className={LIST_TABLE}
      />
      <ListPager pager={pager} total={changes.total} />
    </div>
  );
}
