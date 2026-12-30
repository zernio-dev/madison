'use client';

import { useAccess } from './access';
import dynamic from 'next/dynamic';
import { useMemo, useState, type ReactNode } from 'react';
import type { FeedItem, FeedResponse, LiveCount, StreamPage } from '@madison/core/madison';
import { formatClock } from '@madison/core/madison/format';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { MessageLogo, messageAction, useAccountMessages, useEndedLogins } from './account-messages';
import { focusRows, severityRows } from './focus-rows';
import { FocusList } from './FocusList';
import { ErrorBanner, usePagedList } from './paged-list';
import { usePlatform, useWatchedAccounts } from './platform';
import { ProblemDrawer } from './ProblemDrawer';
import { SeverityLegend } from './SeverityLegend';
import { severityTiers, sumCounts, type Severity } from './severities';
import { emptyOf, isChecking, judgedText, lateText, notChecked, notCheckedText, useUnwatched, waitsText } from './unwatched';
import { useOpenProblems } from './use-open-problems';
import { useOpenedProblem } from './use-opened-problem';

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
  unwatched,
  told,
  stopped,
  ended,
  timeZone,
}: {
  data: FeedResponse;
  live: LiveCount[];
  urgent: number;
  accounts: number;
  unwatched: ReturnType<typeof useUnwatched>;
  /** A message over the headline says why the numbers of an ad account are not there. */
  told: boolean;
  /** One of them says that the checks of each ad account in view are stopped. */
  stopped: boolean;
  /** The ad accounts whose login ended: the bar over the page says why no check of them ends well. */
  ended: readonly MadisonPlatform[];
  timeZone: string;
}): { title: string | null; text: string | null; run?: boolean } {
  const total = sumCounts(live);
  const { firstCheck, hadResults, kinds } = data.status;
  // Nothing is planned on an ad account that is switched off in the settings.
  const isOff = data.accounts.length > 0 && data.accounts.every((account) => account.firstCheck === 'off');
  const nextAt = isOff ? null : kinds.hourly.nextAt;
  const off = accounts === 1 ? 'This ad account is switched off in Madison.' : 'These ad accounts are switched off in Madison.';
  const now = new Date(data.generatedAt);
  // A check that is late is no promise of a next one.
  const late = lateText({ accounts: data.accounts, now, timeZone });
  const next = late ?? (nextAt ? `The next check is at ${formatClock({ iso: nextAt, timeZone })}.` : null);
  const again = late ?? (nextAt ? `Madison tries again at ${formatClock({ iso: nextAt, timeZone })}.` : null);
  if (total > 0) {
    return {
      title: `You have ${total} open ${total === 1 ? 'problem' : 'problems'}`,
      // With a critical one, the middle of the ring says what to fix now.
      text: urgent > 0 ? next : (late ?? 'No critical one needs a fix right now.'),
    };
  }
  if (stopped) return { title: null, text: null };
  if (accounts === 0) return { title: 'No ad account yet', text: 'Madison starts its checks when an ad account is connected.' };
  if (firstCheck === 'running') return { title: hadResults ? 'The check is running' : 'Your first check is running', text: null };
  const unread = notChecked(data.accounts);
  const saysEnded = unread.length > 0 && unread.every(({ platform }) => ended.includes(platform));
  if (firstCheck === 'failed') {
    if (saysEnded) return { title: null, text: null };
    return {
      title: hadResults ? 'The last check did not finish' : 'Your first check did not finish',
      text: isOff ? off : (again ?? 'Run a check to try again.'),
      run: !isOff && nextAt === null,
    };
  }
  if (firstCheck === 'none') {
    return {
      title: hadResults ? 'Madison has not checked this ad account yet' : 'Madison has not checked your ads yet',
      text: isOff ? off : (next ?? 'Run a check in Runs to start.'),
    };
  }
  // Its own words say why, and what to do.
  if (unwatched) return { title: unwatched.title, text: unwatched.text ?? (unwatched.state === 'made' ? next : null) };
  const { checked, only, soFar, waits } = emptyOf(data);
  // The last round looked at no alert, so nothing says that there is no problem.
  if (!checked && !only) {
    if (told || saysEnded) return { title: null, text: null };
    if (unread.some(isChecking)) return { title: 'The check is running', text: null };
    return { title: 'The last check did not finish', text: late ?? judgedText({ accounts: unread, now, timeZone }) ?? again };
  }
  const title = `No open problems${only ? ` on ${only}` : ''}${soFar ? ' so far' : ''}`;
  if (only) return { title, text: notCheckedText({ accounts: data.accounts, ended, next, now, timeZone }) ?? late };
  if (waits) return { title, text: late ?? waitsText({ waits, next, now, timeZone }) };
  return { title, text: next ?? (soFar ? null : 'Your ads look fine.') };
}

/** The top of Monitoring: what is wrong, how serious it is, and what to do first. */
export function Focus({
  data,
  cloud,
  tabs,
  controls,
  onOpenSignals,
  onOpenReport,
  onRunCheck,
}: {
  data: FeedResponse;
  /** A workspace of the cloud, with a Zernio login. */
  cloud: boolean;
  /** The choice of the ad platform, over the actions. */
  tabs: ReactNode;
  /** When the page was read and the button to read it again, at the end of that line. */
  controls: ReactNode;
  /** Lists a severity in the Signals tab. */
  onOpenSignals: (severity: Severity) => void;
  onOpenReport: (item: FeedItem) => void;
  /** Starts the hourly check; null while a person's check is on its way. */
  onRunCheck: (() => void) | null;
}) {
  const { canChat } = useAccess();
  const [openId, setOpenId] = useState<string | null>(null);
  /** The severity a person points at in the ring. */
  const [active, setActive] = useState<Severity | null>(null);
  const [chosen, setChosen] = useState<Severity | null>(null);
  const timeZone = useViewerTimeZone();
  const accounts = useWatchedAccounts().length;
  const platform = usePlatform();
  const { firstCheck } = data.status;
  const unwatched = useUnwatched(data.status, { cloud });
  const ended = useEndedLogins();
  const messages = useAccountMessages(data).filter(({ message }) => message.kind !== 'missing-days');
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
  const empty = emptyOf(data);
  // Before a check has looked at any of these ads, 0 is no answer: the headline says it alone. A problem of an earlier time still counts.
  const counted = accounts > 0 && (empty.checked || empty.only !== null || sumCounts(live ?? []) > 0);
  const stopped = messages.length > 0 && data.accounts.every(({ message }) => message?.kind === 'stopped');
  const said =
    live && rows
      ? headline({
          data,
          live,
          urgent,
          accounts,
          unwatched,
          told: messages.some(({ message }) => message.kind !== 'no-review'),
          stopped,
          ended,
          timeZone,
        })
      : null;
  // Under the bar of a login that ended there can be nothing more to say: then the list has the whole width.
  const hasCard = Boolean(said && (said.title || said.text || messages.length > 0 || counted || unwatched?.state === 'missing'));
  const h1 = 'text-2xl font-medium leading-tight tracking-tight text-foreground xl:text-lg xl:leading-6';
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
  const open = useOpenedProblem({ items: problems.data?.items ?? [], openId });
  return (
    <>
      {error ? <ErrorBanner message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        {tabs}
        {controls}
      </div>
      <div className={hasCard || (reading && !said) ? FOCUS_GRID : undefined}>
        {hasCard && said && live ? (
          <Card className="rounded-lg look-v2:border-border">
            <section aria-label="Overview" className={OVERVIEW}>
              <div className={`space-y-1 ${HEADLINE}`}>
                {messages.map((shown, index) => {
                  const { platform: of, title, text, isOfAll } = shown;
                  // Without a headline of its own, the page's title is the first message.
                  const Title = said.title || index > 0 ? 'p' : 'h1';
                  return (
                    <div key={of} className={said.title || index < messages.length - 1 ? 'space-y-1 pb-3' : 'space-y-1'}>
                      <Title className={said.title ? 'text-sm font-medium text-foreground' : h1}>
                        {accounts > 1 && !isOfAll ? (
                          <span className="mr-1.5 inline-flex align-middle">
                            <MessageLogo platform={of} />
                          </span>
                        ) : null}
                        {title}
                      </Title>
                      {text ? <p className="text-sm leading-relaxed text-muted-foreground">{text}</p> : null}
                      {messageAction(shown)}
                    </div>
                  );
                })}
                {said.title ? <h1 className={h1}>{said.title}</h1> : null}
                {said.text ? <p className="text-sm leading-relaxed text-muted-foreground">{said.text}</p> : null}
                {said.run && canChat ? (
                  <Button size="sm" variant="outline" className="mt-2" disabled={onRunCheck === null} onClick={() => onRunCheck?.()}>
                    Run check
                  </Button>
                ) : null}
                {unwatched?.state === 'missing' ? (
                  <div className="space-y-1 text-sm leading-relaxed text-muted-foreground">
                    {said.title === unwatched.title ? null : <p className="pt-2 font-medium text-foreground">{unwatched.title}</p>}
                    {unwatched.act}
                  </div>
                ) : null}
              </div>
              {counted ? (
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
        ) : reading && !said ? (
          <OverviewSkeleton />
        ) : null}
        {rows || reading ? (
          <FocusList
            // Another severity or ad platform starts on its first page.
            key={`${platform}:${picked?.key ?? 'all'}`}
            // What the first check finds is still to come.
            rows={rows && picked ? rowsOf(picked.key) : rows?.length === 0 && firstCheck === 'running' ? undefined : rows}
            severity={picked?.key ?? null}
            total={picked?.value ?? 0}
            now={data.generatedAt}
            empty={empty}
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
