'use client';

import { useAccess } from './access';
import { useState } from 'react';
import type { FeedItem, Problem } from '@madison/core/madison';
import { CheckCircle2, MessageSquareText, X } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Count } from '@/components/ui/count';
import { Pagination } from '@/components/ui/pagination';
import { Skeleton } from '@/components/ui/skeleton';
import { feedItemAsk, problemAsk, useAskMadison } from './ask-madison';
import { age, type FocusRow } from './focus-rows';
import { PlatformLogo } from './platform';
import type { Severity } from './severities';
import { SEVERITY_TAG } from './severity-tag';
import { Tag } from './tone';
import type { Empty } from './unwatched';
import { useMoment } from './use-moment';
import { Widget } from './Widget';

/** As many as stand beside the ring; the rest are on the next pages, so what is under the card never moves. */
const PER_PAGE = 4;

function Row({
  row,
  now,
  onOpenProblem,
  onOpenReport,
}: {
  row: FocusRow;
  now: string;
  onOpenProblem: (problem: Problem) => void;
  onOpenReport: (item: FeedItem) => void;
}) {
  const askMadison = useAskMadison();
  const { canChat } = useAccess();
  const moment = useMoment();
  const signal = row.type === 'signal';
  return (
    <li className="group relative flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 transition-colors hover:bg-accent sm:flex-nowrap">
      <PlatformLogo platform={row.platform} size="lg" />
      <div className="min-w-0 flex-1 space-y-0.5">
        {row.subject ? <p className="truncate text-xs text-muted-foreground">{row.subject}</p> : null}
        {/* The button covers the row, so all of it opens the problem; the row's own action sits above it. */}
        <button
          type="button"
          onClick={() => (signal ? onOpenProblem(row.problem) : onOpenReport(row.item))}
          className="line-clamp-2 text-left text-base font-medium leading-snug text-foreground before:absolute before:inset-0 focus-visible:outline-hidden focus-visible:before:ring-2 focus-visible:before:ring-ring sm:line-clamp-1"
        >
          {row.title}
        </button>
        {row.why ? <p className="truncate text-xs text-muted-foreground">{row.why}</p> : null}
      </div>
      <div className="flex w-full shrink-0 items-center gap-2 pl-12 sm:w-auto sm:gap-4 sm:pl-0">
        {signal ? (
          <Tag tone={SEVERITY_TAG[row.problem.severity].tone}>{SEVERITY_TAG[row.problem.severity].label}</Tag>
        ) : (
          <Tag tone="neutral">Daily report</Tag>
        )}
        <time
          className="text-xs tabular-nums text-muted-foreground sm:w-8 sm:text-right"
          dateTime={row.at}
          title={moment(row.at, row.platform)}
        >
          {age({ iso: row.at, now })}
        </time>
        {canChat ? (
          <Button
            size="sm"
            variant="outline"
            className="relative ml-auto sm:w-36"
            aria-label={`${signal && row.hasFix ? 'Fix with Madison' : 'Ask Madison'}: ${row.title}`}
            onClick={() => askMadison(signal ? problemAsk(row.problem) : feedItemAsk(row.item))}
          >
            <MessageSquareText className="h-3.5 w-3.5" aria-hidden /> {signal && row.hasFix ? 'Fix with Madison' : 'Ask Madison'}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function FocusSkeleton() {
  return (
    <ul className="divide-y divide-border border-t border-border" role="status" aria-label="Loading">
      {[0, 1, 2].map((row) => (
        <li key={row} className="flex items-center gap-4 px-4 py-3">
          <Skeleton className="size-8" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-4 w-2/3" />
          </div>
          <Skeleton className="h-8 w-36" />
        </li>
      ))}
    </ul>
  );
}

/** What to do today, the most serious first. Nothing here changes an ad: Madison prepares the change in a chat, and a person approves it. */
export function FocusList({
  rows,
  severity,
  total,
  now,
  empty,
  onOpenProblem,
  onOpenReport,
  onClearSeverity,
  onOpenSignals,
}: {
  /** Undefined while they load. */
  rows: FocusRow[] | undefined;
  /** The severity picked in the ring: the list has only its problems. */
  severity: Severity | null;
  /** How many there are of the severity picked, past the ones loaded. */
  total: number;
  now: string;
  /** What it means that there are no rows. */
  empty: Empty;
  onOpenProblem: (problem: Problem) => void;
  onOpenReport: (item: FeedItem) => void;
  onClearSeverity: () => void;
  /** Lists the problems of the severity picked in Signals, with all its filters. */
  onOpenSignals: (severity: Severity) => void;
}) {
  const [picked, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil((rows?.length ?? 0) / PER_PAGE));
  // A list that got shorter stays on its last page.
  const page = Math.min(picked, pages);
  const shown = rows?.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const count = severity ? total : (rows?.length ?? 0);
  return (
    <Widget
      title={severity ? `${SEVERITY_TAG[severity].label} problems` : 'Recommended actions'}
      info={
        severity
          ? undefined
          : 'The problems that need a fix, the most serious first, then what the last daily report proposes. Madison prepares a change with you in a chat; nothing changes in your ads until you approve it.'
      }
      badge={rows && count > 0 ? <Count count={count} tone="outline" /> : null}
      aside={
        severity ? (
          <>
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => onOpenSignals(severity)}>
              Open in Signals
            </Button>
            <Button size="icon-sm" variant="outline" aria-label="Show all actions" title="Show all actions" onClick={onClearSeverity}>
              <X aria-hidden />
            </Button>
          </>
        ) : null
      }
      bodyClassName="px-0 pb-0"
    >
      {!shown ? (
        <FocusSkeleton />
      ) : shown.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 border-t border-border p-8 text-center text-sm text-muted-foreground">
          {empty.checked && !empty.soFar ? <CheckCircle2 className="size-6 text-foreground" aria-hidden /> : null}
          {empty.checked || empty.only
            ? `Nothing to fix${empty.only ? ` on ${empty.only}` : ''} ${empty.soFar ? 'so far' : 'right now'}.`
            : 'No results yet.'}
        </div>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {shown.map((row) => (
            <Row key={row.id} row={row} now={now} onOpenProblem={onOpenProblem} onOpenReport={onOpenReport} />
          ))}
        </ul>
      )}
      {rows ? (
        <Pagination
          sequential
          page={page}
          pages={pages}
          total={rows.length}
          limit={PER_PAGE}
          onPageChange={setPage}
          className="mt-auto flex-row items-center justify-between border-t border-border py-2 pr-2 pl-4"
        />
      ) : null}
    </Widget>
  );
}
