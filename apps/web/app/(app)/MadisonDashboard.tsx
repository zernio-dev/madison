'use client';

import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from '@/components/shell/madison-icons';
import { RefreshCw } from '@/components/ui/icons';
import type { FeedResponse, SweepKind } from '@madison/core/madison';
import { localMoment } from '@madison/core/limits/retry-time';
import { formatClock } from '@madison/core/madison/format';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/sonner';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { Tooltip } from '@/components/ui/tooltip';
import { LONG_LIMIT_MS } from '@/libs/timed-fetch';
import { CampaignSheet } from './CampaignSheet';
import { DEFAULT_FEED, FeedTab, type FeedState } from './FeedTab';
import { Focus, FOCUS_GRID, OverviewSkeleton } from './Focus';
import { HealthCard } from './HealthCard';
import { DEFAULT_KEYWORDS, KeywordsTab, type KeywordsState } from './KeywordsTab';
import { DEFAULT_MONITOR, MonitoringTab, type MonitorState, type MonitorView } from './MonitoringTab';
import { PlatformTabs } from './filters';
import { NoModelGiven, useModelNeed } from './model-provider/model-need';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { ALL_PLATFORMS, PlatformProvider, type PlatformView } from './platform';
import { OPEN_ONLY } from './ProblemsPanel';
import { ALL, ErrorBanner, getJson, ListSkeleton, MADISON_QUERY_KEY, POLLING, postJson } from './paged-list';
import { endOfChecks, type CheckEnd } from './queued-check';
import { useFullTurns } from './use-full-turns';

type Tab = 'feed' | 'keywords' | MonitorView;

const TABS: SubNavItem<Tab>[] = [
  { value: 'feed', label: 'Feed' },
  { value: 'keywords', label: 'Keywords' },
  { value: 'signals', label: 'Signals' },
  { value: 'changes', label: 'Changes' },
  { value: 'runs', label: 'Runs' },
];

const FEED_KEY = [...MADISON_QUERY_KEY, 'feed'];
const SWEEPING_POLL_MS = 5 * 1000;
/** A list that is slower than this does not keep the end of a check from the page. */
const LISTS_WAIT_MS = 10 * 1000;
const WHOLE_ACCOUNT = { days: ALL, campaignId: ALL, adGroupId: ALL, severity: ALL, checkKey: ALL };
/** What the top of the page counts: open signals, never cleared ones or ones back to normal. */
const AS_CHARTED = { openOnly: OPEN_ONLY, showCleared: ALL, showHistory: false };

const isSweeping = (feed: FeedResponse | undefined) => Object.values(feed?.status.kinds ?? {}).some((kind) => kind.running);
/** Something changes soon by itself: a check runs, or its alerts are made just before it. */
const isBusy = (feed: FeedResponse | undefined) => isSweeping(feed) || feed?.status.unwatched?.state === 'making';

/** A kind of check ended, or the first one did while another kind runs: there is something new to read. */
const hasEnded = (before: FeedResponse | undefined, now: FeedResponse) =>
  before !== undefined &&
  (Object.entries(before.status.kinds).some(([kind, { running }]) => running && !now.status.kinds[kind as SweepKind].running) ||
    (before.status.firstCheck !== 'done' && now.status.firstCheck === 'done'));

function Loading() {
  return (
    <div className="space-y-(--size-page-gutter)" aria-label="Loading Madison">
      <Skeleton className="h-7 w-64 max-w-full" />
      <div className={FOCUS_GRID}>
        <OverviewSkeleton />
        <ListSkeleton shape="rows" />
      </div>
      <ListSkeleton shape="cards" />
    </div>
  );
}

export function MadisonDashboard({ cloud = false }: { cloud?: boolean }) {
  const [tab, setTab] = useState<Tab>('feed');
  const [platform, setPlatform] = useState<PlatformView>(ALL_PLATFORMS);
  const [feedState, setFeedState] = useState<FeedState>(DEFAULT_FEED);
  const [monitorState, setMonitorState] = useState<MonitorState>(DEFAULT_MONITOR);
  const [keywordsState, setKeywordsState] = useState<KeywordsState>(DEFAULT_KEYWORDS);
  /** The open campaign, read on the account of the row that opened it: under All a campaign id alone could be either. */
  const [selected, setSelected] = useState<{ campaignId: string; platform: PlatformView } | null>(null);
  const openCampaign = (campaignId: string, campaignPlatform?: MadisonPlatform) =>
    setSelected({ campaignId, platform: campaignPlatform ?? platform });
  const [actionError, setActionError] = useState<string | null>(null);
  const timeZone = useViewerTimeZone();
  const queryClient = useQueryClient();
  const { withModel } = useModelNeed();
  const feedUrl = platform === ALL_PLATFORMS ? '/api/feed' : `/api/feed?platform=${platform}`;
  const force = useMutation({
    mutationFn: async (kind: SweepKind) => {
      setActionError(null);
      const body = platform === ALL_PLATFORMS ? { kind } : { kind, platform };
      // The runs to wait for: in the cloud, and self-hosted when one ran already. Else the answer comes when the check has ended.
      const answer = await withModel(() =>
        postJson<{
          since?: Partial<Record<MadisonPlatform, string>>;
          accounts?: { status: string; counts: { opened: number } | null }[];
        }>('/api/sweep', body, { limitMs: LONG_LIMIT_MS }),
      );
      if (answer.since) return endOfChecks(kind, answer.since);
      const checked = answer.accounts ?? [];
      if (checked.some(({ status }) => status === 'parked'))
        throw new Error(`The ${kind} check could not read any data. The next one runs by itself.`);
      // An account whose check ran already was skipped: its end is still to come.
      const opened = checked.some(({ status }) => status === 'skipped')
        ? null
        : checked.reduce((sum, { counts }) => sum + (counts?.opened ?? 0), 0);
      return { endedAt: new Date().toISOString(), opened };
    },
    onSuccess: (end: CheckEnd | null, kind) => {
      if (end)
        toast.success(`The ${kind} check ended ${localMoment(new Date(end.endedAt))}.`, {
          description: end.opened === null ? undefined : `${end.opened || 'No'} new ${end.opened === 1 ? 'problem' : 'problems'}`,
        });
    },
    onError: (err: Error) => {
      if (!(err instanceof NoModelGiven)) setActionError(err.message);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY }),
  });
  const feed = useQuery({
    queryKey: [...FEED_KEY, platform],
    queryFn: async () => {
      const next = await getJson<FeedResponse>(feedUrl);
      // A check ended: the lists read its result first, so the page never says "No open problems" over problems that it is about to show.
      if (hasEnded(queryClient.getQueryData([...FEED_KEY, platform]), next))
        await Promise.race([
          queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY, predicate: ({ queryKey }) => queryKey[1] !== FEED_KEY[1] }),
          new Promise((resolve) => setTimeout(resolve, LISTS_WAIT_MS)),
        ]);
      return next;
    },
    ...POLLING,
    refetchInterval: (query) => (force.isPending || isBusy(query.state.data) ? SWEEPING_POLL_MS : POLLING.refetchInterval),
  });
  const refresh = useMutation({ mutationFn: () => queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY }) });
  const refreshTurns = useFullTurns(refresh.isPending);
  const sweeping = force.isPending || isSweeping(feed.data);
  const data = feed.data;
  const error = feed.error;
  /** The card of the checks is in Runs, so the top of the page has a way to it, which says when one failed. */
  const notRun = data?.status.checks.filter(({ state }) => state === 'skipped').length ?? 0;
  const ran = (data?.status.checks.some(({ state }) => state === 'ok') && !data.status.unwatched) ?? false;
  const lists = useRef<HTMLDivElement>(null);
  const showTab = (next: Tab) => {
    setTab(next);
    lists.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const openSignalsOf = (campaignId: string) => {
    setMonitorState((state) => ({ ...state, ...WHOLE_ACCOUNT, ...AS_CHARTED, campaignId }));
    if (selected) setPlatform(selected.platform);
    setSelected(null);
    setTab('signals');
  };
  /** Lists what the top of the page counted: the whole account's open signals, whatever the Signals tab was filtered to. */
  const listProblems = (narrowing: Partial<Pick<MonitorState, 'severity' | 'checkKey'>>) => {
    setMonitorState((state) => ({ ...state, ...WHOLE_ACCOUNT, ...AS_CHARTED, ...narrowing }));
    showTab('signals');
  };

  const tabs = <PlatformTabs value={platform} onChange={setPlatform} />;
  const controls = (
    <div className="flex items-center gap-2 sm:ml-auto">
      {data ? <span className="text-xs text-muted-foreground">Updated {formatClock({ iso: data.generatedAt, timeZone })}</span> : null}
      {data ? (
        <Button variant="outline" size="sm" onClick={() => showTab('runs')}>
          {sweeping ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <span
              className={`size-2 rounded-full ${notRun > 0 ? 'bg-danger' : ran ? 'bg-success' : 'bg-muted-foreground/30'}`}
              aria-hidden
            />
          )}
          {sweeping ? 'Checks running' : notRun === 0 ? 'Checks' : notRun === 1 ? '1 check did not run' : `${notRun} checks did not run`}
        </Button>
      ) : null}
      <Tooltip content="Refresh">
        <Button
          variant="outline"
          size="icon-sm"
          className="disabled:opacity-100"
          aria-label="Refresh"
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending}
        >
          <RefreshCw
            className={`size-3.5 ${refreshTurns.spinning ? 'animate-spin' : ''}`}
            onAnimationIteration={refreshTurns.onAnimationIteration}
          />
        </Button>
      </Tooltip>
    </div>
  );

  return (
    <PlatformProvider value={platform}>
      <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
        {actionError ? <ErrorBanner message={actionError} /> : null}
        {error ? <ErrorBanner message={error.message} /> : null}
        {feed.isPending ? (
          <Loading />
        ) : data ? (
          <>
            <Focus
              data={data}
              cloud={cloud}
              tabs={tabs}
              controls={controls}
              onOpenSignals={(severity) => listProblems({ severity })}
              onOpenReport={() => {
                setFeedState({ ...DEFAULT_FEED, kind: 'brief' });
                showTab('feed');
              }}
            />
            {/* At least a screen tall, so the tabs reach the top also while a list loads. */}
            <div ref={lists} className="min-h-dvh scroll-mt-(--size-page-gutter)">
              {/* The tabs stay in view over a long list, so another one is always a click away. */}
              <div className="sticky -top-(--size-page-gutter) z-20 bg-sidebar">
                <SubNav items={TABS} value={tab} onChange={setTab} />
              </div>
              {/* The header of a table sticks right under them, not over them; the table sets its own offset inline. */}
              <div className="mt-(--size-page-gutter) [&_[data-slot=data-table]>div]:[--data-table-stick-top:21px]!">
                {tab === 'feed' ? (
                  <FeedTab
                    data={data}
                    state={feedState}
                    onChange={(patch) => setFeedState((state) => ({ ...state, ...patch }))}
                    onOpenCampaign={openCampaign}
                    onCheck={(checkKey) => listProblems({ checkKey })}
                  />
                ) : tab === 'keywords' ? (
                  <KeywordsTab
                    data={data}
                    state={keywordsState}
                    onChange={(patch) => setKeywordsState((state) => ({ ...state, ...patch }))}
                    onOpenCampaign={openCampaign}
                  />
                ) : (
                  <MonitoringTab
                    data={data}
                    view={tab}
                    state={monitorState}
                    checks={
                      <HealthCard
                        status={data.status}
                        generatedAt={data.generatedAt}
                        forcing={force.isPending ? force.variables : null}
                        onForce={(kind) => {
                          setActionError(null);
                          force.mutate(kind);
                        }}
                      />
                    }
                    onChange={(patch) => setMonitorState((state) => ({ ...state, ...patch }))}
                  />
                )}
              </div>
            </div>
            <PlatformProvider value={selected?.platform ?? platform}>
              <CampaignSheet
                data={data}
                campaignId={selected?.campaignId ?? null}
                onClose={() => setSelected(null)}
                onOpenSignals={openSignalsOf}
              />
            </PlatformProvider>
          </>
        ) : (
          // The choice stays when one platform does not load, so a person can go back to the others.
          <div className="flex flex-wrap items-center gap-3">
            {tabs}
            {controls}
          </div>
        )}
      </main>
    </PlatformProvider>
  );
}
