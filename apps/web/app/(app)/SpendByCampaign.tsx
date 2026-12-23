'use client';

import { formatMoney, formatNumber } from '@madison/core/madison/format';
import { Skeleton } from '@/components/ui/skeleton';
import { useReportCampaigns } from './use-report-campaigns';

/** The biggest campaigns get a bar; the table of the report has them all. */
const SHOWN = 4;

/** Where the money of a report went: one bar per campaign, with what it bought. Nothing when there is only one, or none. */
export function SpendByCampaign({ reportId, currency }: { reportId: string; currency: string }) {
  const { data, isPending } = useReportCampaigns(reportId);
  if (isPending) return <Skeleton className="h-28 w-full" />;
  const rows = (data?.rows ?? []).filter(({ spend }) => spend > 0).toSorted((a, b) => b.spend - a.spend);
  if (rows.length < 2) return null;
  const money = (value: number) => formatMoney({ value, currency });
  return (
    <section aria-label="Spend by campaign" className="space-y-3">
      <p className="text-sm text-muted-foreground">Spend by campaign</p>
      <ul className="space-y-3">
        {rows.slice(0, SHOWN).map((row) => (
          <li key={row.campaignId} className="space-y-1.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-foreground">{row.campaignName ?? `Campaign ${row.campaignId}`}</span>
              <span className="shrink-0 font-medium tabular-nums text-foreground">{money(row.spend)}</span>
            </div>
            <div className="h-2 bg-muted" aria-hidden>
              <div className="h-full bg-foreground" style={{ width: `${(row.spend / rows[0].spend) * 100}%` }} />
            </div>
            <p className="text-xs tabular-nums text-muted-foreground">
              {formatNumber(row.conversions)} conversions{row.cpa === null ? '' : ` at ${money(row.cpa)}`}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
