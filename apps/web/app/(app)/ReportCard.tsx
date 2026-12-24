'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  Coins,
  Eye,
  MessageSquareText,
  MousePointerClick,
  Receipt,
  Target,
  Wallet,
  type LucideIcon,
} from '@/components/ui/icons';
import { Lightbulb } from '@/components/shell/madison-icons';
import type { ReportEntry, ReportItem } from '@madison/core/madison';
import { formatDate, formatDay, formatMoney, formatNumber, sentenceEnum } from '@madison/core/madison/format';
import { shiftDate } from '@madison/core/madison/schedule';
import { reportDateOf } from '@madison/core/madison/report-figures';
import { Markdown } from './Markdown';
import { Button } from '@/components/ui/button';
import { reportAsk, useAskMadison } from './ask-madison';
import { CampaignMetrics } from './ReportCampaignTable';
import { BulletSection, ReportSection } from './ReportSections';
import { PlatformLogo } from './platform';
import { SpendByCampaign } from './SpendByCampaign';
import { Tag } from './tone';
import { revealMotion } from '@/components/ui/motion';

type Writeup = NonNullable<ReportItem['writeup']>;

const PAD = 'px-4';

/** The icon tells the figures apart at a glance; the label says what each is. */
function Tile({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="space-y-1.5 bg-card px-3.5 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-2 text-base font-medium leading-none tabular-nums tracking-tight text-foreground">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {value}
      </dd>
    </div>
  );
}

type Figures = NonNullable<ReportEntry['figures']>;

/** The six figures of every platform, what came in and what it bought first; none is a prediction or one platform's own. */
function Tiles({ figures, currency, wide }: { figures: Figures; currency: string; wide: boolean }) {
  const money = (value: number | null) => (value === null ? 'None' : formatMoney({ value, currency }));
  return (
    <dl
      className={`grid grid-cols-2 gap-px border border-border bg-border ${wide ? 'sm:grid-cols-3 2xl:grid-cols-6' : '@md:grid-cols-3 @3xl:grid-cols-2'}`}
    >
      <Tile icon={Wallet} label="Spend" value={money(figures.spend)} />
      <Tile icon={Target} label="Conversions" value={formatNumber(figures.conversions)} />
      <Tile icon={Receipt} label="CPA" value={money(figures.cpa)} />
      <Tile icon={Coins} label="CPC" value={money(figures.cpc)} />
      <Tile icon={MousePointerClick} label="Clicks" value={formatNumber(figures.clicks)} />
      <Tile icon={Eye} label="Impressions" value={formatNumber(figures.impressions)} />
    </dl>
  );
}

type Narrowed = ReportEntry['campaign'];

const campaignLabel = (campaign: NonNullable<Narrowed>) => campaign.name ?? `Campaign ${campaign.id}`;

/** What a folded report still says on its header line: the money in and what it bought, the same words on every platform. */
function FoldedFigures({ figures, currency }: { figures: ReportEntry['figures']; currency: string }) {
  if (!figures) return null;
  return (
    // On a phone they go under the title, and the arrow stays beside it.
    <span className="text-sm tabular-nums text-muted-foreground max-sm:order-last max-sm:w-full max-sm:pl-10.5">
      {formatMoney({ value: figures.spend, currency })} spend · {formatNumber(figures.conversions)} conversions
      {figures.cpa === null ? null : <> · {formatMoney({ value: figures.cpa, currency })} CPA</>}
    </span>
  );
}

function ReportHeader({
  entry,
  currency,
  timeZone,
  open,
  onToggle,
}: {
  entry: ReportEntry;
  currency: string;
  timeZone: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { report, campaign } = entry;
  const daily = report.kind === 'daily';
  return (
    <header>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`${PAD} flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
      >
        <PlatformLogo platform={entry.platform} size="lg" />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium text-foreground">{daily ? 'Daily' : 'Weekly'} report</h3>
            {campaign ? <Tag tone="neutral">{campaignLabel(campaign)} only</Tag> : null}
          </span>
          <span className="block text-sm text-muted-foreground">
            {reportTitle({ entry, timeZone })} · figures {coveredDays(report)}
          </span>
        </span>
        {open ? null : <FoldedFigures figures={entry.figures} currency={currency} />}
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
    </header>
  );
}

/** Named after the ad account's day on which it was built, the day the date filter goes by for a report; its figures end days earlier, once conversions settle. */
const reportTitle = ({ entry, timeZone }: { entry: ReportEntry; timeZone: string }) => formatDate({ iso: entry.builtAt, timeZone });

const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

/** `7 to 13 Dec`, or `29 Nov to 5 Dec` across a month end. */
export function dayRange(first: string, last: string): string {
  const [from, to] = [first, last].map((day) => DAY_MONTH.formatToParts(new Date(`${day}T00:00:00Z`)));
  const part = (parts: Intl.DateTimeFormatPart[], type: 'day' | 'month') => parts.find((p) => p.type === type)?.value ?? '';
  const sameMonth = part(from, 'month') === part(to, 'month');
  return `${part(from, 'day')}${sameMonth ? '' : ` ${part(from, 'month')}`} to ${part(to, 'day')} ${part(to, 'month')}`;
}

/** The week of figures a report reads, daily and weekly alike: seven days ending on its date. */
function coveredDays(report: ReportEntry['report']): string {
  const last = reportDateOf(report);
  return dayRange(shiftDate(last, -6), last);
}

/** The first thing in the report: what to do, numbered, each with its reason under it. */
function Proposals({ proposals }: { proposals: ReportItem['actions'] }) {
  if (proposals.length === 0) return null;
  return (
    <ReportSection title="Actions">
      <ol className="divide-y divide-border border border-border">
        {proposals.map((proposal, index) => (
          // Two proposals can have the same label.
          <li key={index} className="flex gap-3 px-4 py-3">
            <span aria-hidden className="w-3 shrink-0 text-sm tabular-nums text-muted-foreground">
              {index + 1}
            </span>
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-foreground">{proposal.action}</p>
              <p className="text-xs text-muted-foreground">
                <span>{proposal.label}</span> · <span>{proposal.target}</span>
              </p>
              <p className="text-sm leading-relaxed text-muted-foreground">{proposal.rationale}</p>
            </div>
          </li>
        ))}
      </ol>
    </ReportSection>
  );
}

/** A report says its few most important points; the rest wait with the notes. */
const NOTICING_SHOWN = 4;

function Watchlist({ watchlist }: { watchlist: Writeup['watchlist'] }) {
  if (watchlist.length === 0) return null;
  return (
    <ReportSection title="Watchlist">
      <ul className="divide-y divide-border border-y border-border">
        {watchlist.map((watch) => (
          <li key={`${watch.campaignId}:${watch.concern}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-3 text-sm">
            <Tag tone={watch.level === 'act' ? 'strong' : 'neutral'}>{watch.level === 'act' ? 'Act' : 'Watch'}</Tag>
            <span className="text-xs text-muted-foreground">{sentenceEnum(watch.concern)}</span>
            <span className="text-foreground">{watch.reason}</span>
            <span className="text-xs text-muted-foreground">since {formatDay(watch.since)}</span>
          </li>
        ))}
      </ul>
    </ReportSection>
  );
}

/** The background of a read (notes, the watchlist, what changed) waits one click away, so the report stays on what to act on; with nothing to act on above, it shows in place. */
function MoreFromMadison({ count, foldable, children }: { count: number; foldable: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  if (!foldable) return <>{children}</>;
  return (
    <div className="space-y-5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
        {open ? 'Show less' : `Notes, watchlist and changes (${count})`}
      </button>
      {open ? <div className={`space-y-5 ${revealMotion}`}>{children}</div> : null}
    </div>
  );
}

function MadisonRead({ item, campaign, numbers }: { item: ReportItem; campaign: Narrowed; numbers: ReactNode }) {
  const { writeup } = item;
  return (
    <section aria-label="From Madison" className={`@container ${PAD} border-t border-border py-4`}>
      <div className={numbers ? 'grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_20rem]' : undefined}>
        {/* The title is in the column of the text, so the figures beside it start at the top of the report too. */}
        <div className="min-w-0 space-y-4">
          <h4 className="max-w-prose text-xl font-medium leading-snug tracking-tight text-foreground">
            {campaign ? `On ${campaignLabel(campaign)}` : item.title}
          </h4>
          <div className="space-y-6">
            {writeup ? (
              <>
                {campaign
                  ? writeup.campaigns.map((read) => (
                      <p key={read.campaignId} className="max-w-prose text-sm leading-relaxed text-foreground">
                        {read.read}
                      </p>
                    ))
                  : null}
                <Proposals proposals={item.actions} />
                <BulletSection title="Worth noticing" items={writeup.noticing.slice(0, NOTICING_SHOWN)} />
                <MoreFromMadison
                  count={
                    writeup.noticing.slice(NOTICING_SHOWN).length + writeup.fyi.length + writeup.watchlist.length + writeup.changes.length
                  }
                  foldable={writeup.noticing.length + item.actions.length > 0}
                >
                  <BulletSection title="Also worth noticing" items={writeup.noticing.slice(NOTICING_SHOWN)} />
                  <BulletSection title="For your information" items={writeup.fyi} />
                  <Watchlist watchlist={writeup.watchlist} />
                  <BulletSection title="What changed" items={writeup.changes} />
                </MoreFromMadison>
              </>
            ) : (
              <div className="max-w-prose">
                <Markdown className="text-sm leading-relaxed text-foreground">{item.body}</Markdown>
              </div>
            )}
          </div>
        </div>
        {numbers}
      </div>
    </section>
  );
}

/** Said where her write-up would be while she writes it, so the report does not look like one she had nothing to say on. */
function NoRead({ entry, timeZone }: { entry: ReportEntry; timeZone: string }) {
  const askMadison = useAskMadison();
  return (
    <section
      aria-label="From Madison"
      className={`${PAD} flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border py-4`}
    >
      <div className="min-w-0 space-y-1">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Lightbulb className="h-4 w-4 text-muted-foreground" aria-hidden />
          Madison&apos;s read
        </p>
        <p className="text-sm text-muted-foreground">Madison is still writing about this report.</p>
      </div>
      <Button size="sm" variant="outline" onClick={() => askMadison(reportAsk({ entry, timeZone }))}>
        <MessageSquareText className="h-3.5 w-3.5" aria-hidden /> Ask Madison
      </Button>
    </section>
  );
}

/**
 * What to do is on the left and the numbers on the right. `footer` closes the card: rating it, asking her about it and clearing it.
 * Narrowed to a campaign, the figures are its own, so the campaigns go.
 * Folded, only the header line shows, with the spend, conversions and CPA on it.
 */
export function ReportCard({
  entry,
  timeZone,
  footer,
  defaultOpen = true,
  onShown,
  ...page
}: {
  entry: ReportEntry;
  currency: string;
  timeZone: string;
  footer?: ReactNode;
  defaultOpen?: boolean;
  /** A person asked for this report: it comes into view, and says so once. */
  onShown?: () => void;
}) {
  const { item, figures, writeUp, campaign } = entry;
  const currency = entry.currency || page.currency;
  const [open, setOpen] = useState(defaultOpen);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!onShown) return;
    card.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    onShown();
  }, [onShown]);
  if (!open) {
    return (
      <article ref={card} className="scroll-mt-20 overflow-hidden rounded-lg border border-border bg-card">
        <ReportHeader entry={entry} currency={currency} timeZone={timeZone} open={false} onToggle={() => setOpen(true)} />
      </article>
    );
  }
  const numbers = figures ? (
    <div className="min-w-0 space-y-5">
      <Tiles figures={figures} currency={currency} wide={!item} />
      {campaign ? null : <SpendByCampaign reportId={entry.id} currency={currency} />}
    </div>
  ) : null;
  return (
    <article ref={card} className="scroll-mt-20 overflow-hidden rounded-lg border border-border bg-card">
      <ReportHeader entry={entry} currency={currency} timeZone={timeZone} open onToggle={() => setOpen(false)} />
      <div className={revealMotion}>
        {item ? (
          <MadisonRead item={item} campaign={campaign} numbers={numbers} />
        ) : (
          <>
            {writeUp === 'waiting' ? <NoRead entry={entry} timeZone={timeZone} /> : null}
            {numbers ? <div className={`${PAD} border-t border-border py-4`}>{numbers}</div> : null}
          </>
        )}
        {campaign ? null : <CampaignMetrics reportId={entry.id} currency={currency} writeup={item?.writeup ?? null} />}
        {footer ? <div className={`${PAD} border-t border-border py-2`}>{footer}</div> : null}
      </div>
    </article>
  );
}
