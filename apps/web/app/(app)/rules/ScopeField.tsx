'use client';

import { useQuery } from '@tanstack/react-query';
import { FilterDropdown, type FilterOption } from '@/components/ui/filter-dropdown';
import { Label } from '@/components/ui/label';
import { ErrorMark } from '@/components/ui/marks';
import type { RuleScope } from '@madison/core/madison/user-rules/contract';
import type { ScopeObjects } from '@madison/core/madison/user-rules/scope-objects';
import { MADISON_QUERY_KEY, getJson } from '../paged-list';

type ScopeLevel = 'campaign' | 'adSet' | 'ad';

/** The names of the objects of one ad account. Zernio's list changes slowly, so five minutes is fresh enough. */
const scopeQuery = ({ customerId, level, enabled }: { customerId: string; level: ScopeLevel; enabled: boolean }) => ({
  queryKey: [...MADISON_QUERY_KEY, 'rule-scope', customerId, level],
  queryFn: () => getJson<ScopeObjects>(`/api/rules/scope?customerId=${encodeURIComponent(customerId)}&level=${level}`),
  staleTime: 5 * 60 * 1000,
  retry: false,
  enabled,
});

/** A picked id that the list does not hold (removed since, or not synced yet) stays in the choice, by its id. */
function optionsOf({
  data,
  picked,
  level,
}: {
  data: ScopeObjects | undefined;
  picked: readonly string[];
  level: ScopeLevel;
}): FilterOption[] {
  const listed = (data?.objects ?? []).map(({ id, name, campaign }) => ({
    value: id,
    label: name,
    // The id is searchable, so a person can paste one from Zernio.
    keywords: `${id} ${campaign ?? ''}`,
    ...(level !== 'campaign' && campaign ? { hint: campaign } : {}),
  }));
  const known = new Set(listed.map(({ value }) => value));
  return [...listed, ...picked.filter((id) => !known.has(id)).map((id) => ({ value: id, label: id }))];
}

function Picker({
  customerId,
  level,
  label,
  caption,
  noun,
  values,
  onChange,
  disabled,
}: {
  customerId: string;
  level: ScopeLevel;
  label: string;
  /** What the picked ones are for, as the label of a field: the button shows only their names. */
  caption: string;
  noun: string;
  values: string[];
  onChange: (values: string[]) => void;
  disabled: boolean;
}) {
  const list = useQuery(scopeQuery({ customerId, level, enabled: true }));
  return (
    <div className="flex flex-col gap-1" role="group" aria-label={caption}>
      <Label asChild>
        <span aria-hidden>{caption}</span>
      </Label>
      <FilterDropdown
        multiple
        searchable
        align="start"
        label={label}
        countLabel={(count) => `${count} ${noun}${count === 1 ? '' : 's'}`}
        searchPlaceholder={`Search ${noun}s`}
        contentClassName="w-80 max-w-[calc(100vw-32px)]"
        emptyText={list.isPending ? 'Loading…' : `No ${noun}s found.`}
        options={optionsOf({ data: list.data, picked: values, level })}
        values={values}
        onValuesChange={onChange}
        disabled={disabled}
        className="w-full justify-between text-sm"
      />
      {list.error ? (
        <p role="alert" className="type-caption text-foreground">
          <ErrorMark />
          Could not read the {noun}s from Zernio: {list.error.message}
        </p>
      ) : list.data?.cut ? (
        <p className="type-caption text-muted-foreground">This ad account has more {noun}s than are listed. Search by name or id.</p>
      ) : null}
    </div>
  );
}

/**
 * Which campaigns, ad sets and ads a rule looks at, picked by name. Nothing picked is all of them. An ad set can only be picked for a
 * rule on ad sets or ads, and an ad for a rule on ads.
 */
export function ScopeField({
  value,
  onChange,
  customerId,
  level,
  disabled,
}: {
  value: RuleScope;
  onChange: (scope: RuleScope) => void;
  customerId: string;
  level: string;
  disabled: boolean;
}) {
  const set = (edit: Partial<RuleScope>) => onChange({ ...value, ...edit });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Picker
        customerId={customerId}
        level="campaign"
        label="All campaigns"
        caption="Only these campaigns"
        noun="campaign"
        values={value.campaignIds}
        onChange={(campaignIds) => set({ campaignIds })}
        disabled={disabled}
      />
      <Picker
        customerId={customerId}
        level="campaign"
        label="No campaign left out"
        caption="Leave out these campaigns"
        noun="campaign"
        values={value.excludedCampaignIds}
        onChange={(excludedCampaignIds) => set({ excludedCampaignIds })}
        disabled={disabled}
      />
      {level === 'adset' || level === 'ad' ? (
        <Picker
          customerId={customerId}
          level="adSet"
          label="All ad sets"
          caption="Only these ad sets"
          noun="ad set"
          values={value.adSetIds}
          onChange={(adSetIds) => set({ adSetIds })}
          disabled={disabled}
        />
      ) : null}
      {level === 'ad' ? (
        <Picker
          customerId={customerId}
          level="ad"
          label="All ads"
          caption="Only these ads"
          noun="ad"
          values={value.adIds}
          onChange={(adIds) => set({ adIds })}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}
