'use client';

import { type FormEvent, useMemo, useState } from 'react';

import type { CheckSettingsAnswer, CheckSettingsChange, DailyTime, WeeklyTime } from '@madison/core/madison/setup/check-settings-contract';

import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { FilterDropdown } from '@/components/ui/filter-dropdown';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useViewerTimeZone } from '@/hooks/use-viewer-time-zone';

import { useMoment } from '../use-moment';
import { useCheckSave, useCheckSettings } from './check-settings-api';
import { CheckSaveState } from './CheckSaveState';
import { SettingsPanel } from './SettingsPanel';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The week as the person reads it: Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

const zoneName = (zone: string) => zone.replaceAll('_', ' ');

/** Every time zone that the browser knows, with the ones that matter here first. */
function zonesFrom(first: string[]): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([...first, 'UTC', ...all])];
}

/** A list with the state that it cannot show as its placeholder: a check that is off, or a schedule of another form. */
function Choice({
  id,
  value,
  options,
  empty,
  disabled,
  onChange,
}: {
  id: string;
  value: number | null;
  options: { value: number; label: string }[];
  empty: string;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <Select value={value === null ? '' : String(value)} onValueChange={(next) => onChange(Number(next))} disabled={disabled}>
      <SelectTrigger id={id}>
        <SelectValue placeholder={empty} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={String(option.value)}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: hour, label: hourText(hour) }));
const DAY_OPTIONS = WEEK.map((day) => ({ value: day, label: DAYS[day]! }));
const emptyText = (time: DailyTime | WeeklyTime) => (time === 'off' ? 'Off' : 'Own schedule');

interface Draft {
  timeZone?: string;
  dailyHour?: number;
  weekly?: { day?: number; hour?: number };
}

function dailyText(daily: DailyTime): string {
  return typeof daily === 'object' ? hourText(daily.hour) : emptyText(daily);
}
function weeklyText(weekly: WeeklyTime): string {
  return typeof weekly === 'object' ? `${DAYS[weekly.day]}, ${hourText(weekly.hour)}` : emptyText(weekly);
}

/** The next daily and weekly check, in the clock of the person who looks. */
function NextRuns({ runs }: { runs: CheckSettingsAnswer['nextRuns'] }) {
  const moment = useMoment();
  const rows = [
    { name: 'Next daily check', at: runs.daily },
    { name: 'Next weekly check', at: runs.weekly },
  ];
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-foreground">
      {rows.map(({ name, at }) => (
        <div key={name}>
          <dt className="font-medium">{name}</dt>
          <dd>{at ? moment(at) : 'Off'}</dd>
        </div>
      ))}
    </dl>
  );
}

function TimesForm({ settings }: { settings: CheckSettingsAnswer }) {
  const { times, nextRuns } = settings;
  const [draft, setDraft] = useState<Draft>({});
  const save = useCheckSave(() => setDraft({}));
  const viewerZone = useViewerTimeZone();
  const zones = useMemo(
    () => zonesFrom([times.timeZone, viewerZone]).map((zone) => ({ value: zone, label: zoneName(zone), keywords: zone })),
    [times.timeZone, viewerZone],
  );
  const daily = typeof times.daily === 'object' ? times.daily : null;
  const weekly = typeof times.weekly === 'object' ? times.weekly : null;
  const timeZone = draft.timeZone ?? times.timeZone;
  const dailyHour = draft.dailyHour ?? daily?.hour ?? null;
  const day = draft.weekly?.day ?? weekly?.day ?? null;
  const hour = draft.weekly?.hour ?? weekly?.hour ?? null;

  const change: NonNullable<CheckSettingsChange['times']> = {
    ...(timeZone !== times.timeZone && { timeZone }),
    ...(dailyHour !== null && dailyHour !== daily?.hour && { dailyHour }),
    ...(day !== null && hour !== null && (day !== weekly?.day || hour !== weekly.hour) && { weekly: { day, hour } }),
  };
  const changed = Object.keys(change).length > 0;
  const edit = (next: Draft) => {
    save.touched();
    setDraft((known) => ({ ...known, ...next, ...(next.weekly && { weekly: { ...known.weekly, ...next.weekly } }) }));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (changed) void save.start({ times: change });
  };
  return (
    <form onSubmit={submit} className="space-y-4 px-4 py-3">
      <div className="grid gap-3 @md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="checks-zone">Time zone</Label>
          <FilterDropdown
            id="checks-zone"
            searchable
            searchPlaceholder="Search time zones"
            value={timeZone}
            onChange={(zone) => edit({ timeZone: zone })}
            options={zones}
            align="start"
            disabled={save.waiting}
            className="w-full justify-between text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="checks-daily">Daily check</Label>
          <Choice
            id="checks-daily"
            value={dailyHour}
            options={HOURS}
            empty={emptyText(times.daily)}
            disabled={save.waiting}
            onChange={(next) => edit({ dailyHour: next })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="checks-day">Weekly check: day</Label>
          <Choice
            id="checks-day"
            value={day}
            options={DAY_OPTIONS}
            empty={emptyText(times.weekly)}
            disabled={save.waiting}
            onChange={(next) => edit({ weekly: { day: next } })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="checks-hour">Weekly check: time</Label>
          <Choice
            id="checks-hour"
            value={hour}
            options={HOURS}
            empty={emptyText(times.weekly)}
            disabled={save.waiting}
            onChange={(next) => edit({ weekly: { hour: next } })}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <NextRuns runs={nextRuns} />
        <Button type="submit" size="sm" className="ml-auto" loading={save.waiting} disabled={!changed}>
          {save.waiting ? 'Saving…' : 'Save'}
        </Button>
      </div>
      <CheckSaveState save={save} />
    </form>
  );
}

/** When Madison's checks of a hosted workspace run. An owner changes it; a member sees it. The hourly check runs each hour. */
export function CheckTimesPanel() {
  const { data: settings, isPending, refetch } = useCheckSettings();
  if (isPending)
    return (
      <SettingsPanel title="Times of the checks">
        <div className="px-4 py-3">
          <Skeleton className="h-24 w-full" aria-label="Loading the times of the checks" />
        </div>
      </SettingsPanel>
    );
  if (!settings) return <RetryCallout onRetry={() => void refetch()}>Madison couldn&apos;t read the times of the checks.</RetryCallout>;
  const { times, nextRuns, canChange } = settings;
  return (
    <SettingsPanel title="Times of the checks">
      <div className="@container">
        {canChange ? (
          <TimesForm settings={settings} />
        ) : (
          <div className="space-y-3 px-4 py-3">
            <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-foreground">
              {[
                { name: 'Time zone', value: zoneName(times.timeZone) },
                { name: 'Daily check', value: dailyText(times.daily) },
                { name: 'Weekly check', value: weeklyText(times.weekly) },
              ].map(({ name, value }) => (
                <div key={name}>
                  <dt className="font-medium">{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <NextRuns runs={nextRuns} />
          </div>
        )}
      </div>
    </SettingsPanel>
  );
}
