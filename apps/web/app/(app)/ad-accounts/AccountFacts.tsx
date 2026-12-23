import type { AccountDetails } from '@madison/core/madison/setup/account-details-contract';
import { formatAmount, formatDateTime } from '@madison/core/madison/format';
import { shiftDate } from '@madison/core/madison/schedule';

import { Skeleton } from '@/components/ui/skeleton';

import { browserTimeZone } from '../chat/chat-api';
import { dayRange } from '../ReportCard';

/** The figures end yesterday, and a daily check of today can still be on its way. */
const FRESH_DAYS = 2;

/** "Spend, last 7 days"; the days themselves when the figures are older, so that the label is never wrong. */
function spendLabel({ from, to }: { from: string; to: string }, timeZone: string, now = new Date()): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  return to >= shiftDate(today, -FRESH_DAYS) ? 'Spend, last 7 days' : `Spend, ${dayRange(from, to)}`;
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground tabular-nums [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * What Madison knows of an ad account that it works on, under its row. `details` is undefined while it is read. `paused`: its login or its
 * key does not reach it now, so Madison cannot watch it.
 */
export function AccountFacts({ details, paused }: { details: AccountDetails | undefined; paused: boolean }) {
  if (!details) return <Skeleton className="h-10 w-full" aria-label="Loading the details" />;
  const { monitored, currency, timeZone, lastCheckAt, spend } = details;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-1 @lg:grid-cols-3 @3xl:grid-cols-5">
      <Fact label="Monitored">{!monitored ? 'No' : paused ? 'Paused' : 'Yes'}</Fact>
      <Fact label="Currency">{currency}</Fact>
      <Fact label="Time zone">{timeZone}</Fact>
      <Fact label="Last check">{lastCheckAt ? formatDateTime({ iso: lastCheckAt, timeZone: browserTimeZone() }) : 'None yet'}</Fact>
      {spend ? <Fact label={spendLabel(spend, timeZone)}>{formatAmount({ value: spend.amount, currency })}</Fact> : null}
    </dl>
  );
}
