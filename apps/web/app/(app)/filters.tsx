'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { FilterDropdown, type FilterOption } from '@/components/ui/filter-dropdown';
import { FilterToggle } from '@/components/ui/filter-panel';
import { MoreHorizontal, SlidersHorizontal } from '@/components/ui/icons';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SubNav } from '@/components/ui/sub-nav';
import { PlatformTile } from '@/libs/platform-icons';
import { ALL } from './paged-list';
import { ALL_PLATFORMS, MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS, useWatchedAccounts, type PlatformView } from './platform';

/**
 * A filter that is set: the UI kit's own tokens, so the box and its text follow light and dark together (the fixed cream and charcoal
 * pair left light text on a light box in dark). The `look-v2:` copies beat the product look's own control colours on the picker.
 */
export const ACTIVE_FILTER =
  'border-ring bg-muted text-foreground hover:bg-accent hover:text-foreground look-v2:border-ring look-v2:bg-muted look-v2:text-foreground look-v2:hover:border-ring look-v2:hover:bg-accent look-v2:data-[state=open]:bg-accent';

const SEVERITY_OPTIONS: FilterOption[] = [
  { value: ALL, label: 'All severities' },
  { value: 'critical', label: 'Critical', dot: '#ef4444' },
  { value: 'warn', label: 'Warning', dot: '#f59e0b' },
  { value: 'info', label: 'Info', dot: '#0ea5e9' },
];

/** One filter inside `FilterButton`: its name over a picker as wide as the popover. */
export function FilterField({
  label,
  value,
  options,
  unset = ALL,
  searchPlaceholder,
  onChange,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  /** The value that means "not filtered". */
  unset?: string;
  /** Turns on the search of a long list. */
  searchPlaceholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <FilterDropdown
        value={value}
        onChange={onChange}
        options={options}
        name={label}
        align="start"
        searchable={searchPlaceholder !== undefined}
        searchPlaceholder={searchPlaceholder}
        className={`w-full justify-between ${value === unset ? '' : ACTIVE_FILTER}`}
        contentClassName="w-[302px]"
      />
    </div>
  );
}

export function SeverityFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <FilterField label="Severity" value={value} options={SEVERITY_OPTIONS} onChange={onChange} />;
}

/** Swaps a list to only what staff cleared, where each item can be restored. */
export function ShowClearedToggle({ shown, onChange }: { shown: boolean; onChange: (shown: boolean) => void }) {
  return <FilterToggle label="Show cleared" checked={shown} onCheckedChange={onChange} />;
}

/** Every filter of a list behind one button, which counts the ones that are set and offers to reset them. */
export function FilterButton({ count, onReset, children }: { count: number; onReset: () => void; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className={count > 0 ? ACTIVE_FILTER : undefined}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden /> Filters{count > 0 ? ` · ${count}` : ''}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 space-y-3">
          {children}
        </PopoverContent>
      </Popover>
      {count > 0 ? (
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onReset}>
          Reset
        </Button>
      ) : null}
    </div>
  );
}

export interface ListAction {
  label: string;
  disabled?: boolean;
  onSelect: () => void;
}

/** Puts away every item on the page that can be; `Show cleared` lists them again. */
export const clearAllAction = ({ count, onClear }: { count: number; onClear: () => void }): ListAction => ({
  label: count > 0 ? `Clear all (${count})` : 'Clear all',
  disabled: count === 0,
  onSelect: onClear,
});

/** What can be done with a whole list, out of the way of its filters. */
export function ListActions({ actions }: { actions: ListAction[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label="More on this list">
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem key={action.label} disabled={action.disabled} onSelect={action.onSelect}>
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Which ad platform the whole page shows. With one platform there is nothing to choose, so it is not there. */
export function PlatformTabs({ value, onChange }: { value: PlatformView; onChange: (value: PlatformView) => void }) {
  const platforms = [...new Set(useWatchedAccounts().map(({ platform }) => platform))];
  if (platforms.length < 2) return null;
  return (
    <SubNav<PlatformView>
      aria-label="Ad platform"
      variant="pill"
      size="sm"
      value={value}
      onChange={onChange}
      items={[
        { value: ALL_PLATFORMS, label: 'All' },
        ...platforms.map((platform) => ({
          value: platform,
          label: MADISON_PLATFORM_LABELS[platform],
          leading: <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="sm" />,
        })),
      ]}
    />
  );
}
