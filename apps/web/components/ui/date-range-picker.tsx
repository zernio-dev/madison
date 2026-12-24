"use client";

import { useState, type ReactNode } from 'react';
import { CalendarDays } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { DisabledReason } from '@/components/ui/disabled-reason';
import { FilterRowTrigger } from '@/components/ui/filter-panel';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RangeCalendar, type DayRange } from '@/components/ui/range-calendar';
import { ErrorMark } from '@/components/ui/marks';
import { cn } from '@/libs/design-system';

export interface DateRangePreset {
  value: string;
  label: string;
}

/** A preset applies on click; days picked on the calendar come back as a range once Apply is pressed. */
export type DateRangeChoice = { preset: string } | { from: string; to: string };

interface DateRangePickerProps {
  presets: readonly DateRangePreset[];
  /** The preset marked as picked; null while a custom range is. */
  selected: string | null;
  /** The trigger text, e.g. "Last 7 days" or the custom range's days. */
  label: string;
  /** The days the calendar opens on. */
  days: DayRange;
  onChange: (choice: DateRangeChoice) => void;
  /** Under Apply, e.g. which zone the days are in. */
  caption?: ReactNode;
  maxDate?: string;
  /** Why Apply stays disabled for a picked range, e.g. one that is too long. */
  rangeError?: (range: { from: string; to: string }) => string | null;
  /** `row` draws the trigger as a filter panel row: `rowLabel` on the left, the range on the right. `field` fills a form row. */
  variant?: 'control' | 'row' | 'field';
  rowLabel?: string;
  className?: string;
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

/** A popover with presets on the left and a calendar with Apply on the right. */
export function DateRangePicker({
  presets, selected, label, days, onChange, caption, maxDate, rangeError, variant = 'control', rowLabel = 'Date', className, ...trigger
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DayRange>(days);

  const openChange = (next: boolean) => {
    if (next) setDraft(days);
    setOpen(next);
  };
  const apply = (choice: DateRangeChoice) => {
    onChange(choice);
    setOpen(false);
  };
  const picked = draft.from && draft.to ? { from: draft.from, to: draft.to } : null;
  const reason = picked ? rangeError?.(picked) ?? null : 'Pick the first and the last day.';

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        {variant === 'row' ? (
          <FilterRowTrigger label={rowLabel} value={label} className={className} {...trigger} />
        ) : (
          <Button
            type="button"
            variant="outline"
            {...(variant === 'field' ? { size: 'md' as const } : {})}
            className={cn('gap-1.5 font-normal tabular-nums', variant === 'field' && 'w-full justify-start', className)}
            {...trigger}
          >
            <CalendarDays className="text-muted-foreground" />
            <span className="min-w-0 truncate">{label}</span>
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-auto flex-col gap-3 p-3 sm:flex-row">
        <ul className="flex w-64 flex-wrap gap-1 border-b border-border pb-3 sm:block sm:w-max sm:min-w-36 sm:space-y-0.5 sm:border-r sm:border-b-0 sm:pr-3 sm:pb-0">
          {presets.map((preset) => (
            <li key={preset.value}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => apply({ preset: preset.value })}
                className={cn('justify-start font-normal sm:w-full', preset.value === selected && 'bg-muted font-medium')}
              >
                {preset.label}
              </Button>
            </li>
          ))}
        </ul>
        <div>
          <RangeCalendar value={draft} onChange={setDraft} maxDate={maxDate} />
          <DisabledReason reason={picked ? reason : null}>
            <Button type="button" size="sm" className="mt-3 w-full" disabled={reason !== null} onClick={() => picked && apply(picked)}>
              Apply
            </Button>
          </DisabledReason>
          {picked && reason ? <p className="mt-2 text-center text-2xs text-foreground"><ErrorMark />{reason}</p> : null}
          {caption ? <p className="mt-2 text-center text-2xs text-muted-foreground">{caption}</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
