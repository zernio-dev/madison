'use client';

import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from '@/components/shell/madison-icons';
import { RefreshCw } from '@/components/ui/icons';
import type { FeedResponse, LiveCount, SweepKind } from '@madison/core/madison';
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
import { Focus } from './Focus';
import { HealthCard } from './HealthCard';
import { DEFAULT_KEYWORDS, KeywordsTab, type KeywordsState } from './KeywordsTab';
import { DEFAULT_MONITOR, MonitoringTab, type MonitorState, type MonitorView } from './MonitoringTab';
import { PlatformTabs } from './filters';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { ALL_PLATFORMS, PlatformProvider, type PlatformView } from './platform';
import { OPEN_ONLY } from './ProblemsPanel';
import { ALL, ErrorBanner, getJson, ListSkeleton, MADISON_QUERY_KEY, POLLING, postJson } from './paged-list';
import { endOfQueued } from './queued-check';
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
const WHOLE_ACCOUNT = { days: ALL, campaignId: ALL, adGroupId: ALL, severity: ALL, checkKey: ALL };
/** What the top of the page counts: open signals, never cleared ones or ones back to normal. */
const AS_CHARTED = { openOnly: OPEN_ONLY, showCleared: ALL, showHistory: false };

const isSweeping = (feed: FeedResponse | undefined) => Object.values(feed?.status.kinds ?? {}).some((kind) => kind.running);

function Loading() {
  return (
    <div className="space-y-10" aria-label="Loading Madison">
      <div className="flex items-center justify-between gap-6">
        <div className="space-y-4">
          <Skeleton className="h-10 w-72 max-w-full" />
          <Skeleton className="h-5 w-48" />
        </div>
        <Skeleton className="size-36 shrink-0 rounded-full" />
      </div>
      <ListSkeleton shape="cards" />
    </div>
  );
}

export function MadisonDashboard() {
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
  const feedUrl = platform === ALL_PLATFORMS ? '/api/feed' : `/api/feed?platform=${platform}`;
  const force = useMutation({
    mutationFn: async (kind: SweepKind) => {
      setActionError(null);
      const body = platform === ALL_PLATFORMS ? { kind } : { kind, platform };
      // Self-hosted, the answer comes when the check has ended; in the cloud, once it is on the queue.
      const answer = await postJson<{ queuedAt?: string; platforms?: MadisonPlatform[] }>('/api/sweep', body, { limitMs: LONG_LIMIT_MS });
      const { queuedAt, platforms } = answer;
      return queuedAt && platforms ? endOfQueued(kind, { queuedAt, platforms }) : new Date().toISOString();
    },
    onSuccess: (endedAt, kind) => {
      toast.success(`The ${kind} check ended ${localMoment(new Date(endedAt))}.`);
      void queryClient.invalidateQueries({ queryKey: FEED_KEY });
    },
    onError: (err: Error) => setActionError(err.message),
  });
  const feed = useQuery({
    queryKey: [...FEED_KEY, platform],
    queryFn: () => getJson<FeedResponse>(feedUrl),
    ...POLLING,
    refetchInterval: (query) => (force.isPending || isSweeping(query.state.data) ? SWEEPING_POLL_MS : POLLING.refetchInterval),
  });
  const refresh = useMutation({ mutationFn: () => queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY }) });
  const refreshTurns = useFullTurns(refresh.isPending);
  const sweeping = force.isPending || isSweeping(feed.data);
  const wasSweeping = useRef(sweeping);
  useEffect(() => {
    if (wasSweeping.current && !sweeping) void queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    wasSweeping.current = sweeping;
  }, [sweeping, queryClient]);
  const data = feed.data;
  const error = feed.error;
  /** The card of the checks is in Runs, so the top of the page has a way to it, which says when one failed. */
  const notRun = data?.status.checks.filter(({ state }) => state === 'skipped').length ?? 0;
  const ran = data?.status.checks.some(({ state }) => state === 'ok') ?? false;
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
  const listProblems = (severity: LiveCount['severity']) => {
    setMonitorState((state) => ({ ...state, ...WHOLE_ACCOUNT, ...AS_CHARTED, severity }));
    showTab('signals');
  };

  const tabs = <PlatformTabs value={platform} onChange={setPlatform} />;
  const controls = (
    <div className="ml-auto flex items-center gap-2">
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
      <main className="flex flex-col gap-8 pb-8 text-foreground">
        {actionError ? <ErrorBanner message={actionError} /> : null}
        {error ? <ErrorBanner message={error.message} /> : null}
        {feed.isPending ? (
          <Loading />
        ) : data ? (
          <>
            <Focus
              data={data}
              tabs={tabs}
              controls={controls}
              onSeverity={listProblems}
              onOpenReport={() => {
                setFeedState({ ...DEFAULT_FEED, kind: 'brief' });
                showTab('feed');
              }}
            />
            {/* At least a screen tall, so the tabs reach the top also while a list loads. */}
            <div ref={lists} className="min-h-dvh scroll-mt-4">
              <SubNav items={TABS} value={tab} onChange={setTab} />
              <div className="mt-6">
                {tab === 'feed' ? (
                  <FeedTab
                    data={data}
                    state={feedState}
                    onChange={(patch) => setFeedState((state) => ({ ...state, ...patch }))}
                    onOpenCampaign={openCampaign}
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
