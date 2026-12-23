"use client";

import { useState } from 'react';
import { formatDay, MonthGrid, monthOf, PICKED_DAY, plainDay, ymd } from '@/components/ui/month-grid';

export { formatDay };

export interface DayRange {
  from: string | null;
  to: string | null;
}

/** First click (or a click after a full range) starts a range, the next ends it; a click before the start moves it. */
function nextRange(range: DayRange, day: string): DayRange {
  if (!range.from || range.to) return { from: day, to: null };
  return day < range.from ? { from: day, to: null } : { from: range.from, to: day };
}

/** A one-month grid picking a span of UTC days (YYYY-MM-DD, both ends included), with the Start and End it holds. */
export function RangeCalendar({ value, onChange, maxDate: maxDateProp }: {
  value: DayRange;
  onChange: (range: DayRange) => void;
  maxDate?: string;
}) {
  const [today] = useState(() => ymd(new Date()));
  const maxDate = maxDateProp ?? today;
  const [month, setMonth] = useState(() => monthOf(value.to ?? value.from ?? maxDate));
  const dayClassName = ({ date, inMonth, disabled }: { date: string; inMonth: boolean; disabled: boolean }) => {
    if (date === value.from || date === value.to) return PICKED_DAY;
    if (value.from && value.to && date > value.from && date < value.to) return 'bg-primary/10 text-foreground';
    if (disabled) return 'text-muted-foreground/40';
    return plainDay(inMonth);
  };
  return (
    <div className="w-64">
      <MonthGrid month={month} onMonthChange={setMonth} onPick={(day) => onChange(nextRange(value, day))} isDisabled={(day) => day > maxDate} dayClassName={dayClassName} />
      <div className="mt-3 space-y-1.5 border-t border-border pt-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">Start</span>
          <span className="tabular-nums text-foreground">{value.from ? formatDay(value.from) : 'Pick a day'}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">End</span>
          <span className="tabular-nums text-foreground">{value.to ? formatDay(value.to) : 'Pick a day'}</span>
        </div>
      </div>
    </div>
  );
}
