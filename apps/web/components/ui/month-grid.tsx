"use client";

import { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/libs/design-system';

const WEEKDAY_HEADERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

/** A day key, YYYY-MM-DD in UTC. */
export const ymd = (date: Date) => date.toISOString().slice(0, 10);

const utcDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

/** "Jun 29, 2026", in UTC like the day keys themselves. */
export const formatDay = (day: string) =>
  utcDate(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const monthTitle = (month: string) =>
  utcDate(month).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The YYYY-MM-01 key of the month holding `day`. */
export const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

/** The 42 cells (6 weeks, Monday first) covering `month`, a YYYY-MM-01 key. */
function monthCells(month: string): Array<{ date: string; inMonth: boolean }> {
  const first = utcDate(month);
  const cursor = new Date(first);
  cursor.setUTCDate(cursor.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, () => {
    const cell = { date: ymd(cursor), inMonth: cursor.getUTCMonth() === first.getUTCMonth() };
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    return cell;
  });
}

function addMonths(month: string, delta: number): string {
  const date = utcDate(month);
  return ymd(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1)));
}

const lastDayOf = (month: string) => ymd(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)));

const MONTH_NAMES = Array.from({ length: 12 }, (_, index) =>
  new Date(Date.UTC(2000, index, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }));

function ArrowButtons({ onPrevious, onNext, unit }: { onPrevious: () => void; onNext: () => void; unit: 'month' | 'year' | 'years' }) {
  return (
    <span className="flex items-center gap-1">
      <Button type="button" variant="ghost" size="icon-xs" onClick={onPrevious} className="text-muted-foreground hover:text-foreground" aria-label={`Previous ${unit}`}>
        <ChevronLeft />
      </Button>
      <Button type="button" variant="ghost" size="icon-xs" onClick={onNext} className="text-muted-foreground hover:text-foreground" aria-label={`Next ${unit}`}>
        <ChevronRight />
      </Button>
    </span>
  );
}

/** How many years the year list shows at once; its arrows page by this many. */
const YEARS_PER_PAGE = 12;

/** The first year of the page that shows `year`, with a few years before it so past dates stay one click away. */
const yearPageStart = (year: number) => year - 4;

const monthKey = (year: number, index: number) => `${year}-${String(index + 1).padStart(2, '0')}-01`;

/** A month is disabled when its first and last day both are. */
const monthDisabled = (key: string, isDisabled: (day: string) => boolean) => isDisabled(key) && isDisabled(lastDayOf(key));

/** A year is disabled when every one of its months is, so a min and max inside one year still leave that year pickable. */
const yearDisabled = (year: number, isDisabled: (day: string) => boolean) =>
  MONTH_NAMES.every((_, index) => monthDisabled(monthKey(year, index), isDisabled));

/** Twelve years at a time, so a date decades away takes a few clicks instead of one per year. */
function YearList({ year, onPick, isDisabled }: { year: number; onPick: (year: number) => void; isDisabled: (day: string) => boolean }) {
  const [start, setStart] = useState(yearPageStart(year));
  const years = Array.from({ length: YEARS_PER_PAGE }, (_, index) => start + index);
  return (
    <>
      <div className="mb-2 flex items-center justify-between">
        <span className="type-section-title tabular-nums" aria-live="polite">{years[0]} – {years[years.length - 1]}</span>
        <ArrowButtons onPrevious={() => setStart(start - YEARS_PER_PAGE)} onNext={() => setStart(start + YEARS_PER_PAGE)} unit="years" />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {years.map((option) => {
          const disabled = yearDisabled(option, isDisabled);
          return (
            <button
              key={option}
              type="button"
              disabled={disabled}
              aria-current={option === year ? 'true' : undefined}
              onClick={() => onPick(option)}
              className={cn('h-9 text-xs tabular-nums transition-colors', option === year ? PICKED_DAY : disabled ? 'text-muted-foreground/40' : plainDay(true))}
            >
              {option}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** The twelve months of a year; a month is disabled when every one of its days is. The year title opens the year list. */
function MonthList({ month, onPick, isDisabled }: { month: string; onPick: (month: string) => void; isDisabled: (day: string) => boolean }) {
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const [choosingYear, setChoosingYear] = useState(false);
  if (choosingYear) {
    return <YearList year={year} isDisabled={isDisabled} onPick={(picked) => { setYear(picked); setChoosingYear(false); }} />;
  }
  return (
    <>
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setChoosingYear(true)}
          className="-ml-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 type-section-title tabular-nums hover:bg-muted"
          aria-label={`${year}, pick another year`}
        >
          {year}
          <ChevronDown className="size-4 text-muted-foreground" />
        </button>
        <ArrowButtons onPrevious={() => setYear(year - 1)} onNext={() => setYear(year + 1)} unit="year" />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {MONTH_NAMES.map((name, index) => {
          const key = monthKey(year, index);
          const disabled = monthDisabled(key, isDisabled);
          return (
            <button
              key={key}
              type="button"
              disabled={disabled}
              aria-current={key === month ? 'true' : undefined}
              onClick={() => onPick(key)}
              className={cn('h-9 text-xs transition-colors', key === month ? PICKED_DAY : disabled ? 'text-muted-foreground/40' : plainDay(true))}
            >
              {name}
            </button>
          );
        })}
      </div>
    </>
  );
}

/** A picked day: filled in the brand colour, like the ends of a range. */
export const PICKED_DAY = 'rounded-md bg-primary font-medium text-primary-foreground';

/** A day that is neither picked nor disabled. */
export const plainDay = (inMonth: boolean) => cn('rounded-md hover:bg-muted', inMonth ? 'text-foreground' : 'text-muted-foreground/60');

/** One month of days (Monday first) with its title and month arrows; each calendar decides how a day looks and what a click does. */
export function MonthGrid({ month, onMonthChange, onPick, isDisabled, dayClassName }: {
  /** YYYY-MM-01. */
  month: string;
  onMonthChange: (month: string) => void;
  onPick: (day: string) => void;
  isDisabled: (day: string) => boolean;
  dayClassName: (cell: { date: string; inMonth: boolean; disabled: boolean }) => string;
}) {
  const [choosingMonth, setChoosingMonth] = useState(false);
  if (choosingMonth) {
    return (
      <div className="w-full">
        <MonthList month={month} isDisabled={isDisabled} onPick={(picked) => { onMonthChange(picked); setChoosingMonth(false); }} />
      </div>
    );
  }
  return (
    <div className="w-full">
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setChoosingMonth(true)}
          className="-ml-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 type-section-title hover:bg-muted"
          aria-label={`${monthTitle(month)}, pick another month`}
        >
          {monthTitle(month)}
          <ChevronDown className="size-4 text-muted-foreground" />
        </button>
        <ArrowButtons onPrevious={() => onMonthChange(addMonths(month, -1))} onNext={() => onMonthChange(addMonths(month, 1))} unit="month" />
      </div>
      <div className="grid grid-cols-7 text-center">
        {/* oxlint-disable-next-line react/no-array-index-key -- static list, never reorders or filters */}
        {WEEKDAY_HEADERS.map((day, index) => <span key={`${day}${index}`} className="pb-1 type-caption">{day}</span>)}
        {monthCells(month).map(({ date, inMonth }) => {
          const disabled = isDisabled(date);
          return (
            <button
              key={date}
              type="button"
              disabled={disabled}
              onClick={() => onPick(date)}
              className={cn('h-8 text-xs tabular-nums transition-colors', dayClassName({ date, inMonth, disabled }))}
            >
              {Number(date.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
