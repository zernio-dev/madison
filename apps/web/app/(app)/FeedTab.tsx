'use client';

import { useAccess } from './access';
import { mediumControlsInRow } from '@/components/ui/button';
import type { CheckKey, FeedResponse, StreamPage } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { clearAllAction, FilterButton, ListActions } from './filters';
import { CARD_BESIDE_LIST, LIST_BESIDE_CARD } from './list-table';
import { ALL, ErrorBanner, isNarrowed, ListSkeleton, usePagedList } from './paged-list';
import { ProblemsByCheck } from './ProblemsByCheck';
import { DaysFilter, ScopeFields, type Scope } from './ScopeFilters';
import { FeedFilters, StreamList } from './StreamList';
import { useOpenProblems } from './use-open-problems';
import { clearableIds, pollWhileReviewing, useStreamActions } from './use-stream-actions';

export interface FeedState extends Scope {
  /** `ALL` for alerts and reports together, or one of `alert`, `brief` (daily report) and `weekly`. */
  kind: string;
  importance: string;
  /** `'true'` lists the cleared alerts too; `ALL` leaves them out, as the API does. */
  showCleared: string;
}

/** Madison publishes a few things a day, so the feed opens on a month of them. */
const FEED_DEFAULT_DAYS = '30';
export const DEFAULT_FEED: FeedState = { days: FEED_DEFAULT_DAYS, campaignId: ALL, kind: ALL, importance: ALL, showCleared: ALL };
const DEFAULT_FILTERS = { days: FEED_DEFAULT_DAYS };
const PER_PAGE = 20;
const FEED_KINDS = 'alert,brief,weekly';

/** What Madison published, newest first: her alerts, each with her reason and a place to rate it, and her daily and weekly reports. */
export function FeedTab({
  data,
  state,
  askedReport = null,
  onAskedShown,
  onChange,
  onOpenCampaign,
  onCheck,
}: {
  data: FeedResponse;
  state: FeedState;
  /** The write-up of the report to open, in place of the newest one. */
  askedReport?: string | null;
  onAskedShown?: () => void;
  onChange: (patch: Partial<FeedState>) => void;
  onOpenCampaign: (campaignId: string, platform: MadisonPlatform) => void;
  /** Lists the open problems of a check in the Signals tab. */
  onCheck: (checkKey: CheckKey) => void;
}) {
  const filters = {
    days: state.days,
    campaignId: state.campaignId,
    kind: state.kind === ALL ? FEED_KINDS : state.kind,
    importance: state.importance,
    showCleared: state.showCleared,
  };
  const stream = usePagedList<StreamPage>({ list: 'stream', filters, limit: PER_PAGE, pollEvery: pollWhileReviewing });
  const problems = useOpenProblems();
  const actions = useStreamActions();
  const { canChat } = useAccess();
  const live = problems.data?.matching ?? [];
  const clearable = clearableIds(stream.data);
  return (
    <div className="space-y-(--size-page-gutter)">
      <div className={`flex flex-wrap items-center justify-between gap-2 ${mediumControlsInRow}`}>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
          <DaysFilter value={state.days} defaultDays={FEED_DEFAULT_DAYS} onChange={(days) => onChange({ days })} />
          <FilterButton
            count={[state.campaignId, state.kind, state.importance, state.showCleared].filter((value) => value !== ALL).length}
            onReset={() => onChange({ ...DEFAULT_FEED, days: state.days })}
          >
            <ScopeFields scopes={data.scopes} value={state} onChange={onChange} />
            <FeedFilters
              kind={state.kind}
              importance={state.importance}
              showCleared={state.showCleared !== ALL}
              onKind={(kind) => onChange({ kind })}
              onImportance={(importance) => onChange({ importance })}
              onShowCleared={(shown) => onChange({ showCleared: shown ? 'true' : ALL })}
            />
          </FilterButton>
        </div>
        {canChat ? (
          <ListActions actions={[clearAllAction({ count: clearable.length, onClear: () => actions.onClearAll(clearable) })]} />
        ) : null}
      </div>
      {stream.error ? <ErrorBanner message={stream.error.message} /> : null}
      <div className={live.length > 0 ? LIST_BESIDE_CARD : undefined}>
        <ProblemsByCheck live={live} checks={data.status.checks} onCheck={onCheck} className={CARD_BESIDE_LIST} />
        {stream.data ? (
          <StreamList
            page={stream.data}
            askedReport={askedReport}
            onAskedShown={onAskedShown}
            problems={problems.data?.items}
            pager={stream.pager}
            filtered={isNarrowed(filters, { ...DEFAULT_FILTERS, kind: FEED_KINDS })}
            currency={data.currency}
            timeZone={data.timeZone}
            empty="Nothing published yet."
            pending={actions.pending}
            reviewing={actions.reviewing}
            onReview={actions.onReview}
            onFeedback={actions.onFeedback}
            onDismiss={actions.onDismiss}
            onOpenCampaign={onOpenCampaign}
          />
        ) : stream.isPending ? (
          <ListSkeleton shape="cards" />
        ) : null}
      </div>
    </div>
  );
}
