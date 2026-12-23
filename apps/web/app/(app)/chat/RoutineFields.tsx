'use client';

import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RetryCallout } from '@/components/ui/callout';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { FilterDropdown, OptionIcon, type FilterOption } from '@/components/ui/filter-dropdown';
import { FitChips } from '@/components/ui/fit-chips';
import { Input } from '@/components/ui/input';
import type { FormViewField, FormViewSetValue } from '@/components/ui/form-view-types';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { ChatRoutineDates, ChatRoutineDraft, ChatRoutineScope } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { nextRunAt, resolveRoutineDates, ROUTINE_DATE_PRESET_LABELS, routineWeekdays } from '@madison/core/madison/chat/routine-message';
import { ROUTINE_ISSUES, ROUTINE_RANGE_MAX_DAYS } from '@madison/core/madison/chat/routine-issues';
import { formatDateTime, formatDay } from '@madison/core/madison/format';
import { PlatformTile } from '@/libs/platform-icons';
import { MADISON_QUERY_KEY } from '../paged-list';
import {
  ALL_PLATFORMS,
  MADISON_PLATFORM_ICONS,
  MADISON_PLATFORM_LABELS,
  usePlatformOptions,
  useWatchedAccounts,
  type PlatformView,
  type WatchedAccount,
} from '../platform';
import { CatalogField } from './CatalogMenu';
import { listRoutineCampaigns } from './chat-api';

type Schedule = ChatRoutineDraft['schedule'];
type Cadence = NonNullable<Schedule>['every'];
type CampaignRef = NonNullable<ChatRoutineScope['campaigns']>[number];
type DatePreset = keyof typeof ROUTINE_DATE_PRESET_LABELS;

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_DATES = 'none';

/** What the scope fields edit: "all" platforms narrows no account. */
export interface ScopeValues {
  platform: PlatformView;
  campaigns: CampaignRef[];
  dates: ChatRoutineDates | null;
}

type Watched = readonly WatchedAccount[];
const platformOf = ({ watched, customerId }: { watched: Watched; customerId: string }): MadisonPlatform | undefined =>
  watched.find((account) => account.customerId === customerId)?.platform;
const accountsOf = ({ watched, platform }: { watched: Watched; platform: PlatformView }) =>
  watched.filter((account) => platform === ALL_PLATFORMS || account.platform === platform).map((account) => account.customerId);
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const campaignKey = (campaign: { customerId: string; campaignId: string }) => `${campaign.customerId}:${campaign.campaignId}`;

/** A saved scope as the fields show it: accounts all on one platform read as that platform, any other set as all. */
export function scopeValues({ scope, watched }: { scope: ChatRoutineScope | null | undefined; watched: Watched }): ScopeValues {
  const platforms = new Set((scope?.accounts ?? []).map((customerId) => platformOf({ watched, customerId })));
  const [only] = [...platforms];
  return {
    platform: platforms.size === 1 && only ? only : ALL_PLATFORMS,
    campaigns: scope?.campaigns ?? [],
    dates: scope?.dates ?? null,
  };
}

/** The scope to save, or null when nothing narrows it. */
export function scopeOf({ values, watched }: { values: ScopeValues; watched: Watched }): ChatRoutineScope | null {
  const accounts = values.platform === ALL_PLATFORMS ? [] : accountsOf({ watched, platform: values.platform });
  const campaigns = values.campaigns.filter((campaign) => accounts.length === 0 || accounts.includes(campaign.customerId));
  const kept: ChatRoutineScope = {
    ...(accounts.length ? { accounts } : {}),
    ...(campaigns.length ? { campaigns } : {}),
    ...(values.dates ? { dates: values.dates } : {}),
  };
  return Object.keys(kept).length > 0 ? kept : null;
}

/** Workaround: FormView's setter is typed per key of the whole form, so the shared scope fields write through this one cast. */
function scopeSetter<V extends ScopeValues>(setValue: FormViewSetValue<V>) {
  return (patch: Partial<ScopeValues>) => {
    for (const [name, value] of Object.entries(patch)) setValue(name as keyof V, value as V[keyof V]);
  };
}

function PlatformSelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: PlatformView;
  onChange: (platform: PlatformView) => void;
  disabled: boolean;
}) {
  const options = usePlatformOptions();
  return (
    <Select value={value} onValueChange={(next) => onChange(next as PlatformView)} disabled={disabled}>
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className="inline-flex items-center gap-2">
              <OptionIcon opt={option} />
              {option.label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The campaigns with a scorecard on the chosen platform, searchable, with the picked ones as removable chips under it. */
function CampaignPicker({
  id,
  platform,
  value,
  onChange,
}: {
  id: string;
  platform: PlatformView;
  value: CampaignRef[];
  onChange: (campaigns: CampaignRef[]) => void;
}) {
  const catalog = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'chat', 'routine-campaigns'],
    queryFn: listRoutineCampaigns,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const watched = useWatchedAccounts();
  const accounts = accountsOf({ watched, platform });
  const offered = (catalog.data?.items ?? []).filter((item) => accounts.includes(item.customerId));
  const picked = value.filter((campaign) => accounts.includes(campaign.customerId));
  const missing = picked.filter((campaign) => !offered.some((item) => campaignKey(item) === campaignKey(campaign)));
  const all: CampaignRef[] = [
    ...offered.map(({ customerId, campaignId, name }) => ({ customerId, campaignId, name: name ?? 'Unnamed campaign' })),
    ...missing,
  ];
  const options: FilterOption[] = all.map((campaign) => {
    const own = platformOf({ watched, customerId: campaign.customerId });
    return {
      value: campaignKey(campaign),
      label: campaign.name,
      ...(own
        ? { platform: MADISON_PLATFORM_ICONS[own], ...(platform === ALL_PLATFORMS ? { group: MADISON_PLATFORM_LABELS[own] } : {}) }
        : {}),
    };
  });
  const emptyText = catalog.isPending ? 'Loading campaigns…' : 'No campaigns have scorecards yet.';
  const choose = (keys: string[]) => onChange(keys.flatMap((key) => all.filter((campaign) => campaignKey(campaign) === key)));
  const remove = (campaign: CampaignRef) => onChange(picked.filter((one) => campaignKey(one) !== campaignKey(campaign)));

  return (
    <>
      <FilterDropdown
        id={id}
        multiple
        searchable
        searchPlaceholder="Search campaigns"
        label="All campaigns"
        countLabel={(count) => `${count} campaigns`}
        values={picked.map(campaignKey)}
        onValuesChange={choose}
        options={options}
        emptyText={emptyText}
        align="start"
        className="w-full justify-between text-sm"
      />
      {catalog.isError ? (
        <RetryCallout onRetry={() => void catalog.refetch()}>Madison couldn&apos;t load the campaigns.</RetryCallout>
      ) : null}
      {picked.length > 0 ? (
        <FitChips
          wrap
          chips={picked.map((campaign) => {
            const own = platformOf({ watched, customerId: campaign.customerId });
            return {
              key: campaignKey(campaign),
              label: campaign.name,
              node: (
                <Badge variant="outline" onRemove={() => remove(campaign)} removeLabel={`Remove ${campaign.name}`}>
                  {own ? <PlatformTile platform={MADISON_PLATFORM_ICONS[own]} size="sm" /> : null}
                  {campaign.name}
                </Badge>
              ),
            };
          })}
        />
      ) : null}
    </>
  );
}

const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const spanLabel = ({ from, to }: { from: string; to: string }) => (from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`);

/** "Last 7 days · Fri 23 Oct – Thu 29 Oct": the choice and the days it covers today. */
export function datesLabel({
  dates,
  timeZone,
  noneLabel,
}: {
  dates: ChatRoutineDates | null;
  timeZone: string;
  noneLabel: string;
}): string {
  if (!dates) return noneLabel;
  const covered = resolveRoutineDates(dates, { now: new Date(), timeZone });
  if ('from' in dates) return spanLabel(covered);
  return `${sentence(ROUTINE_DATE_PRESET_LABELS[dates.preset])} · ${spanLabel(covered)}`;
}

const tooLong = ({ from, to }: { from: string; to: string }) =>
  (Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > ROUTINE_RANGE_MAX_DAYS ? ROUTINE_ISSUES.rangeTooLong : null;

/** A preset or a fixed range in `timeZone`; `noneLabel` offers keeping whatever the prompt says, the routine dialog's default. */
export function RoutineDatesPicker({
  id,
  value,
  onChange,
  timeZone,
  noneLabel,
  invalid,
}: {
  id: string;
  value: ChatRoutineDates | null;
  onChange: (dates: ChatRoutineDates | null) => void;
  timeZone: string;
  noneLabel?: string;
  invalid?: boolean;
}) {
  const presets = [
    ...(noneLabel ? [{ value: NO_DATES, label: noneLabel }] : []),
    ...Object.entries(ROUTINE_DATE_PRESET_LABELS).map(([preset, label]) => ({ value: preset, label: sentence(label) })),
  ];
  const covered = value ? resolveRoutineDates(value, { now: new Date(), timeZone }) : null;
  return (
    <DateRangePicker
      id={id}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      variant="field"
      presets={presets}
      selected={!value ? NO_DATES : 'preset' in value ? value.preset : null}
      label={datesLabel({ dates: value, timeZone, noneLabel: noneLabel ?? 'Pick dates' })}
      days={covered ? { from: covered.from, to: covered.to } : { from: null, to: null }}
      onChange={(choice) => {
        if (!('preset' in choice)) onChange(choice);
        else onChange(choice.preset === NO_DATES ? null : { preset: choice.preset as DatePreset });
      }}
      maxDate={localDay(new Date())}
      rangeError={tooLong}
      caption={`Days in ${timeZone}`}
    />
  );
}

/** Platform, campaigns and dates under one Scope heading, shared by the routine and follow-up forms. */
export function scopeFields<V extends ScopeValues>({
  timeZone,
  noneLabel,
  datesHelp,
}: {
  timeZone: string;
  noneLabel: string;
  datesHelp?: (values: V) => ReactNode;
}): FormViewField<V>[] {
  return [
    {
      type: 'custom',
      name: 'platform',
      label: 'Platform',
      group: 'Scope',
      render: ({ id, values, setValue, disabled }) => (
        <PlatformSelect id={id} value={values.platform} disabled={disabled} onChange={(platform) => scopeSetter(setValue)({ platform })} />
      ),
    },
    {
      type: 'custom',
      name: 'campaigns',
      label: 'Campaigns',
      render: ({ id, values, setValue }) => (
        <CampaignPicker
          id={id}
          platform={values.platform}
          value={values.campaigns}
          onChange={(campaigns) => scopeSetter(setValue)({ campaigns })}
        />
      ),
    },
    {
      type: 'custom',
      name: 'dates',
      label: 'Dates',
      help: datesHelp,
      render: ({ id, values, setValue, error }) => (
        <RoutineDatesPicker
          id={id}
          value={values.dates}
          timeZone={timeZone}
          noneLabel={noneLabel}
          invalid={!!error}
          onChange={(dates) => scopeSetter(setValue)({ dates })}
        />
      ),
    },
  ];
}

/** What the schedule fields edit: `time` is `HH:MM`, as a time input holds it, and empty while it is being retyped. */
export interface ScheduleValues {
  every: Cadence | 'off';
  weekdays: number[];
  time: string;
  enabled: boolean;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Hours and minutes of an `HH:MM` value; null while it is empty. */
export function parseTime(time: string): { hour: number; minute: number } | null {
  const match = /^(\d{2}):(\d{2})/.exec(time);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function scheduleValues({ schedule, enabled }: { schedule: Schedule; enabled: boolean }): ScheduleValues {
  const saved = schedule ? routineWeekdays(schedule) : [];
  return {
    every: schedule?.every ?? 'off',
    weekdays: saved.length > 0 ? saved : [1],
    time: `${pad(schedule?.hour ?? 9)}:${pad(schedule?.minute ?? 0)}`,
    enabled,
  };
}

export function scheduleOf({ values, timeZone }: { values: ScheduleValues; timeZone: string }): Schedule {
  const time = parseTime(values.time);
  if (values.every === 'off' || !time) return null;
  return { every: values.every, ...time, timeZone, ...(values.every === 'week' ? { weekdays: values.weekdays } : {}) };
}

export const CADENCE_OPTIONS: FilterOption[] = [
  { value: 'off', label: 'Only when run by hand' },
  { value: 'day', label: 'Every day' },
  { value: 'weekday', label: 'Every weekday' },
  { value: 'week', label: 'On specific days' },
];

/** Monday first; the value is the day's number in the schedule, where 0 is Sunday. */
const DAYS = [
  { value: 1, name: 'Monday', short: 'Mon' },
  { value: 2, name: 'Tuesday', short: 'Tue' },
  { value: 3, name: 'Wednesday', short: 'Wed' },
  { value: 4, name: 'Thursday', short: 'Thu' },
  { value: 5, name: 'Friday', short: 'Fri' },
  { value: 6, name: 'Saturday', short: 'Sat' },
  { value: 0, name: 'Sunday', short: 'Sun' },
];

function DayPicker({ value, disabled, onChange }: { value: number[]; disabled: boolean; onChange: (days: number[]) => void }) {
  const toggle = (day: number) =>
    onChange(value.includes(day) ? value.filter((one) => one !== day) : [...value, day].sort((a, b) => a - b));
  return (
    <div role="group" aria-label="Days" className="flex gap-1">
      {DAYS.map((day) => (
        <Button
          key={day.value}
          type="button"
          aria-label={day.name}
          aria-pressed={value.includes(day.value)}
          variant={value.includes(day.value) ? 'default' : 'outline'}
          size="sm"
          disabled={disabled}
          className="h-8 min-w-0 flex-1 px-0 text-xs"
          onClick={() => toggle(day.value)}
        >
          {day.short}
        </Button>
      ))}
    </div>
  );
}

/** The Days field of the routine form, for a routine that runs on specific days. */
export function daysField<V extends ScheduleValues>(): FormViewField<V> {
  return {
    type: 'custom',
    name: 'weekdays',
    label: 'Days',
    hidden: (values) => values.every !== 'week',
    validate: (values) => (values.weekdays.length === 0 ? 'Pick at least one day.' : null),
    render: ({ values, setValue, disabled }) => (
      <DayPicker
        value={values.weekdays}
        disabled={disabled}
        onChange={(days) => (setValue as FormViewSetValue<ScheduleValues>)('weekdays', days)}
      />
    ),
  };
}

/** What Madison is asked on a later run (a routine's prompt, a follow-up's note), written with the chat composer's `/` and `@` menu. */
export function promptField<V extends Record<N, string>, N extends string>({
  name,
  label,
  placeholder,
  required,
  rows,
}: {
  name: N;
  label: string;
  placeholder: string;
  required?: boolean;
  rows?: number;
}): FormViewField<V> {
  return {
    type: 'custom',
    name,
    label,
    required,
    render: ({ id, values, setValue, error, disabled }) => (
      <CatalogField
        id={id}
        rows={rows ?? 3}
        placeholder={placeholder}
        value={values[name]}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onValueChange={(next) => (setValue as FormViewSetValue<Record<N, string>>)(name, next)}
      />
    ),
  };
}

/** The Time field of the routine and follow-up forms: any hour and minute, typed or picked. */
export function timeField<V extends { time: string }>({
  help,
  hidden,
}: {
  help: ReactNode | ((values: V) => ReactNode);
  hidden?: (values: V) => boolean;
}): FormViewField<V> {
  return {
    type: 'custom',
    name: 'time',
    label: 'Time',
    help,
    hidden,
    validate: (values) => (parseTime(values.time) ? null : 'Pick a time.'),
    render: ({ id, values, setValue, error, disabled }) => (
      <Input
        id={id}
        type="time"
        value={values.time}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        className="w-32"
        onChange={(event) => (setValue as FormViewSetValue<{ time: string }>)('time', event.target.value)}
      />
    ),
  };
}

/** "Next run Fri 6 Nov, 09:30 · America/New_York", or that the schedule is paused. */
export function nextRunCaption({ values, timeZone }: { values: ScheduleValues; timeZone: string }): string {
  const schedule = scheduleOf({ values, timeZone });
  if (!schedule || (values.every === 'week' && values.weekdays.length === 0)) return timeZone;
  const next = values.enabled ? nextRunAt(schedule, new Date()) : null;
  return next ? `Next run ${formatDateTime({ iso: next.toISOString(), timeZone })} · ${timeZone}` : `Paused · ${timeZone}`;
}
