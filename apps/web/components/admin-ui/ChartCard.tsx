'use client';

import { ReactNode, type JSX } from 'react';

import { cn } from '@/libs/design-system';

import { InfoTip } from './InfoTip';

/**
 * A figure read with its change and its chart, in one panel: the label on top, the headline value with
 * its delta beside it and the previous value under it, then the chart filling the rest of the panel.
 */
export function ChartCard({
  label,
  value,
  info,
  deltaPct,
  deltaAbs,
  deltaLowerIsBetter,
  deltaNeutral,
  caption,
  previousValue,
  previousLabel,
  children,
  className,
  headerAction,
  badge,
}: {
  label: string;
  /** Omit to render the panel with no headline number (label, caption and chart only). */
  value?: string;
  /** Shown behind an "i" icon beside the label. */
  info?: string;
  /** Period-over-period delta percent (e.g. -4.2 for -4.2%), coloured by whether the move is good. */
  deltaPct?: number;
  /** The same change as a signed amount ("+$1.2k", "+38"), shown before the percent: "+$1.2k (+2.4%)". */
  deltaAbs?: string;
  /** For cost-style metrics (CPA, churn) where a rise is bad: inverts the delta's colours. */
  deltaLowerIsBetter?: boolean;
  /** For context-only metrics (e.g. ad spend) where up/down is neither automatically good nor bad. */
  deltaNeutral?: boolean;
  /** The same metric at the end of the comparison window, under the headline with `previousLabel` ("previous month"). */
  previousValue?: string;
  previousLabel?: string;
  /** Always visible under the header (e.g. a per-platform legend); `info` is the hover text. */
  caption?: ReactNode;
  children: ReactNode;
  className?: string;
  /** A control at the top right of the header (e.g. an expand button). */
  headerAction?: ReactNode;
  /** A chip beside the label, e.g. to say a dashboard-wide filter does not apply to this panel. */
  badge?: ReactNode;
}): JSX.Element {
  const hasDelta = typeof deltaPct === 'number' && Number.isFinite(deltaPct);
  const deltaIsGood = hasDelta && (deltaLowerIsBetter ? deltaPct < 0 : deltaPct >= 0);
  const deltaColor = deltaNeutral
    ? 'text-muted-foreground'
    : deltaIsGood
      ? 'text-success'
      : 'text-danger';

  return (
    <section
      // A page-level reading-time tracker attributes time to whichever panel is in view by this label.
      data-section={label}
      // Grid rows stretch every panel in a row to the tallest one, and the flex column lets height-aware children (the
      // virtualized long list) grow into the leftover space.
      className={cn('flex h-full flex-col gap-3 border border-border bg-card p-3', className)}
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate type-data-label">{label}</span>
            {info && <InfoTip content={info} />}
            {badge}
          </div>
          {headerAction && <div className="-my-1 shrink-0">{headerAction}</div>}
        </div>
        {value !== undefined && (
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="type-metric">{value}</span>
            {hasDelta && (
              <span className={cn('tabular-nums type-caption', deltaColor)}>
                {deltaAbs ? `${deltaAbs} (` : ''}
                {deltaPct >= 0 ? '+' : ''}
                {deltaPct.toFixed(1)}%
                {deltaAbs ? ')' : ''}
              </span>
            )}
          </div>
        )}
        {previousValue && (
          <div className="tabular-nums type-caption">
            {previousValue}
            {previousLabel ? ` ${previousLabel}` : ''}
          </div>
        )}
        {caption && <div className="mt-1 type-caption">{caption}</div>}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}
