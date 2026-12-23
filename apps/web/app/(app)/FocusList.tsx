'use client';

import { useState } from 'react';
import type { FeedItem, Problem } from '@madison/core/madison';
import { CheckCircle2, MessageSquareText } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Count } from '@/components/ui/count';
import { Skeleton } from '@/components/ui/skeleton';
import { feedItemAsk, problemAsk, useAskMadison } from './ask-madison';
import { age, type FocusRow } from './focus-rows';
import { PlatformLogo } from './platform';
import { SEVERITY_TAG } from './severity-tag';
import { Tag } from './tone';
import { useMoment } from './use-moment';
import { Widget } from './Widget';

const SHOWN = 5;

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
  const moment = useMoment();
  const signal = row.type === 'signal';
  return (
    <li className="group relative flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 transition-colors hover:bg-accent/60 sm:flex-nowrap">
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
      <div className="flex w-full shrink-0 items-center gap-4 pl-12 sm:w-auto sm:pl-0">
        {signal ? (
          <Tag tone={SEVERITY_TAG[row.problem.severity].tone}>{SEVERITY_TAG[row.problem.severity].label}</Tag>
        ) : (
          <Tag tone="neutral">Daily report</Tag>
        )}
        <time
          className="w-8 text-xs tabular-nums text-muted-foreground sm:text-right"
          dateTime={row.at}
          title={moment(row.at, row.platform)}
        >
          {age({ iso: row.at, now })}
        </time>
        <Button
          size="sm"
          variant="outline"
          className="relative ml-auto sm:w-36"
          aria-label={`${signal && row.hasFix ? 'Fix with Madison' : 'Ask Madison'}: ${row.title}`}
          onClick={() => askMadison(signal ? problemAsk(row.problem) : feedItemAsk(row.item))}
        >
          <MessageSquareText className="h-3.5 w-3.5" aria-hidden /> {signal && row.hasFix ? 'Fix with Madison' : 'Ask Madison'}
        </Button>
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
  now,
  nothing,
  onOpenProblem,
  onOpenReport,
}: {
  /** Undefined while they load. */
  rows: FocusRow[] | undefined;
  now: string;
  /** What the card says with nothing to do. */
  nothing: string;
  onOpenProblem: (problem: Problem) => void;
  onOpenReport: (item: FeedItem) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows?.slice(0, SHOWN);
  return (
    <Widget
      title="Recommended actions"
      info="The problems that need a fix, the most serious first, then what the last daily report proposes. Madison prepares a change with you in a chat; nothing changes in your ads until you approve it."
      badge={rows?.length ? <Count count={rows.length} tone="outline" /> : null}
      bodyClassName="px-0 pb-0"
    >
      {!shown ? (
        <FocusSkeleton />
      ) : shown.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 border-t border-border p-8 text-center text-sm text-muted-foreground">
          <CheckCircle2 className="size-6 text-success" aria-hidden />
          {nothing}
        </div>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {shown.map((row) => (
            <Row key={row.id} row={row} now={now} onOpenProblem={onOpenProblem} onOpenReport={onOpenReport} />
          ))}
        </ul>
      )}
      {rows && rows.length > SHOWN ? (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
          className="mt-auto border-t border-border px-4 py-3 text-left text-xs font-medium text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        >
          {all ? 'Show less' : `Show ${rows.length - SHOWN} more`}
        </button>
      ) : null}
    </Widget>
  );
}
