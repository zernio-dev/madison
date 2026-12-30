'use client';

import { useAccess } from './access';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareText, KeyRound, Megaphone, Search } from '@/components/ui/icons';
import { LoaderCircle } from '@/components/shell/madison-icons';
import type {
  AuditAction,
  AuditItemKind,
  CheckKey,
  FeedResponse,
  KeywordAuditCampaign,
  KeywordAuditItem,
  KeywordAuditsPage,
  KeywordAuditState,
  KeywordAuditSummary,
  KeywordItemsPage,
  SearchIntent,
} from '@madison/core/madison';
import { CLASSIFIER_MIN_CONFIDENCE } from '@madison/core/classifier/worker-safe';
import { formatDay, formatMoney, formatNumber, humanizeEnum, matchSourceLabel } from '@madison/core/madison/format';
import { Badge, type BadgeProps } from '@/components/ui/badge';
import { Button, mediumControlsInRow } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterDropdown, type FilterOption } from '@/components/ui/filter-dropdown';
import { Skeleton } from '@/components/ui/skeleton';
import { SubNav, type SubNavItem } from '@/components/ui/sub-nav';
import { Tooltip } from '@/components/ui/tooltip';
import { countedLength } from '@/components/ads/copy/ad-copy';
import { keywordAsk, useAskMadison } from './ask-madison';
import { FilterButton, FilterField } from './filters';
import { ScopeFields } from './ScopeFilters';
import { Markdown } from './Markdown';
import { LIST_TABLE } from './list-table';
import { NoModelGiven, useModelNeed } from './model-provider/model-need';
import { ALL, EmptyState, ErrorBanner, getJson, ListPager, MADISON_QUERY_KEY, POLLING, postJson, usePagedList } from './paged-list';
import { useMoment } from './use-moment';

export interface KeywordsState {
  /** `ALL` is the latest audit. */
  auditId: string;
  kind: AuditItemKind;
  campaignId: string;
  matchSource: string;
  verdict: string;
  signal: string;
}

/** What the tab reads off the feed: the account's clock and currency, the campaign names and the check labels. */
export type KeywordsFeed = Pick<FeedResponse, 'currency' | 'scopes'> & { status: Pick<FeedResponse['status'], 'checks'> };

export const DEFAULT_KEYWORDS: KeywordsState = {
  auditId: ALL,
  kind: 'search-term',
  campaignId: ALL,
  matchSource: ALL,
  verdict: ALL,
  signal: ALL,
};

export const AUDITS_KEY = [...MADISON_QUERY_KEY, 'keyword-audits'];
const AUDITS_SHOWN = 12;
const ITEMS_PER_PAGE = 50;
const BADGE = 'px-2 py-0 text-2xs font-medium uppercase';
const NUMBER = 'tabular-nums';
const ITEM_KINDS: SubNavItem<AuditItemKind>[] = [
  { value: 'search-term', label: 'Search terms' },
  { value: 'keyword', label: 'Keywords we bid on' },
];

type Variant = NonNullable<BadgeProps['variant']>;

const VERDICT: Record<string, { label: string; variant: Variant }> = {
  mistake: { label: 'Mistake', variant: 'destructive' },
  watch: { label: 'Watch', variant: 'warning' },
  fine: { label: 'Fine', variant: 'success' },
};

const ACTION_LABELS: Record<AuditAction['type'], string> = {
  'pause-keyword': 'Pause keyword',
  'remove-keyword': 'Remove keyword',
  'narrow-match-type': 'Narrow match type',
  'negative-exact': 'Exact negative',
  'negative-phrase': 'Phrase negative',
  'url-exclusion': 'Exclude URL',
  'disable-stm': 'Disable search term matching',
  'add-keyword': 'Add as keyword',
  none: 'Nothing',
};

const VERDICT_OPTIONS: FilterOption[] = [
  { value: ALL, label: 'All verdicts' },
  { value: 'mistake', label: 'Mistakes' },
  { value: 'watch', label: 'Watch' },
  { value: 'fine', label: 'Fine' },
  { value: 'unreviewed', label: 'Not reviewed' },
];

const AUDIT_CHECKS: CheckKey[] = ['search-term-waste', 'keyword-waste', 'negative-conflict', 'off-brand', 'term-cpc-outlier'];

const money = (value: number | null, currency: string) => (value === null ? '–' : formatMoney({ value, currency }));
const shortSource = (matchSource: string | null) => (matchSource ? matchSourceLabel(matchSource).replace('your keywords', 'Keyword') : '–');

/** Where Madison's review of the audit stands, and the button to ask for one: no badge, one line and one button. */
function ReviewControl({ audit, pending, onReview }: { audit: KeywordAuditSummary; pending: boolean; onReview: (() => void) | null }) {
  const moment = useMoment();
  if (audit.state === 'waiting' || pending) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden /> Madison is reviewing this audit
      </span>
    );
  }
  const status: Record<Exclude<KeywordAuditState, 'waiting'>, ReactNode> = {
    reviewed: audit.reviewedAt ? (
      <span className="text-xs text-muted-foreground">Reviewed {moment(audit.reviewedAt, 'google')}</span>
    ) : null,
    // The reason stands under the row, as text.
    failed: null,
    'not-asked': null,
  };
  const label: Record<Exclude<KeywordAuditState, 'waiting'>, string> = {
    reviewed: 'Review again',
    failed: 'Try again',
    'not-asked': 'Ask Madison to review',
  };
  return (
    <div className="flex items-center gap-3">
      {status[audit.state]}
      {onReview ? (
        <Button variant="outline" size="sm" onClick={onReview}>
          {label[audit.state]}
        </Button>
      ) : null}
    </div>
  );
}

/** Madison's write-up of the audit; the numbers are in the campaigns table below. Nothing until she wrote one. */
function MadisonSummary({ audit, currency }: { audit: KeywordAuditSummary; currency: string }) {
  if (!audit.summary) return null;
  return (
    <section className="rounded-md border border-border bg-card px-4 py-3 shadow-xs" aria-label="Madison's review">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">Madison&apos;s review</h3>
        <span className={`text-xs text-muted-foreground ${NUMBER}`}>
          {formatNumber(audit.mistakes)} mistakes{audit.lostAmount ? `, ${money(audit.lostAmount, currency)} lost` : ''}
        </span>
      </div>
      <Markdown className="text-sm">{audit.summary}</Markdown>
    </section>
  );
}

/** One figure per cell: the CPAs have their own columns. */
function campaignColumns({ currency }: { currency: string }): DataTableColumn<KeywordAuditCampaign>[] {
  return [
    { id: 'campaign', header: 'Campaign', cell: (row) => <span className="font-medium">{row.campaignName ?? row.campaignId}</span> },
    {
      id: 'keywords',
      header: 'Keywords',
      align: 'right',
      className: NUMBER,
      hideBelow: 'md',
      cell: (row) => formatNumber(row.keywords.count),
    },
    {
      id: 'flagged',
      header: 'Flagged',
      align: 'right',
      className: NUMBER,
      hideBelow: 'md',
      cell: (row) => (row.keywords.flagged > 0 ? <span className="text-foreground">{formatNumber(row.keywords.flagged)}</span> : '–'),
    },
    {
      id: 'kwSpend',
      header: 'Keyword spend',
      align: 'right',
      className: NUMBER,
      hideBelow: 'lg',
      cell: (row) => money(row.keyword.spend, currency),
    },
    {
      id: 'kwCpa',
      header: 'Keyword CPA',
      align: 'right',
      className: NUMBER,
      hideBelow: 'xl',
      cell: (row) => money(row.keyword.cpa, currency),
    },
    {
      id: 'aiShare',
      header: 'AI share',
      align: 'right',
      className: NUMBER,
      hideBelow: 'md',
      cell: (row) => (row.aiShare === null ? '–' : `${Math.round(row.aiShare * 100)}%`),
    },
  ];
}

function describeAction(action: AuditAction | null): string | null {
  if (!action) return null;
  return `${ACTION_LABELS[action.type] ?? action.type} (${action.level}): ${action.target}`;
}

/** The classifier's read of what the searcher wants; below the confidence floor it reads as unsure. */
function IntentBadge({ intent }: { intent: SearchIntent | null }) {
  if (!intent) return <span className="text-muted-foreground">–</span>;
  const detail = `${intent.label}, ${Math.round(intent.confidence * 100)}% sure`;
  if (intent.confidence < CLASSIFIER_MIN_CONFIDENCE) {
    return (
      <Tooltip content={detail}>
        <span className="text-xs text-muted-foreground">Unsure</span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={detail}>
      <Badge variant={intent.offIntent ? 'warning' : 'neutral'} className={BADGE} aria-label={detail}>
        {intent.label}
      </Badge>
    </Tooltip>
  );
}

/** The headlines Google showed for a search term, one per line with its length against Google's 30. */
function ShownHeadlines({ headlines }: { headlines: string[] }) {
  return (
    <span className="block space-y-0.5">
      <span className="block font-medium">Headlines shown</span>
      {headlines.map((headline, index) => {
        const length = countedLength({ text: headline, platform: 'google' });
        return (
          <span key={`${index}:${headline}`} className="flex items-baseline justify-between gap-3">
            <span>{headline}</span>
            <span className="shrink-0 tabular-nums opacity-70">{length}/30</span>
          </span>
        );
      })}
    </span>
  );
}

/** One line per row: the ad group, the headlines shown and Madison's fix live in tooltips; the campaign column goes once a campaign is picked. */
function itemColumns({
  kind,
  currency,
  checkLabels,
  campaignPicked,
  onAsk,
}: {
  kind: AuditItemKind;
  currency: string;
  checkLabels: Map<string, string>;
  campaignPicked: boolean;
  /** Null for a person who only views. */
  onAsk: ((item: KeywordAuditItem) => void) | null;
}): DataTableColumn<KeywordAuditItem>[] {
  const text: DataTableColumn<KeywordAuditItem> = {
    id: 'text',
    header: kind === 'keyword' ? 'Keyword' : 'Search term',
    cell: (row) => {
      const label = <span className="font-medium">{row.text}</span>;
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          {row.headlines[0] ? (
            <Tooltip className="max-w-sm" content={<ShownHeadlines headlines={row.headlines} />}>
              {label}
            </Tooltip>
          ) : (
            label
          )}
          {row.negated || row.termStatus === 'EXCLUDED' || row.termStatus === 'ADDED_EXCLUDED' ? (
            <Badge variant="neutral" className={BADGE}>
              excluded
            </Badge>
          ) : null}
          {row.termStatus === 'ADDED' ? (
            <Badge variant="neutral" className={BADGE}>
              keyword
            </Badge>
          ) : null}
        </div>
      );
    },
  };
  const campaign: DataTableColumn<KeywordAuditItem> = {
    id: 'campaign',
    header: 'Campaign',
    hideBelow: 'md',
    cell: (row) => (
      <Tooltip content={row.adGroupName ? `Ad group: ${row.adGroupName}` : null}>
        <span className="block max-w-[14rem] truncate">{row.campaignName ?? row.campaignId}</span>
      </Tooltip>
    ),
  };
  const how: DataTableColumn<KeywordAuditItem>[] =
    kind === 'keyword'
      ? [
          { id: 'matchType', header: 'Match', hideBelow: 'md', cell: (row) => (row.matchType ? humanizeEnum(row.matchType) : '–') },
          {
            id: 'qualityScore',
            header: 'QS',
            align: 'right',
            className: NUMBER,
            hideBelow: 'lg',
            cell: (row) => (row.qualityScore === null ? '–' : row.qualityScore),
          },
        ]
      : [
          {
            id: 'source',
            header: 'Source',
            hideBelow: 'md',
            cell: (row) => (
              <Badge variant={row.matchSource?.startsWith('AI_MAX') ? 'info' : 'neutral'} className={BADGE}>
                {shortSource(row.matchSource)}
              </Badge>
            ),
          },
        ];
  const numbers: DataTableColumn<KeywordAuditItem>[] = [
    { id: 'clicks', header: 'Clicks', align: 'right', className: NUMBER, cell: (row) => formatNumber(row.clicks) },
    { id: 'spend', header: 'Spend', align: 'right', className: NUMBER, cell: (row) => money(row.spend, currency) },
    { id: 'cpc', header: 'CPC', align: 'right', className: NUMBER, hideBelow: 'lg', cell: (row) => money(row.cpc, currency) },
    {
      id: 'conversions',
      header: 'Conv.',
      align: 'right',
      className: NUMBER,
      hideBelow: 'md',
      cell: (row) => formatNumber(row.conversions),
    },
  ];
  const signals: DataTableColumn<KeywordAuditItem> = {
    id: 'signals',
    header: 'Signals',
    hideBelow: 'lg',
    cell: (row) => (
      <div className="flex flex-wrap gap-1">
        {row.signals.map((signal) => (
          <Badge key={signal} variant="warning" className={BADGE}>
            {checkLabels.get(signal) ?? signal}
          </Badge>
        ))}
      </div>
    ),
  };
  const verdictColumn: DataTableColumn<KeywordAuditItem> = {
    id: 'verdict',
    header: 'Verdict',
    hideBelow: 'sm',
    cell: (row) => {
      if (!row.verdict) return <span className="text-muted-foreground">–</span>;
      const verdict = VERDICT[row.verdict] ?? { label: row.verdict, variant: 'neutral' as Variant };
      const by = row.verdictSource === 'classifier' ? 'the classifier' : 'Madison';
      const detail = [`By ${by}`, row.reason, describeAction(row.action), row.lostAmount ? `Lost ${money(row.lostAmount, currency)}` : null]
        .filter(Boolean)
        .join(' · ');
      return (
        <Tooltip className="max-w-sm" content={detail || null}>
          <Badge variant={verdict.variant} className={BADGE} aria-label={detail ? `${verdict.label}: ${detail}` : verdict.label}>
            {verdict.label}
          </Badge>
        </Tooltip>
      );
    },
  };
  const intent: DataTableColumn<KeywordAuditItem> = {
    id: 'intent',
    header: 'Intent',
    hideBelow: 'md',
    cell: (row) => <IntentBadge intent={row.intent} />,
  };
  const ask: DataTableColumn<KeywordAuditItem> | null = onAsk && {
    id: 'ask',
    header: '',
    interactive: true,
    className: 'w-10',
    cell: (row) => (
      <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label={`Ask Madison about ${row.text}`} onClick={() => onAsk(row)}>
        <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
      </Button>
    ),
  };
  return [text, ...(campaignPicked ? [] : [campaign]), ...how, ...numbers, signals, intent, verdictColumn, ...(ask ? [ask] : [])];
}

function mobileDetail({ item, currency }: { item: KeywordAuditItem; currency: string }): string {
  const parts = [
    item.campaignName ?? item.campaignId,
    item.kind === 'keyword' ? (item.matchType ? humanizeEnum(item.matchType) : null) : shortSource(item.matchSource),
    `${item.conversions} conv.`,
  ];
  if (item.verdict && item.lostAmount) parts.push(`lost ${money(item.lostAmount, currency)}`);
  return parts.filter(Boolean).join(' · ');
}

function ItemFilters({
  state,
  data,
  onChange,
}: {
  state: KeywordsState;
  data: KeywordsFeed;
  onChange: (patch: Partial<KeywordsState>) => void;
}) {
  const signalOptions: FilterOption[] = [
    { value: ALL, label: 'All signals' },
    ...data.status.checks.filter((check) => AUDIT_CHECKS.includes(check.key)).map((check) => ({ value: check.key, label: check.label })),
  ];
  return (
    <FilterButton
      count={[state.campaignId, state.verdict, state.signal].filter((value) => value !== ALL).length}
      onReset={() => onChange({ campaignId: ALL, verdict: ALL, signal: ALL })}
    >
      <ScopeFields scopes={data.scopes} value={state} onChange={({ campaignId = ALL }) => onChange({ campaignId })} />
      <FilterField label="Verdict" value={state.verdict} options={VERDICT_OPTIONS} onChange={(verdict) => onChange({ verdict })} />
      <FilterField label="Signal" value={state.signal} options={signalOptions} onChange={(signal) => onChange({ signal })} />
    </FilterButton>
  );
}

/** The latest keyword audit: what we bid on and what Google matched, what the checks flagged and what Madison made of it. */
export function KeywordsTab({
  data,
  state,
  onChange,
  onOpenCampaign,
}: {
  data: KeywordsFeed;
  state: KeywordsState;
  onChange: (patch: Partial<KeywordsState>) => void;
  onOpenCampaign: (campaignId: string) => void;
}) {
  const askMadison = useAskMadison();
  const { canChat } = useAccess();
  const { withModel } = useModelNeed();
  const queryClient = useQueryClient();
  const review = useMutation({
    mutationFn: (auditId: string) => withModel(() => postJson(`/api/keyword-audits/${auditId}/review`, {})),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AUDITS_KEY }),
  });
  const audits = useQuery({
    queryKey: AUDITS_KEY,
    queryFn: () => getJson<KeywordAuditsPage>(`/api/keyword-audits?limit=${AUDITS_SHOWN}`),
    ...POLLING,
  });
  const audit = audits.data?.items.find((candidate) => candidate.id === state.auditId) ?? audits.data?.items[0] ?? null;
  const itemFilters = {
    auditId: audit?.id ?? '',
    kind: state.kind,
    campaignId: state.campaignId,
    matchSource: state.kind === 'search-term' ? state.matchSource : ALL,
    verdict: state.verdict,
    signal: state.signal,
  };
  const items = usePagedList<KeywordItemsPage>({
    list: 'keyword-items',
    filters: itemFilters,
    limit: ITEMS_PER_PAGE,
    enabled: audit !== null,
  });
  const narrowed = [state.campaignId, state.verdict, state.signal, state.kind === 'search-term' ? state.matchSource : ALL].some(
    (value) => value !== ALL,
  );
  const checkLabels = new Map(data.status.checks.map((check) => [check.key, check.label]));
  const error = audits.error ?? items.error ?? (review.error instanceof NoModelGiven ? null : review.error);

  if (audits.isPending) return <Skeleton className="h-64 w-full rounded-sm" />;
  if (!audit) {
    return (
      <div className="space-y-(--size-page-gutter)">
        {error ? <ErrorBanner message={error.message} /> : null}
        <EmptyState>No keyword audit yet. The weekly run builds one.</EmptyState>
      </div>
    );
  }
  const auditOptions: FilterOption[] = (audits.data?.items ?? []).map((candidate) => ({
    value: candidate.id,
    label: `${formatDay(candidate.fromDate)} to ${formatDay(candidate.toDate)}`,
  }));
  return (
    <div className="space-y-(--size-page-gutter)">
      <div className={`flex flex-wrap items-center justify-between gap-2 ${mediumControlsInRow}`}>
        <FilterDropdown value={audit.id} onChange={(auditId) => onChange({ auditId })} options={auditOptions} align="start" />
        <ReviewControl audit={audit} pending={review.isPending} onReview={canChat ? () => review.mutate(audit.id) : null} />
      </div>
      {error ? <ErrorBanner message={error.message} /> : null}
      {audit.state === 'failed' && !review.isPending ? (
        <ErrorBanner message={`Madison's review failed: ${withLocalMoments(audit.job?.error ?? 'No reason was recorded.')}`} />
      ) : null}
      <MadisonSummary audit={audit} currency={data.currency} />
      <section aria-label="Campaigns">
        <DataTable
          columns={campaignColumns({ currency: data.currency })}
          rows={audit.campaigns}
          rowKey={(row) => row.campaignId}
          onRowClick={(row) => onOpenCampaign(row.campaignId)}
          empty={{ icon: Megaphone, title: 'No search campaign spent in this window.' }}
          className={LIST_TABLE}
        />
      </section>
      <section className="space-y-(--size-page-gutter)" aria-label="Keywords and search terms">
        <div className={`flex flex-wrap items-center justify-between gap-2 ${mediumControlsInRow}`}>
          <SubNav
            variant="pill"
            size="sm"
            items={ITEM_KINDS}
            value={state.kind}
            onChange={(kind) => onChange({ kind, matchSource: ALL })}
          />
          <ItemFilters state={state} data={data} onChange={onChange} />
        </div>
        <DataTable
          columns={itemColumns({
            kind: state.kind,
            currency: data.currency,
            checkLabels,
            campaignPicked: state.campaignId !== ALL,
            onAsk: canChat ? (item) => askMadison(keywordAsk(item)) : null,
          })}
          rows={items.data?.items ?? []}
          rowKey={(row) => row.id}
          mobileDetail={(row) => mobileDetail({ item: row, currency: data.currency })}
          loading={items.isPending}
          skeletonRows={8}
          empty={{
            icon: state.kind === 'keyword' ? KeyRound : Search,
            title: narrowed
              ? 'Nothing matches these filters.'
              : state.kind === 'keyword'
                ? 'No enabled keywords in this audit.'
                : 'No search terms worth a look in this window.',
          }}
          className={LIST_TABLE}
        />
        {items.data ? <ListPager pager={items.pager} total={items.data.total} /> : null}
      </section>
    </div>
  );
}
