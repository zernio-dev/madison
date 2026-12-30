'use client';

import { useAccess } from '../access';
import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Clock, HelpCircle, Link2Off, Sparkles, Unlink } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { NoticeBar } from '@/components/shell/NoticeBar';
import { RetryCallout } from '@/components/ui/callout';
import { DisabledReason } from '@/components/ui/disabled-reason';
import { FilterDropdown } from '@/components/ui/filter-dropdown';
import { SearchInput } from '@/components/ui/search-input';
import { Skeleton } from '@/components/ui/skeleton';
import { SubNav } from '@/components/ui/sub-nav';
import { WarningMark } from '@/components/ui/marks';
import type { Brain } from '@madison/core/madison/brain/contract';
import { brainSchema } from '@madison/core/madison/brain/contract';
import { cn } from '@/libs/design-system';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { timedFetch } from '@/libs/timed-fetch';
import { brainNodeAsk, buildBrainAsk, useAskMadison } from '../ask-madison';
import { ACTIVE_FILTER } from '../filters';
import { MADISON_QUERY_KEY } from '../paged-list';
import { AssetsView } from './AssetsView';
import { demoAssetFile, liveAssetFile } from './brain-assets';
import { fetchCompanyTree, FilesView, NoCompanyFolderError } from './FilesView';
import {
  brainStats,
  buildBrainMap,
  emphasised,
  filterByKind,
  textMapOf,
  type BrainStats,
  type Highlight,
  type KnownKind,
} from './brain-graph';
import { formatBytes, KIND_OPTIONS } from './brain-look';
import { BrainSheet } from './BrainSheet';
import { BrainTransfer } from './BrainTransfer';
import { BrainWaiting } from './BrainWaiting';
import { ImportCallout, StorageView, useBrainStorage } from './StorageView';

const BrainCanvas = dynamic(() => import('./BrainCanvas').then((module) => module.BrainCanvas), {
  ssr: false,
  loading: () => <Skeleton className="h-full w-full" />,
});

class BrainUnavailableError extends Error {}

async function fetchBrain(): Promise<Brain> {
  const response = await timedFetch('/api/brain?own=1', { cache: 'no-store' });
  leaveWhenSignedOut(response);
  if (response.status === 503) throw new BrainUnavailableError();
  if (!response.ok) throw new Error(`Brain answered ${response.status}`);
  return response.json() as Promise<Brain>;
}

async function readDemoBrain(): Promise<Brain> {
  const demo = await import('./demo-brain.json');
  return brainSchema.parse(demo.default);
}

const failureText = (error: Error, cloud: boolean) =>
  error instanceof BrainUnavailableError
    ? cloud
      ? "Madison's brain can't be read right now. Try again in a moment."
      : "Madison's brain can't be read right now: this app can't reach madison-agentd. Check that it is running and reachable, then try again."
    : "The brain didn't load. Try again in a moment.";

type View = 'map' | 'assets' | 'files' | 'storage';
const VIEWS: Array<{ value: View; label: string }> = [
  { value: 'map', label: 'Map' },
  { value: 'assets', label: 'Assets' },
];
const FILES_VIEW: { value: View; label: string } = { value: 'files', label: 'Files' };
const STORAGE_VIEW: { value: View; label: string } = { value: 'storage', label: 'Largest files' };

const HIGHLIGHTS: Array<{ value: Highlight; label: string; icon: typeof Clock; count: (stats: BrainStats) => number; none: string }> = [
  { value: 'stale', label: 'Stale', icon: Clock, count: (stats) => stats.stale, none: 'Nothing is stale' },
  { value: 'questions', label: 'Open questions', icon: HelpCircle, count: (stats) => stats.openQuestions, none: 'No open questions' },
  { value: 'orphans', label: 'Orphans', icon: Unlink, count: (stats) => stats.orphans, none: 'Every file is linked from another' },
  { value: 'broken', label: 'Broken links', icon: Link2Off, count: (stats) => stats.broken, none: 'No broken links' },
];

/** The size of the files that every session loads, beside the map's size. A self-hosted Madison shows it against its cap; the cloud and the demo show no cap. */
function Summary({ stats }: { stats: BrainStats }) {
  const { bytes, cap, nearCap } = stats.alwaysLoaded;
  const share = cap ? Math.min(bytes / cap, 1) : 0;
  return (
    <div className="flex items-center gap-4 pb-2 text-xs text-muted-foreground tabular-nums">
      <span>{stats.files} files</span>
      <span>{stats.leftOut ? '–' : stats.links} links</span>
      <span className="flex items-center gap-2">
        Always loaded
        {cap === undefined ? (
          <span className="text-foreground">{formatBytes(bytes)}</span>
        ) : (
          <>
            <span
              role="meter"
              aria-label="Always loaded, against the cap"
              aria-valuemin={0}
              aria-valuemax={cap}
              aria-valuenow={bytes}
              className="h-1 w-16 overflow-hidden rounded-full bg-muted"
            >
              <span className={cn('block h-full', nearCap ? 'bg-warning' : 'bg-foreground')} style={{ width: `${share * 100}%` }} />
            </span>
            <span className="text-foreground">
              {nearCap ? <WarningMark /> : null}
              {formatBytes(bytes)} of {formatBytes(cap)}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

function Toolbar({
  search,
  onSearch,
  kinds,
  onKinds,
  highlights,
  onHighlights,
  stats,
}: {
  search: string;
  onSearch: (search: string) => void;
  kinds: KnownKind[];
  onKinds: (kinds: KnownKind[]) => void;
  highlights: Highlight[];
  onHighlights: (highlights: Highlight[]) => void;
  stats: BrainStats;
}) {
  const toggle = (highlight: Highlight) =>
    onHighlights(highlights.includes(highlight) ? highlights.filter((on) => on !== highlight) : [...highlights, highlight]);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
      <SearchInput value={search} onChange={onSearch} placeholder="Search files" className="min-w-48 flex-1" />
      <FilterDropdown
        multiple
        label="Kind"
        values={kinds}
        onValuesChange={onKinds}
        options={KIND_OPTIONS}
        className={kinds.length > 0 ? ACTIVE_FILTER : undefined}
      />
      {HIGHLIGHTS.map(({ value, label, icon: Icon, count, none }) => {
        const on = highlights.includes(value);
        const empty = count(stats) === 0;
        const unsure = empty && (value === 'broken' ? stats.brokenLeftOut : stats.leftOut);
        return (
          <DisabledReason key={value} reason={empty && !on ? (unsure ? 'The map does not show everything' : none) : null}>
            <Button
              variant="outline"
              size="sm"
              className={cn(on && ACTIVE_FILTER)}
              aria-pressed={on}
              disabled={empty && !on}
              onClick={() => toggle(value)}
            >
              <Icon aria-hidden /> {label}
              <span className={cn('tabular-nums text-muted-foreground', value === 'broken' && !empty && 'text-foreground')}>
                {value === 'broken' && !empty ? <WarningMark className="size-3.5" /> : null}
                {unsure ? '–' : count(stats)}
              </span>
            </Button>
          </DisabledReason>
        );
      })}
    </div>
  );
}

/** Madison's knowledge base as a map of its texts (jobs, skills, what every session loads and what it knows, with what needs a person), and its assets as a grid of previews. */
/** `cloud`: the brain is the workspace's R2 store, not madison-agentd's folder (a hosted Madison). It has the Largest files view. */
export function BrainView({
  demo = false,
  transfer = false,
  cloud = false,
  openStorage = false,
  mayBuild = false,
}: {
  demo?: boolean;
  transfer?: boolean;
  cloud?: boolean;
  openStorage?: boolean;
  /** This person does the set-up, so also a build of the brain again. */
  mayBuild?: boolean;
}) {
  const brain = useQuery({
    // Not the set-up's key ('live'): that map is the company's files only.
    queryKey: [...MADISON_QUERY_KEY, 'brain', demo ? 'demo' : 'page'],
    queryFn: demo ? readDemoBrain : fetchBrain,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const fileOf = demo ? demoAssetFile : liveAssetFile;
  // The company folder, for the Files tab. Left out in the demo, and where this install has no such folder.
  const files = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'company-tree'],
    queryFn: fetchCompanyTree,
    enabled: !demo,
    staleTime: 5 * 60 * 1000,
    // No folder is the answer, not a failure. A blip is tried again, so that it does not hide the tab.
    retry: (count, error) => !(error instanceof NoCompanyFolderError) && count < 2,
  });
  const stored = cloud && !demo;
  const storage = useBrainStorage({ enabled: stored });
  const [view, setView] = useState<View>(stored && openStorage ? 'storage' : 'map');
  const [kinds, setKinds] = useState<KnownKind[]>([]);
  const [search, setSearch] = useState('');
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; seq: number } | null>(null);
  /** The file that the map marks: the one in the panel, or for an asset, which the map does not have, the one that led to it. */
  const [marked, setMarked] = useState<string | null>(null);
  const askMadison = useAskMadison();
  const { canChat } = useAccess();

  const full = useMemo(() => (brain.data ? buildBrainMap({ brain: brain.data, now: new Date() }) : null), [brain.data]);
  const texts = useMemo(() => (full ? textMapOf(full) : null), [full]);
  const stats = useMemo(() => (brain.data && texts ? brainStats({ brain: brain.data, map: texts }) : null), [brain.data, texts]);
  const shown = useMemo(() => (texts ? filterByKind({ map: texts, kinds }) : null), [texts, kinds]);
  // One that the filter hides marks nothing: else the whole map is grey.
  const onMap = marked !== null && shown?.nodes.some((node) => node.id === marked) ? marked : null;
  const emphasis = useMemo(
    () => (shown ? emphasised({ map: shown, selected: onMap, term: search, highlights }) : null),
    [shown, onMap, search, highlights],
  );
  const isText = (id: string | null) => texts?.nodes.some((node) => node.id === id) === true;
  const pick = (id: string | null) => {
    setSelected(id);
    setMarked(isText(id) ? id : null);
  };
  /** From the panel: a link to an asset leaves the map as it is. */
  const jumpTo = (id: string | null) => {
    if (id === null) return pick(null);
    if (!isText(id)) return setSelected(id);
    pick(id);
    setFocus((last) => ({ id, seq: (last?.seq ?? 0) + 1 }));
  };

  return (
    <main className="flex flex-col gap-(--size-page-gutter) text-foreground">
      {brain.error ? <RetryCallout onRetry={() => void brain.refetch()}>{failureText(brain.error, cloud)}</RetryCallout> : null}
      {files.error && !(files.error instanceof NoCompanyFolderError) && !brain.error ? (
        <RetryCallout onRetry={() => void files.refetch()}>The files of the brain did not load.</RetryCallout>
      ) : null}
      {texts?.leftOut ? (
        <NoticeBar tone="warning" title="This brain has more than the map can show.">
          Some texts, links or learnings are left out.
        </NoticeBar>
      ) : null}
      {demo ? null : <BrainWaiting starter={brain.data?.starter === true} mayBuild={mayBuild} />}
      {brain.isPending ? <Skeleton className="h-20 w-full" /> : null}
      {storage.data?.importing.map((importing) => (
        <ImportCallout key={importing.id} importing={importing} />
      ))}
      {stats || files.data || stored ? (
        <div className="flex flex-wrap items-end justify-between gap-x-4 border-b border-border">
          <SubNav
            aria-label="Brain views"
            items={[...VIEWS, ...(files.data ? [FILES_VIEW] : []), ...(stored ? [STORAGE_VIEW] : [])]}
            value={view}
            onChange={setView}
            rule={false}
          />
          <div className="flex flex-wrap items-end gap-x-4">
            {stats ? <Summary stats={stats} /> : null}
            {/* The company part is still the example or missing: the company-brain skill writes it, from the chat. */}
            {brain.data?.starter && canChat ? (
              <div className="pb-2">
                <Button size="sm" onClick={() => askMadison(buildBrainAsk())}>
                  <Sparkles aria-hidden /> Build my brain
                </Button>
              </div>
            ) : null}
            {/* A self-hosted Madison whose company folder this app can read: madison-agentd writes it. */}
            {transfer && files.data ? <BrainTransfer cloud={cloud} /> : null}
          </div>
        </div>
      ) : null}
      {view === 'files' && files.data ? <FilesView tree={files.data} /> : null}
      {view === 'storage' ? <StorageView storage={storage} brain={brain.data ?? null} brainPending={brain.isPending} /> : null}
      {stats && full && shown ? (
        <>
          {view === 'assets' ? (
            <AssetsView map={full} fileOf={fileOf} selected={selected} onSelect={pick} />
          ) : view === 'map' ? (
            <div className="flex h-[calc(100dvh-9.5rem)] min-h-96 flex-col overflow-hidden rounded-lg border border-border bg-card">
              <Toolbar
                search={search}
                onSearch={setSearch}
                kinds={kinds}
                onKinds={setKinds}
                highlights={highlights}
                onHighlights={setHighlights}
                stats={stats}
              />
              <div className="min-h-0 flex-1">
                <BrainCanvas map={shown} emphasis={emphasis} selected={onMap} focus={focus} onSelect={pick} />
              </div>
            </div>
          ) : null}
          {view === 'files' || view === 'storage' ? null : (
            <BrainSheet
              map={full}
              fileOf={fileOf}
              texts={!demo}
              selected={selected}
              onSelect={jumpTo}
              onAsk={
                canChat
                  ? (node) => {
                      if (node.ref) askMadison(brainNodeAsk({ title: node.title, ref: node.ref }));
                    }
                  : null
              }
            />
          )}
        </>
      ) : null}
    </main>
  );
}
