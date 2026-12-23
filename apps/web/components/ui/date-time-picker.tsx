"use client";

import { useState, type ComponentProps, type ReactNode } from 'react';
import { PickerFooter, PickerTrigger, pickedDayClassName, type PickerTriggerProps } from '@/components/ui/date-picker';
import { formatDay, MonthGrid, monthOf, ymd } from '@/components/ui/month-grid';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatTime, TimePicker } from '@/components/ui/time-picker';

const DEFAULT_TIME = '09:00';

/** "Nov 6, 2026, 10:00 AM" for a `YYYY-MM-DDTHH:mm` wall-clock value. */
export function formatDateTime(value: string): string {
  return `${formatDay(value.slice(0, 10))}, ${formatTime(value.slice(11, 16))}`;
}

/**
 * A date and time in a popover: a month grid, the time under it, then whatever the screen adds (a timezone, other ways to
 * publish) and Done. The value is a wall-clock `YYYY-MM-DDTHH:mm`, the same string an `<input type="datetime-local">` holds,
 * so a screen moves to it without changing what it stores; the timezone stays the screen's.
 */
export function DateTimePicker({ value, onChange, min, label, placeholder = 'Pick a date', clearable = false, children, open: openProp, onOpenChange, onInteractOutside, ...trigger }: PickerTriggerProps & {
  value: string;
  onChange: (value: string) => void;
  /** Earliest `YYYY-MM-DDTHH:mm`; days before its day and times before it on that day cannot be picked, and an earlier value is raised to it. */
  min?: string;
  /** What the trigger says instead of the value, e.g. "Now" when the screen publishes at once. */
  label?: ReactNode;
  placeholder?: string;
  /** Offers Clear, which sets the value to `''`, for a moment the screen treats as optional. */
  clearable?: boolean;
  /** Under the time, inside the popover. */
  children?: ReactNode;
  /** Whether the popover is open, for a screen that opens it itself (e.g. after a submit stopped for a missing time). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A tap or focus outside the popover, before it closes; `preventDefault()` keeps it open. */
  onInteractOutside?: ComponentProps<typeof PopoverContent>['onInteractOutside'];
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const day = value.slice(0, 10);
  const time = value.slice(11, 16) || DEFAULT_TIME;
  const minDay = min?.slice(0, 10);
  const [today] = useState(() => ymd(new Date()));
  const [month, setMonth] = useState(() => monthOf(day || minDay || today));
  const pick = (next: string) => onChange(min && next < min ? min : next);
  const timeDay = day || minDay || today;
  const isPastSlot = (slot: string) => !!min && `${timeDay}T${slot}` < min;

  const clear = () => {
    onChange('');
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <PickerTrigger text={label ?? (value ? formatDateTime(value) : placeholder)} muted={!label && !value} {...trigger} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3" onInteractOutside={onInteractOutside}>
        <MonthGrid
          month={month}
          onMonthChange={setMonth}
          onPick={(picked) => pick(`${picked}T${time}`)}
          isDisabled={(date) => !!minDay && date < minDay}
          dayClassName={pickedDayClassName(day)}
        />
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <span className="type-label">Time</span>
          <TimePicker value={time} onChange={(slot) => pick(`${timeDay}T${slot}`)} isSlotDisabled={isPastSlot} />
        </div>
        {children}
        <PickerFooter onClear={clearable && value ? clear : undefined} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
