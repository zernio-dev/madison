"use client";

import { useEffect, useRef, useState } from 'react';
import { Check, Clock } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { cn } from '@/libs/design-system';

const SLOT_MINUTES = 15;
const TIME_SLOTS = Array.from({ length: (24 * 60) / SLOT_MINUTES }, (_, index) => toTime(index * SLOT_MINUTES));

function toTime(minutes: number): string {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

function toMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** Every slot of the day, plus the current time when it falls between slots (10:07 typed, set through the API, or `min`). */
function timeOptions(time: string): string[] {
  return !time || TIME_SLOTS.includes(time) ? TIME_SLOTS : [...TIME_SLOTS, time].sort();
}

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

/** An `HH:mm` time in the browser's clock: "2:30 PM" in the US, "14:30" in Europe. The value itself stays `HH:mm`. */
export function formatTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return CLOCK.format(new Date(2000, 0, 1, hours, minutes));
}

const TYPED = /^(\d{1,2})(?:\s*[:.h]?\s*(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?$/i;

/** A typed time as `HH:mm`: "10:07", "1007", "7", "7:30 pm", "19.30", "12am"; null when it is not a time of day. */
export function parseTime(text: string): string | null {
  const match = TYPED.exec(text.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]?.toLowerCase();
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (meridiem === 'p' ? 12 : 0);
  } else if (hours > 23) {
    return null;
  }
  return toTime(hours * 60 + minutes);
}

/**
 * A time of day, typed at any minute or picked from 15-minute suggestions. The value is `HH:mm`, the same string an
 * `<input type="time">` holds. The arrow keys step by 15 minutes; a typed time that is not a time, or that
 * `isSlotDisabled` refuses, goes back to the current value when the field is left.
 */
export function TimePicker({ value, onChange, isSlotDisabled, placeholder = 'Pick a time', disabled, id, className, 'aria-label': ariaLabel = 'Time' }: {
  value: string;
  onChange: (value: string) => void;
  isSlotDisabled?: (slot: string) => boolean;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  'aria-label'?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = draft === null ? null : parseTime(draft);
  const focus = typed ?? value;

  // Keep the typed (or current) time, or the slot just before it, in view: once the list mounts and as typing moves it.
  const reveal = (node: HTMLDivElement | null) => {
    const slot = focus ? toTime(Math.floor(toMinutes(focus) / SLOT_MINUTES) * SLOT_MINUTES) : '09:00';
    const option = node?.querySelector<HTMLElement>(`[data-time="${focus}"]`) ?? node?.querySelector<HTMLElement>(`[data-time="${slot}"]`);
    const scroller = node?.parentElement;
    if (!option || !scroller) return;
    // Scroll the list only (scrollIntoView would also move the page or drawer behind it), from layout offsets so the
    // popover's opening zoom does not skew the measure. The list is `relative`, so offsets count from its top.
    scroller.scrollTop = node.offsetTop + option.offsetTop - (scroller.clientHeight - option.offsetHeight) / 2;
  };
  useEffect(() => {
    if (open) reveal(list.current);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- follow the typed time only, not every render
  }, [open, focus]);
  const listRef = (node: HTMLDivElement | null) => {
    list.current = node;
    if (node) requestAnimationFrame(() => reveal(node));
  };

  const accept = (time: string | null) => {
    if (time && time !== value && !isSlotDisabled?.(time)) onChange(time);
    setDraft(null);
  };
  const step = (by: number) => {
    const from = typed ?? value;
    const next = from ? toTime((Math.floor(toMinutes(from) / SLOT_MINUTES) + (by > 0 || toMinutes(from) % SLOT_MINUTES === 0 ? by : 0)) * SLOT_MINUTES) : '09:00';
    accept(next);
  };

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div ref={anchor} className={cn('relative w-32', className)}>
          <Input
            id={id}
            role="combobox"
            aria-label={ariaLabel}
            aria-expanded={open}
            aria-autocomplete="list"
            autoComplete="off"
            value={draft ?? (value ? formatTime(value) : '')}
            placeholder={placeholder}
            disabled={disabled}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onChange={(event) => {
              setDraft(event.target.value);
              setOpen(true);
            }}
            onBlur={() => draft !== null && accept(typed)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (draft !== null) accept(typed);
                setOpen(false);
              } else if (event.key === 'Escape') {
                setDraft(null);
                setOpen(false);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                step(event.key === 'ArrowDown' ? 1 : -1);
              }
            }}
            className={cn('w-full pr-8 tabular-nums aria-expanded:border-ring', className)}
          />
          <Clock aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="max-h-[14.5rem] w-(--radix-popover-trigger-width) min-w-32 overflow-y-auto p-1"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (anchor.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <div ref={listRef} role="listbox" className="relative" aria-label={ariaLabel}>
          {timeOptions(typed ?? value).map((slot) => (
            <button
              key={slot}
              type="button"
              role="option"
              data-time={slot}
              aria-selected={slot === value}
              disabled={isSlotDisabled?.(slot)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                accept(slot);
                setOpen(false);
              }}
              className={cn(
                'flex h-8 w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-sm tabular-nums text-foreground hover:bg-muted disabled:pointer-events-none disabled:opacity-50',
                slot === value && 'bg-muted font-medium',
                slot === typed && slot !== value && 'bg-muted/60',
              )}
            >
              {formatTime(slot)}
              {slot === value && <Check aria-hidden className="size-4 text-primary" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
