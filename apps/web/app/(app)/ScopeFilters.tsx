'use client';

import type { FeedResponse } from '@madison/core/madison';
import { FilterDropdown, type FilterOption } from '@/components/ui/filter-dropdown';
import { ACTIVE_FILTER, FilterField } from './filters';
import { ALL } from './paged-list';
import { usePlatform } from './platform';

const WINDOW_OPTIONS: FilterOption[] = [
  { value: '1', label: 'Today' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: ALL, label: 'All time' },
];

/** What each ad platform calls its levels; with both platforms in view the filters keep Google's words. */
const PLATFORM_TERMS: Record<'google' | 'meta', { adGroup: string; adGroups: string }> = {
  google: { adGroup: 'Ad group', adGroups: 'ad groups' },
  meta: { adGroup: 'Ad set', adGroups: 'ad sets' },
};

export interface Scope {
  days: string;
  campaignId: string;
  adGroupId?: string;
}

/** The dates of a list, always in view beside its other filters. `defaultDays` is the window the tab opens on; anything else reads as a filter that is set. */
export function DaysFilter({ value, defaultDays, onChange }: { value: string; defaultDays: string; onChange: (days: string) => void }) {
  return (
    <FilterDropdown
      value={value}
      onChange={onChange}
      options={WINDOW_OPTIONS}
      align="start"
      className={value === defaultDays ? undefined : ACTIVE_FILTER}
    />
  );
}

/** The campaign (and with `adGroups` the ad group) a list is narrowed to, the same fields in every tab's filters. */
export function ScopeFields({
  scopes,
  value,
  onChange,
  adGroups = false,
}: {
  scopes: FeedResponse['scopes'] | undefined;
  value: Omit<Scope, 'days'>;
  onChange: (patch: Partial<Scope>) => void;
  adGroups?: boolean;
}) {
  const terms = PLATFORM_TERMS[usePlatform() === 'meta' ? 'meta' : 'google'];
  const campaignOptions: FilterOption[] = [
    { value: ALL, label: 'All campaigns' },
    ...(scopes?.campaigns ?? []).map(({ id, name }) => ({ value: id, label: name })),
  ];
  const adGroupOptions: FilterOption[] = [
    { value: ALL, label: `All ${terms.adGroups}` },
    ...(scopes?.adGroups ?? [])
      .filter((adGroup) => value.campaignId === ALL || adGroup.campaignId === value.campaignId)
      .map(({ id, name }) => ({ value: id, label: name })),
  ];
  return (
    <>
      <FilterField
        label="Campaign"
        value={value.campaignId}
        options={campaignOptions}
        searchPlaceholder="Find a campaign..."
        onChange={(campaignId) => onChange({ campaignId, ...(adGroups ? { adGroupId: ALL } : {}) })}
      />
      {adGroups ? (
        <FilterField
          label={terms.adGroup}
          value={value.adGroupId ?? ALL}
          options={adGroupOptions}
          searchPlaceholder={`Find an ${terms.adGroup.toLowerCase()}...`}
          onChange={(adGroupId) => onChange({ adGroupId })}
        />
      ) : null}
    </>
  );
}
