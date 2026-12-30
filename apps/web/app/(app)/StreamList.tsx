'use client';

import { useAccess } from './access';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import { useState, type ReactNode } from 'react';
import { ChevronDown, MessageSquareText, RefreshCw, Undo2 } from '@/components/ui/icons';
import { Eraser } from '@/components/shell/madison-icons';
import type { AlertAssessment, FeedItem, Problem, ReviewFeedback, StreamPage } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { Button } from '@/components/ui/button';
import { feedItemAsk, useAskMadison } from './ask-madison';
import { Tag, type Tone } from './tone';
import { comparisonOf, type Comparison } from './comparison';
import { ComparisonBars } from './ComparisonBars';
import { FeedbackButtons, FeedbackNote } from './FeedbackButtons';
import { FilterField, ShowClearedToggle } from './filters';
import { Markdown } from './Markdown';
import { ALL, EmptyState, ErrorBanner, ListPager, type Pager } from './paged-list';
import { ReportCard } from './ReportCard';
import { PlatformLogo } from './platform';
import { revealMotion } from '@/components/ui/motion';
import { useMoment } from './use-moment';

const KIND: Record<FeedItem['kind'], string> = {
  alert: 'Alert',
  brief: 'Daily brief',
  digest: 'Google changes',
  weekly: 'Weekly review',
};
const IMPORTANCE_OPTIONS = [
  { value: ALL, label: 'Any importance' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' },
];

const KIND_OPTIONS = [
  { value: ALL, label: 'Alerts and reports' },
  { value: 'alert', label: 'Alerts' },
  { value: 'brief', label: 'Daily reports' },
  { value: 'weekly', label: 'Weekly reports' },
];

export function FeedFilters({
  kind,
  importance,
  showCleared,
  onKind,
  onImportance,
  onShowCleared,
}: {
  kind: string;
  importance: string;
  showCleared: boolean;
  onKind: (kind: string) => void;
  onImportance: (importance: string) => void;
  onShowCleared: (shown: boolean) => void;
}) {
  return (
    <>
      <FilterField label="Show" value={kind} options={KIND_OPTIONS} onChange={onKind} />
      <FilterField label="Importance" value={importance} options={IMPORTANCE_OPTIONS} onChange={onImportance} />
      <ShowClearedToggle shown={showCleared} onChange={onShowCleared} />
    </>
  );
}

/** A person who only views reads who found it useful and why a review failed. With neither, the card has no foot. */
const hasFoot = (item: FeedItem, canChat: boolean) => canChat || item.feedback !== null || item.review?.status === 'failed';

/**
 * The last line of every card, alerts and reports alike: whether it was useful, having her review an alert again, clearing it away and
 * asking her about it. The reason of a vote is asked for after the vote.
 */
function CardFooter({
  item,
  busy,
  sending,
  reviewSent = false,
  onFeedback,
  onDismiss,
  onReview,
}: {
  item: FeedItem;
  busy: boolean;
  sending: boolean;
  /** The request for a review is on its way. */
  reviewSent?: boolean;
  onFeedback: (feedback: ReviewFeedback, note: string | undefined) => void;
  onDismiss: (dismissed: boolean) => void;
  onReview?: () => void;
}) {
  const askMadison = useAskMadison();
  const { canChat } = useAccess();
  const moment = useMoment();
  const [vote, setVote] = useState<ReviewFeedback | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const cleared = item.dismissedAt !== null;
  const reviewing = reviewSent || item.review?.status === 'running';
  const clearLabel = cleared ? 'Restore' : 'Clear';
  return (
    <div className="space-y-3">
      {canChat ? (
        <div className="flex flex-wrap items-center gap-1">
          <FeedbackButtons
            given={item}
            busy={busy}
            sending={sending}
            onVote={(feedback) => {
              setVote(feedback);
              setNoteOpen(true);
              onFeedback(feedback, item.feedbackNote ?? undefined);
            }}
          />
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {item.review?.status === 'done' && item.review.finishedAt && !reviewing ? (
              <span className="px-2 text-xs text-muted-foreground">Reviewed {moment(item.review.finishedAt, item.platform)}</span>
            ) : null}
            {onReview ? (
              <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={reviewing} onClick={onReview}>
                <RefreshCw className={reviewing ? 'animate-spin' : undefined} aria-hidden /> {reviewing ? 'Reviewing...' : 'Review'}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={busy} onClick={() => onDismiss(!cleared)}>
              {cleared ? <Undo2 aria-hidden /> : <Eraser aria-hidden />} {clearLabel}
            </Button>
            <Button size="sm" variant="outline" className="ml-1" onClick={() => askMadison(feedItemAsk(item))}>
              <MessageSquareText aria-hidden /> Ask Madison
            </Button>
          </div>
        </div>
      ) : null}
      <FeedbackNote
        given={item}
        open={noteOpen}
        busy={busy}
        onOpen={setNoteOpen}
        onSend={(note) => {
          setNoteOpen(false);
          const feedback = vote ?? item.feedback;
          if (feedback) onFeedback(feedback, note);
        }}
      />
      {item.review?.status === 'failed' ? (
        <ErrorBanner message={`Review failed: ${withLocalMoments(item.review.error ?? 'Madison could not review it')}`} />
      ) : null}
    </div>
  );
}

const LONG_BODY = 320;

/** A long write-up opens on its first lines; the rest is one click away. */
function Body({ children }: { children: string }) {
  const [open, setOpen] = useState(false);
  const long = children.length > LONG_BODY;
  return (
    <div>
      <div className={long && !open ? 'line-clamp-3' : undefined}>
        <Markdown className="text-sm text-foreground">{children}</Markdown>
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((shown) => !shown)}
          className="mt-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          {open ? 'Show less' : 'Read more'}
        </button>
      ) : null}
    </div>
  );
}

const IMPORTANCE_TONE: Record<FeedItem['importance'], Tone> = { high: 'danger', normal: 'warning', low: 'neutral' };
const IMPORTANCE_LABEL: Record<FeedItem['importance'], string> = {
  high: 'High',
  normal: 'Normal',
  low: 'Low',
};

type FeedAction = FeedItem['actions'][number];

const sameAction = (action: FeedAction, fix: AlertAssessment['recommendation']) =>
  fix !== null && action.action === fix.action && action.target === fix.target;

/** The card's header already names its campaign, so a target that is just that campaign (maybe with its id) is not repeated. */
const isCampaign = (target: string, campaignName: string | null) =>
  campaignName !== null && (target === campaignName || target.startsWith(`${campaignName} (`));

/** What caused the alert, then the one thing Madison would do and why; the rest of what she wrote waits under Details. */
function Assessment({ assessment, campaignName }: { assessment: AlertAssessment; campaignName: string | null }) {
  const { reason, recommendation } = assessment;
  if (!reason && !recommendation) return null;
  return (
    <div className="max-w-prose space-y-4">
      {reason ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Cause</p>
          <Markdown className="text-base leading-relaxed text-foreground">{reason}</Markdown>
        </div>
      ) : null}
      {recommendation ? (
        <div className="space-y-2 border-l-2 border-foreground pl-4">
          <p className="text-sm text-muted-foreground">Recommendation</p>
          <p className="text-base font-medium text-foreground">
            <span>{recommendation.action}</span>
            {isCampaign(recommendation.target, campaignName) ? null : (
              <span className="font-normal text-muted-foreground"> on {recommendation.target}</span>
            )}
          </p>
          {recommendation.rationale ? <p className="text-sm leading-relaxed text-muted-foreground">{recommendation.rationale}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function ActionList({ actions, label }: { actions: FeedAction[]; label: string }) {
  return (
    <ul className="max-w-prose space-y-2 rounded-md bg-muted/40 px-4 py-3 text-sm leading-relaxed" aria-label={label}>
      {actions.map((action, index) => (
        // Two actions can have the same label.
        <li key={index}>
          <span className="font-medium text-foreground">{action.label}: </span>
          <span className="text-foreground">
            {action.action} ({action.target}).{' '}
          </span>
          <span className="text-muted-foreground">{action.rationale}</span>
        </li>
      ))}
    </ul>
  );
}

/** Madison's longer account, the numbers and any other options, behind one toggle. */
function Details({ explanation, body, otherActions }: { explanation: string | null; body: string; otherActions: FeedAction[] }) {
  const [open, setOpen] = useState(false);
  if (!explanation && !body && otherActions.length === 0) return null;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden /> Details
      </button>
      {open ? (
        <div className={`mt-4 space-y-4 ${revealMotion}`}>
          {explanation ? <p className="max-w-prose text-sm leading-relaxed text-foreground">{explanation}</p> : null}
          {body ? (
            <div className="max-w-prose">
              <Markdown className="text-sm text-foreground">{body}</Markdown>
            </div>
          ) : null}
          {otherActions.length > 0 ? <ActionList actions={otherActions} label="Other options" /> : null}
        </div>
      ) : null}
    </div>
  );
}

function FeedItemCard({
  item,
  comparison,
  busy,
  sending,
  reviewSent,
  onFeedback,
  onDismiss,
  onReview,
  onOpenCampaign,
}: {
  item: FeedItem;
  /** The number that set the alert off beside its usual, while its problem is open. */
  comparison: Comparison | null;
  busy: boolean;
  sending: boolean;
  reviewSent: boolean;
  onFeedback: (feedback: ReviewFeedback, note: string | undefined) => void;
  onDismiss: (dismissed: boolean) => void;
  onReview: () => void;
  onOpenCampaign: (campaignId: string, platform: MadisonPlatform) => void;
}) {
  const { canChat } = useAccess();
  const moment = useMoment();
  const kind = KIND[item.kind];
  const tone = IMPORTANCE_TONE[item.importance];
  const { assessment } = item;
  const isAlert = item.kind === 'alert';
  return (
    <article
      className={`overflow-hidden rounded-lg border border-border bg-card ${item.dismissedAt ? 'opacity-60' : ''}`}
      aria-label={item.title}
    >
      <header className="flex items-center gap-3 px-4 py-3">
        <PlatformLogo platform={item.platform} size="lg" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3 className="text-base font-medium leading-snug text-foreground">{item.title}</h3>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            {item.campaignId ? (
              <>
                <button
                  type="button"
                  className="underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => onOpenCampaign(item.campaignId as string, item.platform)}
                >
                  {item.campaignName ?? `Campaign ${item.campaignId}`}
                </button>
                <span aria-hidden>·</span>
              </>
            ) : null}
            <span>{moment(item.publishedAt, item.platform)}</span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {assessment?.escalated ? <Tag tone="strong">Escalated</Tag> : null}
          {isAlert ? (
            <Tag tone={tone}>
              {IMPORTANCE_LABEL[item.importance]}
              <span className="max-sm:sr-only">&nbsp;importance</span>
            </Tag>
          ) : (
            <Tag tone="neutral">{kind}</Tag>
          )}
        </div>
      </header>
      <div className={`border-t border-border px-4 py-4 ${comparison ? 'grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]' : ''}`}>
        <div className="min-w-0 space-y-4">
          {assessment ? (
            <>
              <Assessment assessment={assessment} campaignName={item.campaignName} />
              <Details
                explanation={assessment.explanation}
                body={assessment.details}
                otherActions={item.actions.filter((action) => !sameAction(action, assessment.recommendation))}
              />
            </>
          ) : (
            <>
              <Body>{item.body}</Body>
              {item.actions.length > 0 ? <ActionList actions={item.actions} label="Proposed actions" /> : null}
            </>
          )}
        </div>
        {comparison ? <ComparisonBars comparison={comparison} tone={tone} /> : null}
      </div>
      {hasFoot(item, canChat) ? (
        <div className="border-t border-border px-4 py-2">
          <CardFooter
            item={item}
            busy={busy}
            sending={sending}
            reviewSent={reviewSent}
            onFeedback={onFeedback}
            onDismiss={onDismiss}
            onReview={isAlert ? onReview : undefined}
          />
        </div>
      ) : null}
    </article>
  );
}

function UsefulnessLine({ usefulness }: { usefulness: NonNullable<StreamPage['usefulness']> }) {
  return (
    <p className="text-xs text-muted-foreground">
      Rated by staff: {usefulness.useful} useful · {usefulness.notUseful} not useful · {usefulness.unrated} not rated yet
    </p>
  );
}

export function StreamList({
  page,
  askedReport = null,
  onAskedShown,
  problems = [],
  pager,
  filtered,
  currency,
  timeZone,
  empty,
  footnote,
  pending,
  reviewing,
  onFeedback,
  onDismiss,
  onReview,
  onOpenCampaign,
}: {
  page: StreamPage;
  /** The write-up of the report that a person asked for: it opens in place of the newest one, and comes into view. */
  askedReport?: string | null;
  onAskedShown?: () => void;
  /** The open problems, for the numbers of the alerts about them. */
  problems?: Problem[];
  pager: Pager;
  filtered: boolean;
  currency: string;
  /** The ad account's zone, for the day that names a report. */
  timeZone: string;
  /** What the list says before Madison has published anything of its kind. */
  empty: ReactNode;
  footnote?: ReactNode;
  /** The item whose feedback is being saved. */
  pending: string | null;
  /** The alert whose review is being requested. */
  reviewing: string | null;
  onFeedback: (itemId: string, feedback: ReviewFeedback, note: string | undefined) => void;
  onDismiss: (itemId: string, dismissed: boolean) => void;
  onReview: (itemId: string) => void;
  onOpenCampaign: (campaignId: string, platform: MadisonPlatform) => void;
}) {
  const { canChat } = useAccess();
  if (page.items.length === 0 && filtered) return <EmptyState>Nothing matches these filters.</EmptyState>;
  if (page.items.length === 0) return <EmptyState>{empty}</EmptyState>;
  const comparisonFor = (item: FeedItem) => {
    const problem = problems.find(({ id }) => item.findingIds.includes(id));
    return problem ? comparisonOf(problem) : null;
  };
  // Only the newest report on the page opens on its own; the rest fold to their header line.
  const firstReport = page.items.findIndex((entry) => entry.type !== 'item');
  return (
    <div className="space-y-(--size-page-gutter)">
      {page.usefulness ? <UsefulnessLine usefulness={page.usefulness} /> : null}
      <div className="space-y-(--size-page-gutter)">
        {page.items.map((entry, index) => {
          if (entry.type === 'item') {
            return (
              <FeedItemCard
                key={entry.id}
                item={entry.item}
                comparison={comparisonFor(entry.item)}
                busy={pending !== null}
                sending={pending === entry.item.id}
                reviewSent={reviewing === entry.item.id}
                onFeedback={(feedback, note) => onFeedback(entry.item.id, feedback, note)}
                onDismiss={(dismissed) => onDismiss(entry.item.id, dismissed)}
                onReview={() => onReview(entry.item.id)}
                onOpenCampaign={onOpenCampaign}
              />
            );
          }
          const { item } = entry.entry;
          const isAsked = askedReport !== null && item?.id === askedReport;
          return (
            <ReportCard
              key={entry.id}
              entry={entry.entry}
              currency={currency}
              timeZone={timeZone}
              defaultOpen={askedReport === null ? index === firstReport : isAsked}
              onShown={isAsked ? onAskedShown : undefined}
              footer={
                item && hasFoot(item, canChat) ? (
                  <CardFooter
                    item={item}
                    busy={pending !== null}
                    sending={pending === item.id}
                    onFeedback={(feedback, note) => onFeedback(item.id, feedback, note)}
                    onDismiss={(dismissed) => onDismiss(item.id, dismissed)}
                  />
                ) : undefined
              }
            />
          );
        })}
      </div>
      <ListPager pager={pager} total={page.total} />
      {footnote ? <p className="pt-2 text-xs text-muted-foreground">{footnote}</p> : null}
    </div>
  );
}
