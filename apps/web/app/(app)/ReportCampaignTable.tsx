'use client';

import { Dropdown } from './Dropdown';
import type { ReportCampaignRow, ReportItem } from '@madison/core/madison';
import { formatDay, formatMoney, formatNumber } from '@madison/core/madison/format';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { Megaphone } from '@/components/ui/icons';
import { Tag } from './tone';
import { ErrorBanner } from './paged-list';
import { useReportCampaigns } from './use-report-campaigns';

type Writeup = NonNullable<ReportItem['writeup']>;

interface CampaignProps {
  reportId: string;
  currency: string;
  writeup: Writeup | null;
}

function MadisonSays({ campaignId, writeup }: { campaignId: string; writeup: Writeup }) {
  const watch = writeup.watchlist.find((entry) => entry.campaignId === campaignId);
  const read = writeup.campaigns.find((entry) => entry.campaignId === campaignId)?.read;
  return (
    <>
      {watch ? <Tag tone={watch.level === 'act' ? 'warning' : 'neutral'}>{watch.level === 'act' ? 'Act' : 'Watch'}</Tag> : null}
      {read ? <span className="block text-sm text-muted-foreground">{read}</span> : null}
    </>
  );
}

/** The same figures as the Monitoring row, for every platform: no prediction, no return and no figure that only one platform has. */
function campaignColumns({ currency, writeup }: Omit<CampaignProps, 'reportId'>): DataTableColumn<ReportCampaignRow>[] {
  const money = (value: number) => formatMoney({ value, currency });
  const orNothing = (value: number | null) => (value === null ? '' : money(value));
  const number = (column: {
    id: string;
    header: string;
    title?: string;
    cell: DataTableColumn<ReportCampaignRow>['cell'];
  }): DataTableColumn<ReportCampaignRow> => ({
    id: column.id,
    header: column.title ? <span title={column.title}>{column.header}</span> : column.header,
    align: 'right',
    className: 'tabular-nums',
    cell: column.cell,
  });
  const columns: DataTableColumn<ReportCampaignRow>[] = [
    {
      id: 'campaign',
      header: 'Campaign',
      className: 'min-w-28 font-medium',
      cell: (row) => row.campaignName ?? `Campaign ${row.campaignId}`,
    },
    number({ id: 'spend', header: 'Spend', cell: (row) => money(row.spend) }),
    number({ id: 'clicks', header: 'Clicks', cell: (row) => formatNumber(row.clicks) }),
    number({ id: 'cpc', header: 'CPC', title: 'Cost per click', cell: (row) => orNothing(row.cpc) }),
    number({ id: 'conversions', header: 'Conversions', cell: (row) => formatNumber(row.conversions) }),
    number({ id: 'cpa', header: 'CPA', title: 'Cost per conversion', cell: (row) => orNothing(row.cpa) }),
  ];
  if (!writeup) return columns;
  return [
    ...columns,
    {
      id: 'madison',
      header: 'Madison says',
      className: 'min-w-40',
      cell: (row) => <MadisonSays campaignId={row.campaignId} writeup={writeup} />,
    },
  ];
}

const SKELETON_ROWS = 3;

/** The table's own shape, so opening the dropdown does not jump when the numbers arrive. */
function CampaignTableSkeleton() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading campaigns">
      <Skeleton className="h-8 w-full rounded-sm" />
      {Array.from({ length: SKELETON_ROWS }, (_, row) => (
        <div key={row} className="flex items-center gap-4 px-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="ml-auto h-4 w-14" />
          <Skeleton className="h-4 w-10" />
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-4 w-12" />
        </div>
      ))}
    </div>
  );
}

function CampaignTable({ reportId, currency, writeup }: CampaignProps) {
  const campaigns = useReportCampaigns(reportId);
  if (campaigns.error) return <ErrorBanner message={campaigns.error.message} />;
  if (!campaigns.data) return <CampaignTableSkeleton />;
  const { date, rows } = campaigns.data;
  if (rows.length === 0)
    return <p className="text-sm text-muted-foreground">No campaign scorecards for {date ? formatDay(date) : 'this report'}.</p>;
  return (
    <DataTable
      className="[&_td]:px-2.5 [&_th]:px-2.5 [&_th]:whitespace-nowrap"
      columns={campaignColumns({ currency, writeup })}
      rows={rows}
      rowKey={(row) => row.campaignId}
      empty={{ icon: Megaphone, title: 'No campaign scorecards.' }}
    />
  );
}

/** Every campaign's metrics as of the report's run, read when opened. */
export function CampaignMetrics(props: CampaignProps) {
  return (
    <Dropdown icon={Megaphone} title="Campaigns">
      <CampaignTable {...props} />
    </Dropdown>
  );
}
