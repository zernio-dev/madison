"use client";

import { useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { CalendarDays, ChevronDown } from '@/components/ui/icons';
import { formatDay, MonthGrid, monthOf, PICKED_DAY, plainDay, ymd } from '@/components/ui/month-grid';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/libs/design-system';

/** What the trigger of a date picker forwards to its button, so a `<Label htmlFor>` and form errors reach it. */
export interface PickerTriggerProps {
  id?: string;
  disabled?: boolean;
  className?: string;
  'aria-invalid'?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

/** The outlined button that opens a date picker: a calendar icon, the value or a placeholder, and a chevron. */
export function PickerTrigger({ text, muted, className, ...button }: ComponentProps<typeof Button> & { text: ReactNode; muted: boolean }) {
  return (
    <Button type="button" variant="outline" className={cn('justify-between', className)} {...button}>
      <CalendarDays aria-hidden />
      <span className={cn('flex-1 truncate text-left', muted && 'text-muted-foreground')}>{text}</span>
      <ChevronDown aria-hidden className="text-muted-foreground" />
    </Button>
  );
}

/** How a day of the grid looks when `day` is the one picked. */
export const pickedDayClassName = (day: string) => ({ date, inMonth, disabled }: { date: string; inMonth: boolean; disabled: boolean }) => {
  if (date === day) return PICKED_DAY;
  if (disabled) return 'text-muted-foreground/40';
  return plainDay(inMonth);
};

/** The popover's last row: Clear when the screen lets the value be empty, then Done when the screen asks for it. */
export function PickerFooter({ onClear, onDone }: { onClear?: () => void; onDone?: () => void }) {
  if (!onClear && !onDone) return null;
  return (
    <div className="flex justify-end gap-2 border-t border-border pt-3">
      {onClear && <Button type="button" variant="ghost" size="sm" onClick={onClear}>Clear</Button>}
      {onDone && <Button type="button" variant="outline" size="sm" onClick={onDone}>Done</Button>}
    </div>
  );
}

/**
 * A day in a popover month grid; picking one closes it. The value is `YYYY-MM-DD`, the same string an `<input type="date">`
 * holds, so a screen moves to it without changing what it stores.
 */
export function DatePicker({ value, onChange, min, max, clearable = false, placeholder = 'Pick a date', ...trigger }: PickerTriggerProps & {
  value: string;
  onChange: (value: string) => void;
  /** Earliest `YYYY-MM-DD` that can be picked. */
  min?: string;
  /** Latest `YYYY-MM-DD` that can be picked. */
  max?: string;
  /** Offers Clear, which sets the value to `''`, for a date the screen treats as optional. */
  clearable?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => monthOf(value || min || ymd(new Date())));
  const openChange = (next: boolean) => {
    if (next) setMonth(monthOf(value || min || ymd(new Date())));
    setOpen(next);
  };
  const pick = (day: string) => {
    onChange(day);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <PickerTrigger text={value ? formatDay(value) : placeholder} muted={!value} {...trigger} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3">
        <MonthGrid
          month={month}
          onMonthChange={setMonth}
          onPick={pick}
          isDisabled={(date) => (!!min && date < min) || (!!max && date > max)}
          dayClassName={pickedDayClassName(value)}
        />
        <PickerFooter onClear={clearable && value ? () => pick('') : undefined} />
      </PopoverContent>
    </Popover>
  );
}
