'use client';

import { useState } from 'react';
import { ChevronLeft, ChevronRight } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { DrawerBody, DrawerShell } from '@/components/ui/drawer-shell';
import type { ChatRoutine } from '@madison/core/madison';
import { shiftDate } from '@madison/core/madison/schedule';
import { browserTimeZone } from './chat-api';
import { EmptyState } from '../paged-list';
import { todayIn, weekOfRuns, weekStart, type CalendarDay } from './routine-calendar';

const dayLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

function weekLabel(monday: string): string {
  const format = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  return `${format(monday, { day: 'numeric', month: 'short' })} – ${format(shiftDate(monday, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

const RunWords = ({ time, name }: { time: string; name: string }) => (
  <>
    <span className="shrink-0 tabular-nums">{time}</span>
    <span className="truncate">{name}</span>
  </>
);

function DayColumn({
  day,
  today,
  now,
  onOpen,
}: {
  day: CalendarDay;
  today: string;
  now: Date;
  onOpen: ((routine: ChatRoutine) => void) | null;
}) {
  const isToday = day.date === today;
  return (
    <li aria-label={dayLabel(day.date)} className="flex min-h-48 min-w-0 flex-col border-l border-border first:border-l-0">
      <p
        className={`border-b border-border px-1.5 py-1 text-sm ${isToday ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
        aria-current={isToday ? 'date' : undefined}
      >
        {dayLabel(day.date)}
      </p>
      <ul className="flex flex-col gap-1 p-1">
        {day.runs.map((run) => (
          <li key={`${run.routine.id}-${run.at.getTime()}`}>
            {onOpen ? (
              <Button
                variant="outline"
                size="sm"
                title={run.routine.name}
                onClick={() => onOpen(run.routine)}
                className={`w-full min-w-0 justify-start gap-1.5 px-1.5 ${run.at < now ? 'text-muted-foreground' : ''}`}
              >
                <RunWords time={run.time} name={run.routine.name} />
              </Button>
            ) : (
              <p
                title={run.routine.name}
                className={`flex min-w-0 gap-1.5 px-1.5 py-1 text-sm ${run.at < now ? 'text-muted-foreground' : ''}`}
              >
                <RunWords time={run.time} name={run.routine.name} />
              </p>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** The week's scheduled routine runs in the viewer's zone; a click on a run opens its routine. */
export function RoutineCalendar({
  routines,
  onOpenRoutine,
  onClose,
}: {
  routines: ChatRoutine[];
  /** Null for a person who cannot change a routine. */
  onOpenRoutine: ((routine: ChatRoutine) => void) | null;
  onClose: () => void;
}) {
  const timeZone = browserTimeZone();
  const now = new Date();
  const today = todayIn({ now, timeZone });
  const [monday, setMonday] = useState(() => weekStart(today));
  const days = weekOfRuns({ routines, monday, timeZone });
  const scheduled = routines.some((routine) => routine.enabled && routine.schedule);

  return (
    <DrawerShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="xl"
      title="Routine calendar"
    >
      <DrawerBody>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Previous week" onClick={() => setMonday(shiftDate(monday, -7))}>
            <ChevronLeft />
          </Button>
          <Button variant="outline" size="icon-sm" aria-label="Next week" onClick={() => setMonday(shiftDate(monday, 7))}>
            <ChevronRight />
          </Button>
          <Button variant="outline" size="sm" disabled={monday === weekStart(today)} onClick={() => setMonday(weekStart(today))}>
            Today
          </Button>
          <h3 className="ml-2 text-sm font-medium text-foreground">{weekLabel(monday)}</h3>
        </div>
        {scheduled ? (
          <div className="overflow-x-auto rounded-md border border-border">
            <ul aria-label="Week" className="grid min-w-[44rem] grid-cols-7">
              {days.map((day) => (
                <DayColumn key={day.date} day={day} today={today} now={now} onOpen={onOpenRoutine} />
              ))}
            </ul>
          </div>
        ) : (
          <EmptyState>No routine runs on a schedule.</EmptyState>
        )}
      </DrawerBody>
    </DrawerShell>
  );
}
