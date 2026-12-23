'use client';

import dynamic from 'next/dynamic';
import { useMemo, useState, type ReactNode } from 'react';
import type { FeedItem, FeedResponse, LiveCount, StreamPage } from '@madison/core/madison';
import { formatClock } from '@madison/core/madison/format';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { focusRows, severityRows } from './focus-rows';
import { FocusList } from './FocusList';
import { ErrorBanner, usePagedList } from './paged-list';
import { usePlatform, useWatchedAccounts } from './platform';
import { ProblemDrawer } from './ProblemDrawer';
import { SeverityLegend } from './SeverityLegend';
import { severityTiers, sumCounts, type Severity } from './severities';
import { useOpenProblems } from './use-open-problems';

const OpenProblems = dynamic(() => import('./OpenProblems').then((module) => module.OpenProblems), {
  ssr: false,
  loading: () => <Skeleton className="size-full rounded-full" />,
});

/** On a wide screen, how serious it is stands beside what to do about it, always as tall as a full page of actions; else it is over it. */
export const FOCUS_GRID = 'grid gap-(--size-page-gutter) xl:min-h-[28.6875rem] xl:grid-cols-[19rem_minmax(0,1fr)]';
/** Smaller than the card, so the actions keep the first look. On a tablet the headline and the severities stand beside it. */
const RING = 'mx-auto aspect-square w-full max-w-60 sm:max-xl:row-span-2 sm:max-xl:w-44';
/** On a wide screen, its headline stands on the line of the title of the actions, whose header is 48 px high. */
const OVERVIEW =
  'grid gap-4 p-4 xl:pt-3 sm:max-xl:grid-cols-[auto_minmax(0,1fr)] sm:max-xl:gap-x-6 sm:max-xl:gap-y-1 xl:h-full xl:content-between';
/** The headline comes first, but on a tablet the ring is at its left. */
const HEADLINE = 'min-w-0 sm:max-xl:col-start-2 sm:max-xl:self-end';
const LEGEND = 'flex items-start justify-center sm:max-xl:col-start-2 sm:max-xl:-ml-1.5 sm:max-xl:justify-start';

/** The shape of the card of the ring while it loads. */
export function OverviewSkeleton() {
  return (
    <Card className="rounded-lg look-v2:border-border">
      <div className={OVERVIEW} role="status" aria-label="Loading">
        <Skeleton className={`h-7 w-64 max-w-full ${HEADLINE}`} />
        <Skeleton className={`rounded-full sm:max-xl:col-start-1 sm:max-xl:row-start-1 ${RING}`} />
        <div className={LEGEND}>
          <Skeleton className="h-5 w-56" />
        </div>
      </div>
    </Card>
  );
}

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
  const { nextAt } = data.status.kinds.hourly;
  const next = nextAt ? `The next check is at ${formatClock({ iso: nextAt, timeZone })}.` : null;
  if (total > 0) {
    return {
      title: `You have ${total} open ${total === 1 ? 'problem' : 'problems'}`,
      // With a critical one, the middle of the ring says what to fix now.
      text: urgent > 0 ? next : 'No critical one needs a fix right now.',
    };
  }
  if (accounts === 0) return { title: 'No ad account yet', text: 'Madison starts its checks when an ad account is connected.' };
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
  onOpenSignals,
  onOpenReport,
}: {
  data: FeedResponse;
  /** The choice of the ad platform, over the actions. */
  tabs: ReactNode;
  /** When the page was read and the button to read it again, at the end of that line. */
  controls: ReactNode;
  /** Lists a severity in the Signals tab. */
  onOpenSignals: (severity: Severity) => void;
  onOpenReport: (item: FeedItem) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  /** The severity a person points at in the ring. */
  const [active, setActive] = useState<Severity | null>(null);
  const [chosen, setChosen] = useState<Severity | null>(null);
  const timeZone = useViewerTimeZone();
  const accounts = useWatchedAccounts().length;
  const platform = usePlatform();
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
  const rowsOf = (severity: Severity) => severityRows({ problems: problems.data?.items ?? [], severity });
  // Only the most serious problems are loaded here: a severity can have more than its rows.
  const allHere = ({ key, value }: { key: Severity; value: number }) => rowsOf(key).length >= value;
  // A severity whose last problem is gone, that the other ad platform does not have, or that is not all here now, is not picked any more.
  const picked = severityTiers(live ?? []).find((tier) => tier.key === chosen && allHere(tier)) ?? null;
  const pick = (severity: Severity) => {
    // A tap leaves the pointer behind on a phone: the ring then follows what is picked.
    setActive(null);
    // Signals reads all of a severity that is not all here.
    const tier = severityTiers(live ?? []).find(({ key }) => key === severity);
    if (tier && !allHere(tier)) return onOpenSignals(severity);
    setChosen(picked?.key === severity ? null : severity);
  };
  const open = problems.data?.items.find((problem) => problem.id === openId) ?? null;
  return (
    <>
      {error ? <ErrorBanner message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        {tabs}
        {controls}
      </div>
      <div className={said || reading ? FOCUS_GRID : undefined}>
        {said && live ? (
          <Card className="rounded-lg look-v2:border-border">
            <section aria-label="Overview" className={OVERVIEW}>
              <div className={`space-y-1 ${HEADLINE}`}>
                <h1 className="text-2xl font-medium leading-tight tracking-tight text-foreground xl:text-lg xl:leading-6">{said.title}</h1>
                {said.text ? <p className="text-sm leading-relaxed text-muted-foreground">{said.text}</p> : null}
              </div>
              {accounts > 0 ? (
                <>
                  <div className={`sm:max-xl:col-start-1 sm:max-xl:row-start-1 ${RING}`}>
                    <OpenProblems live={live} picked={picked?.key ?? null} active={active} onActive={setActive} onSeverity={pick} />
                  </div>
                  <div className={LEGEND}>
                    <SeverityLegend live={live} picked={picked?.key ?? null} onActive={setActive} onSeverity={pick} />
                  </div>
                </>
              ) : null}
            </section>
          </Card>
        ) : reading ? (
          <OverviewSkeleton />
        ) : null}
        {rows || reading ? (
          <FocusList
            // Another severity or ad platform starts on its first page.
            key={`${platform}:${picked?.key ?? 'all'}`}
            rows={rows && picked ? rowsOf(picked.key) : rows}
            severity={picked?.key ?? null}
            total={picked?.value ?? 0}
            now={data.generatedAt}
            nothing="Nothing to fix right now."
            onOpenProblem={(problem) => setOpenId(problem.id)}
            onOpenReport={onOpenReport}
            onClearSeverity={() => setChosen(null)}
            onOpenSignals={onOpenSignals}
          />
        ) : null}
      </div>
      <ProblemDrawer problem={open} checks={data.status.checks} onClose={() => setOpenId(null)} />
    </>
  );
}
