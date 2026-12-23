'use client';

import dynamic from 'next/dynamic';
import { useMemo, useState, type ReactNode } from 'react';
import type { FeedItem, FeedResponse, LiveCount, StreamPage } from '@madison/core/madison';
import { formatClock } from '@madison/core/madison/format';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { focusRows } from './focus-rows';
import { FocusList } from './FocusList';
import { ErrorBanner, usePagedList } from './paged-list';
import { useWatchedAccounts } from './platform';
import { ProblemDrawer } from './ProblemDrawer';
import { sumCounts, type Severity } from './severities';
import { useOpenProblems } from './use-open-problems';

const OpenProblems = dynamic(() => import('./OpenProblems').then((module) => module.OpenProblems), {
  ssr: false,
  loading: () => <Skeleton className="size-full rounded-full" />,
});

/** Room for a line per severity inside the ring. */
const RING = 'size-36 shrink-0';

/** Two days, so the report of yesterday still counts before today's is built. */
const LAST_REPORTS = { days: '2', kind: 'brief' };
/** Enough for both platforms, also when a person made the report of one again and again. */
const REPORTS_READ = 10;

/** The page's one sentence: how many problems there are, and whether one cannot wait. `urgent`: the critical ones. */
function headline({
  data,
  live,
  urgent,
  accounts,
  timeZone,
}: {
  data: FeedResponse;
  live: LiveCount[];
  urgent: number;
  accounts: number;
  timeZone: string;
}) {
  const total = sumCounts(live);
  if (total > 0) {
    return {
      title: `You have ${total} open ${total === 1 ? 'problem' : 'problems'}`,
      text:
        urgent > 0
          ? `${urgent} critical ${urgent === 1 ? 'one needs' : 'ones need'} a fix now. Start there.`
          : 'No critical one needs a fix right now.',
    };
  }
  if (accounts === 0) return { title: 'No ad account yet', text: 'Madison starts its checks when an ad account is connected.' };
  const { nextAt } = data.status.kinds.hourly;
  const next = nextAt ? `The next check is at ${formatClock({ iso: nextAt, timeZone })}.` : null;
  if (Object.values(data.status.kinds).every(({ last }) => last === null)) {
    return { title: 'Madison has not checked your ads yet', text: next ?? 'Run a check in Runs to start.' };
  }
  return { title: 'No open problems', text: next ?? 'Your ads look fine.' };
}

/** The top of Monitoring: what is wrong, how serious it is, and what to do first. */
export function Focus({
  data,
  tabs,
  controls,
  onSeverity,
  onOpenReport,
}: {
  data: FeedResponse;
  /** The choice of the ad platform, over the actions. */
  tabs: ReactNode;
  /** When the page was read and the button to read it again, at the end of that line. */
  controls: ReactNode;
  onSeverity: (severity: LiveCount['severity']) => void;
  onOpenReport: (item: FeedItem) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  /** The severity a person points at in the ring. */
  const [active, setActive] = useState<Severity | null>(null);
  const timeZone = useViewerTimeZone();
  const accounts = useWatchedAccounts().length;
  const problems = useOpenProblems();
  const reports = usePagedList<StreamPage>({ list: 'stream', filters: LAST_REPORTS, limit: REPORTS_READ });
  // The other list holds only what a person cleared: with it, the report of yesterday does not stand in for a cleared one of today.
  const cleared = usePagedList<StreamPage>({ list: 'stream', filters: { ...LAST_REPORTS, showCleared: 'true' }, limit: REPORTS_READ });
  const reading = problems.isPending || reports.isPending || cleared.isPending;
  const rows = useMemo(
    () =>
      problems.data && !reading
        ? focusRows({ problems: problems.data.items, reports: [...(reports.data?.items ?? []), ...(cleared.data?.items ?? [])] })
        : undefined,
    [problems.data, reports.data, cleared.data, reading],
  );
  const error = problems.error ?? reports.error ?? cleared.error;
  // Counted by the database, past the problems loaded here: the same numbers as the list a click opens.
  const live = problems.data?.matching;
  const urgent = sumCounts((live ?? []).filter(({ severity }) => severity === 'critical'));
  const said = live && rows ? headline({ data, live, urgent, accounts, timeZone }) : null;
  const open = problems.data?.items.find((problem) => problem.id === openId) ?? null;
  return (
    <>
      {error ? <ErrorBanner message={error.message} /> : null}
      <section aria-label="Overview" className="flex items-center justify-between gap-6 sm:gap-10">
        {said && live ? (
          <>
            <div className="min-w-0 space-y-2.5">
              <h1 className="text-3xl font-medium leading-tight tracking-tight text-foreground sm:text-4xl">{said.title}</h1>
              <p className="text-base leading-relaxed text-muted-foreground">{said.text}</p>
            </div>
            {accounts > 0 ? (
              <div className={RING}>
                <OpenProblems live={live} active={active} onActive={setActive} onSeverity={onSeverity} />
              </div>
            ) : null}
          </>
        ) : reading ? (
          <>
            <div className="space-y-4" role="status" aria-label="Loading">
              <Skeleton className="h-10 w-72 max-w-full" />
              <Skeleton className="h-5 w-48" />
            </div>
            <Skeleton className={`${RING} rounded-full`} />
          </>
        ) : null}
      </section>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          {tabs}
          {controls}
        </div>
        {rows || reading ? (
          <FocusList
            rows={rows}
            now={data.generatedAt}
            nothing="Nothing to fix right now."
            onOpenProblem={(problem) => setOpenId(problem.id)}
            onOpenReport={onOpenReport}
          />
        ) : null}
      </div>
      <ProblemDrawer problem={open} checks={data.status.checks} onClose={() => setOpenId(null)} />
    </>
  );
}
