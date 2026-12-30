'use client';

import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { formatDateTime } from '@madison/core/madison/format';
import { whoIs } from '@madison/core/madison/owner-identity';
import { changeFields } from '@/components/ads/changes/change-fields';
import { ChangeFieldList } from '@/components/ads/changes/ChangeFieldList';
import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ChevronDown } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';
import { PlatformTile, adNetworkKey } from '@/libs/platform-icons';
import { EmptyState, MADISON_QUERY_KEY } from '../paged-list';
import { keywordWriteOf } from './ad-change-summary';
import type { StagedAdChange } from './ad-change-tree';
import { titleOf } from './ChangeLine';
import { listPushedChanges, type PushedChange } from './chat-api';
import type { PublishedFiles } from './transcript';

/** A write that runs is looked at again this often, and one with no known result less often. The server does not wait for Zernio. */
const RUNNING_MS = 5_000;
/** The list has the values of each change, so a long one is read less often. */
const MANY = 50;
const MANY_RUNNING_MS = 20_000;
const UNKNOWN_MS = 30_000;

/**
 * The ad changes of this conversation that a person confirmed: `changes` are on the ad network, `open` are not (yet). Under the key of the staged ones, so that a confirm reads both lists again.
 * Null for a conversation that has none to read (the demo).
 */
export function usePushedChanges(sessionId: string | null) {
  const query = useInfiniteQuery({
    queryKey: [...MADISON_QUERY_KEY, 'ad-changes', sessionId, 'pushed'],
    queryFn: ({ pageParam }) => listPushedChanges({ sessionId: sessionId!, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.more ? pages.reduce((sum, page) => sum + page.changes.length, 0) : undefined),
    enabled: sessionId !== null,
    retry: false,
    refetchInterval: ({ state }) => {
      const open = state.data?.pages[0]?.open ?? [];
      const running = open.filter(isOnItsWay).length;
      if (running > 0) return running > MANY ? MANY_RUNNING_MS : RUNNING_MS;
      return open.some(({ outcome }) => outcome === 'unknown') ? UNKNOWN_MS : false;
    },
  });
  const rows = query.data?.pages.flatMap(({ changes }) => changes) ?? [];
  // A change that was confirmed between two pages moves the rest by one.
  const changes = [...new Map(rows.map((row) => [row.id, row])).values()];
  const { open = NONE, pushedIds = NO_IDS, returned = NONE_RETURNED } = query.data?.pages[0] ?? {};
  return { ...query, changes, open, pushedIds, returned };
}

const NONE: PushedChange[] = [];
const NO_IDS: string[] = [];
const NONE_RETURNED: { changeId: string; reason: string | null }[] = [];

/** A person confirmed it, and nobody has to do anything now. */
export const isOnItsWay = ({ outcome }: PushedChange) => outcome === 'waiting' || outcome === 'in_progress';

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

/** The place of a change in the account is not kept, so the values say what they are without it. */
const placed = ({ change, currency }: PushedChange): StagedAdChange | null =>
  change && {
    ...change,
    level: 'other',
    adAccountName: null,
    adAccountCurrency: currency,
    targetBudgetType: null,
    campaign: null,
    adGroup: null,
    ad: null,
  };

/** The values without the name of a new object, which the row shows already. */
function withoutOwnName({ creates, diff, targetName }: StagedAdChange): StagedAdChange['diff'] {
  const isOwn = ({ after }: (typeof diff)[number]) => typeof after === 'string' && after.trim() === targetName;
  if (!creates) return diff;
  const named = diff.findIndex((entry) => entry.field === 'name' && isOwn(entry));
  const own = named < 0 ? diff.findIndex((entry) => entry.field.endsWith('.name') && isOwn(entry)) : named;
  return own < 0 ? diff : diff.toSpliced(own, 1);
}

const SIGNS: Record<Exclude<PushedChange['outcome'], 'pushed'>, { label: string; variant: PillVariant }> = {
  waiting: { label: 'Waiting', variant: 'neutral' },
  in_progress: { label: 'In progress', variant: 'info' },
  failed: { label: 'Failed', variant: 'danger' },
  unknown: { label: 'Result unknown', variant: 'warning' },
};

/** What a person has to know or do about a change that is not on the ad network; null while it is on its way. */
const reasonOf = ({ outcome, reason }: PushedChange): string | null => {
  if (outcome === 'failed') return reason ?? 'Check the ad account.';
  return outcome === 'unknown' ? 'Check the ad account.' : null;
};

function Values({ change, leftOut }: { change: StagedAdChange; leftOut: number }) {
  const { fields, ids } = changeFields({
    diff: withoutOwnName(change),
    context: {
      platform: change.platform,
      currency: change.adAccountCurrency,
      creates: change.creates,
      operation: change.request?.operation ?? null,
      keywordWrite: keywordWriteOf(change),
      path: change.request?.path ?? null,
    },
  });
  const own = [{ label: 'Ad account', value: change.adAccountId }, ...(change.targetId ? [{ label: 'ID', value: change.targetId }] : [])];
  return (
    <div className="space-y-2 pb-2 pl-8 pr-1">
      <ChangeFieldList fields={fields} label={change.creates ? 'Values' : 'Changed values'} />
      {leftOut > 0 ? <p className="type-body-14 text-muted-foreground">{plural(leftOut, 'more value')} not kept</p> : null}
      <p className="break-words type-caption text-muted-foreground">
        {[...own, ...ids].map(({ label, value }) => `${label} ${value}`).join(' · ')}
      </p>
    </div>
  );
}

/**
 * What was changed on which object, who confirmed it and when; its old and new values once open. One that did not work says why, folded or
 * not. `onDismiss`: null for a person who may not confirm changes.
 */
function PushedRow({
  row,
  timeZone,
  onDismiss = null,
}: {
  row: PushedChange;
  timeZone: string;
  onDismiss?: ((row: PushedChange) => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const change = placed(row);
  const title = change ? titleOf(change) : 'Ad change';
  const sign = row.outcome === 'pushed' ? null : SIGNS[row.outcome];
  const reason = reasonOf(row);
  const text = (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="min-w-0 break-words type-label-14 text-foreground">{title}</span>
        {sign ? (
          <span className="inline-flex shrink-0 items-center gap-1" role="status">
            {row.outcome === 'in_progress' ? <Spinner className="size-3" /> : null}
            <StatusPill label={sign.label} variant={sign.variant} size="sm" />
          </span>
        ) : null}
      </span>
      {change?.targetName ? <span className="block break-words type-body-14 text-foreground">{change.targetName}</span> : null}
      {change ? null : <span className="block break-words type-caption text-muted-foreground">ID {row.changeId}</span>}
      <span className="block break-words type-caption text-muted-foreground">
        {formatDateTime({ iso: row.at, timeZone, withYear: true })} · {whoIs(row.by)}
      </span>
    </span>
  );
  const after =
    reason || (sign && onDismiss) ? (
      <div className="space-y-1.5 pb-2 pl-8 pr-1">
        {reason ? <p className="break-words type-body-14 text-foreground">{reason}</p> : null}
        {onDismiss && !isOnItsWay(row) ? (
          <Button variant="outline" size="sm" aria-label={`Dismiss ${change?.targetName ?? title}`} onClick={() => onDismiss(row)}>
            Dismiss
          </Button>
        ) : null}
      </div>
    ) : null;
  if (!change)
    return (
      <li>
        <div className="flex items-start gap-1.5 px-1 py-1.5 pl-8">{text}</div>
        {after}
      </li>
    );
  return (
    <li className="@container">
      <Collapsible open={open} onOpenChange={setOpen} className="group">
        <CollapsibleTrigger className="flex w-full min-w-0 items-start gap-1.5 rounded-sm px-1 py-1.5 text-left hover:bg-accent">
          <PlatformTile platform={adNetworkKey(change.platform)} size="sm" className="shrink-0" />
          {text}
          <ChevronDown className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Values change={change} leftOut={row.valuesLeftOut} />
        </CollapsibleContent>
      </Collapsible>
      {after}
    </li>
  );
}

/** The confirmed changes that are not on the ad network, or not yet: they stand under Pending, apart from what waits for a person. */
export function OpenChangesList({ rows, onDismiss }: { rows: PushedChange[]; onDismiss: ((row: PushedChange) => void) | null }) {
  const timeZone = useViewerTimeZone();
  if (rows.length === 0) return null;
  return (
    <ul aria-label="Confirmed ad changes" className="divide-y divide-border">
      {rows.map((row) => (
        <PushedRow key={row.id} row={row} timeZone={timeZone} onDismiss={onDismiss} />
      ))}
    </ul>
  );
}

export function PushedChangesPanel({ pushed }: { pushed: ReturnType<typeof usePushedChanges> }) {
  const timeZone = useViewerTimeZone();
  const { changes, isPending, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = pushed;
  return (
    <div role="tabpanel" aria-label="Pushed" className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1.5">
      {error ? <RetryCallout onRetry={() => void refetch()}>{error.message}</RetryCallout> : null}
      {isPending && !error ? <Skeleton className="h-10 w-full" /> : null}
      {!isPending && !error && changes.length === 0 ? <EmptyState>No pushed ad changes</EmptyState> : null}
      {changes.length > 0 ? (
        <ul aria-label="Pushed ad changes" className="divide-y divide-border">
          {changes.map((row) => (
            <PushedRow key={row.id} row={row} timeZone={timeZone} />
          ))}
        </ul>
      ) : null}
      {hasNextPage ? (
        <Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          Show more
        </Button>
      ) : null}
    </div>
  );
}

/** The knowledge files that were published from this conversation, newest first. */
export function PublishedFilesList({ published }: { published: PublishedFiles[] }) {
  const timeZone = useViewerTimeZone();
  if (published.length === 0) return null;
  return (
    <ul aria-label="Published files" className="divide-y divide-border">
      {published.toReversed().map(({ seq, files, by, at, sha }) => (
        <li key={seq} className="px-1 py-1.5">
          {files.map((path) => (
            <p key={path} className="break-all font-mono text-xs text-foreground">
              {path}
            </p>
          ))}
          <p className="break-words type-caption text-muted-foreground">
            {['Published', sha?.slice(0, 7), formatDateTime({ iso: at, timeZone, withYear: true }), whoIs(by)].filter(Boolean).join(' · ')}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** How the confirmed changes and the published files of this conversation stand, in few words for the bar below `xl`; null for nothing. */
export function pushedWords({
  changes,
  open,
  more,
  files,
}: {
  changes: PushedChange[];
  open: PushedChange[];
  more: boolean;
  files: number;
}): string | null {
  const count = (which: PushedChange['outcome']) => open.filter(({ outcome }) => outcome === which).length;
  const counts: [number, string][] = [
    [count('failed'), 'failed'],
    [count('in_progress'), 'in progress'],
    [count('waiting'), 'waiting'],
    [changes.length, 'pushed'],
    [count('unknown'), 'with an unknown result'],
  ];
  const parts = counts.filter(([some]) => some > 0);
  if (parts.length === 0) return files > 0 ? `${plural(files, 'file')} published` : null;
  return parts
    .map(([some, word], at) => {
      const shown = word === 'pushed' && more ? `${some}+` : String(some);
      return at === 0 ? `${shown} ${some === 1 && shown === '1' ? 'change' : 'changes'} ${word}` : `${shown} ${word}`;
    })
    .join(', ');
}
