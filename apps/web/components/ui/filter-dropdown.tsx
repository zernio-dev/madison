"use client";

/**
 * FilterDropdown - THE filter dropdown for the entire dashboard.
 *
 * All filter dropdowns must use this. No exceptions.
 *
 * Icon types (all optional, pick one):
 * - platform: renders its PlatformTile (the bare glyph in today's look)
 * - dot: renders a color dot
 * - emoji: renders a text character
 *
 * Set searchable=true for dropdowns with many options (e.g. profiles).
 * Set multiple (with values, onValuesChange and label) for a filter that takes several options.
 */

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check, User } from '@/components/ui/icons';
import { ListSearchInput, matchesListSearch } from '@/components/ui/list-search';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { PlatformMark } from '@/libs/platform-icons';
import { FlagTile } from '@/components/ui/flag-tile';
import { AiAssistantIcon } from '@/components/ui/entity-icons';
import { FilterRowTrigger } from '@/components/ui/filter-panel';
import { VirtualList, type VirtualListHandle } from '@/components/ui/virtual-list';
import { cn } from '@/libs/utils/cn';

export interface FilterOption<V extends string = string> {
  value: V;
  label: string;
  platform?: string;
  dot?: string;
  emoji?: string;
  /** ISO code: the option leads with the country's flag. */
  country?: string;
  /** AI assistant id: the option leads with the assistant's brand mark. */
  assistant?: string;
  /**
   * Optional lucide-react (or compatible) icon component. Used by the
   * analytics metric switcher so each option (Likes / Comments / etc.)
   * carries a familiar glyph next to the label. Rendered at the same
   * 3.5x3.5 size as the other icon variants for visual parity.
   */
  icon?: React.ComponentType<{ className?: string }>;
  hint?: string;
  /** A small tag right after the label, here and on the trigger once chosen (the "Zernio" tag of an ad account by Zernio). */
  tag?: React.ReactNode;
  /** A line under the option, where the list has room for it (the form select). */
  description?: string;
  keywords?: string;
  disabled?: boolean;
  /** Options sharing a group sit under its label; keep each group's options next to each other. */
  group?: string;
  actions?: FilterOptionAction[];
}

export interface FilterOptionAction {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
  danger?: boolean;
}

interface SingleSelect {
  multiple?: false;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  /** Muted text before the chosen option on the trigger, e.g. "State:". */
  prefix?: string;
  /** What the filter narrows by ("Platform"): screen readers hear "Platform: Instagram", the trigger still shows only the value. */
  name?: string;
}

interface MultiSelect<V extends string> {
  multiple: true;
  values: readonly V[];
  onValuesChange: (values: V[]) => void;
  /** The pill text while nothing is selected, e.g. "All statuses". */
  label: string;
  selectAll?: boolean;
  /** The pill text while several are selected, e.g. "3 campaigns"; defaults to the label and the count. */
  countLabel?: (count: number) => React.ReactNode;
  /** The pill text whatever is selected, for a picker whose picks already show beside it as chips. */
  fixedLabel?: string;
  /** Leads each option with a checkbox instead of marking the picked ones with a trailing check. */
  checkboxes?: boolean;
}

type FilterDropdownProps<V extends string> = (SingleSelect | MultiSelect<V>) & {
  options: FilterOption<V>[];
  /** The trigger's id, so a form label names it. */
  id?: string;
  align?: 'start' | 'end';
  className?: string;
  /** `row` draws the trigger as a sidebar row: the prefix on the left, the chosen option on the right, no border. */
  variant?: 'control' | 'row';
  /** Show a search input at the top of the dropdown */
  searchable?: boolean;
  searchPlaceholder?: string;
  onSearchChange?: (term: string) => void;
  /** The server search behind `onSearchChange`, so a typed term reads "Searching…" or a retryable failure instead of "No results". */
  searchStatus?: SearchStatus;
  /** Replaces the menu's default width, e.g. for options with long labels. */
  contentClassName?: string;
  /** Replaces the option list's default height cap (`max-h-none` to show every option at once). */
  listClassName?: string;
  /** Highlights the pill while the filter narrows the list; a multi-select does this by itself. */
  active?: boolean;
  emptyText?: string;
  footer?: (close: () => void) => React.ReactNode;
  disabled?: boolean;
};


function matchesSearch(option: FilterOption, term: string): boolean {
  return matchesListSearch(`${option.label} ${option.keywords ?? ''}`, term);
}

export function OptionIcon({ opt }: { opt: FilterOption }) {
  if (opt.platform) return <PlatformMark platform={opt.platform} />;
  // Two looks: the new look drops the colour dot for a neutral person icon; today's look keeps the dot.
  if (opt.dot) return (
    <>
      <span className="w-2 h-2 rounded-full shrink-0 look-v2:hidden" style={{ backgroundColor: opt.dot }} />
      <User className="hidden size-4 shrink-0 text-muted-foreground look-v2:block" aria-hidden />
    </>
  );
  if (opt.country) return <FlagTile country={opt.country} />;
  if (opt.assistant) return <AiAssistantIcon assistant={opt.assistant} size="md" />;
  if (opt.emoji) return <span className="text-xs shrink-0">{opt.emoji}</span>;
  if (opt.icon) {
    const Icon = opt.icon;
    return <Icon className="size-4 shrink-0" />;
  }
  return null;
}

function triggerLabel<V extends string>(props: FilterDropdownProps<V>): { text: React.ReactNode; icon?: FilterOption<V>; tag?: React.ReactNode } {
  if (!props.multiple) {
    const selected = props.options.find(o => o.value === props.value);
    return { text: selected?.label || props.label || props.value, icon: selected, tag: selected?.tag };
  }
  if (props.fixedLabel) return { text: props.fixedLabel };
  if (props.values.length === 1) {
    const selected = props.options.find(o => o.value === props.values[0]);
    return { text: selected?.label ?? props.label, icon: selected };
  }
  if (props.values.length > 1) return { text: props.countLabel?.(props.values.length) ?? `${props.label} (${props.values.length})` };
  return { text: props.label };
}

function OptionActions({ actions, onAction }: { actions: FilterOptionAction[]; onAction: (action: FilterOptionAction) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100">
      {actions.map(action => (
        <button
          key={action.label}
          type="button"
          title={action.label}
          aria-label={action.label}
          onClick={(event) => {
            event.stopPropagation();
            onAction(action);
          }}
          className={cn(
            "rounded-sm p-1 transition-colors",
            action.danger ? "text-danger/50 hover:text-danger" : "text-muted-foreground/50 hover:text-muted-foreground"
          )}
        >
          <action.icon className="w-3.5 h-3.5" />
        </button>
      ))}
    </span>
  );
}

function OptionRow<V extends string>({ opt, selected, checkbox, onSelect, onAction }: {
  opt: FilterOption<V>;
  selected: boolean;
  checkbox: boolean;
  onSelect: (event: Event) => void;
  onAction: (action: FilterOptionAction) => void;
}) {
  return (
    <DropdownMenuItem
      disabled={opt.disabled}
      onSelect={onSelect}
      role={checkbox ? 'menuitemcheckbox' : undefined}
      aria-checked={checkbox ? selected : undefined}
      className={cn("group gap-2", selected && !checkbox && 'bg-muted font-medium')}
    >
      {checkbox && <Checkbox checked={selected} tabIndex={-1} aria-hidden className="pointer-events-none" />}
      <OptionIcon opt={opt} />
      <span className={cn("flex min-w-0 items-center gap-1.5", !opt.hint && "flex-auto")}>
        <span className="min-w-0 truncate" title={opt.label}>{opt.label}</span>
        {opt.tag}
      </span>
      {/* The hint takes only the room the name leaves (zero basis) and shows whole or not at all: when it no
          longer fits it wraps onto a clipped second line, so the name is the last thing to truncate. */}
      {opt.hint && (
        <span data-slot="option-hint" className="flex h-[1lh] min-w-0 flex-1 flex-wrap overflow-hidden text-2xs font-normal text-muted-foreground tabular-nums" title={opt.hint}>
          {/* A zero-width, full-height spacer holds the first line, so a hint too wide for it wraps (and hides) instead of overflowing. */}
          <span aria-hidden className="h-full flex-1" />
          <span className="whitespace-nowrap">{opt.hint}</span>
        </span>
      )}
      {selected && !checkbox && <Check className="size-4 shrink-0 text-foreground" />}
      {opt.actions && <OptionActions actions={opt.actions} onAction={onAction} />}
    </DropdownMenuItem>
  );
}

function SelectAllRow({ count, filtering, clearable, onSelectAll, onClear }: {
  count: number;
  filtering: boolean;
  clearable: boolean;
  onSelectAll: () => void;
  onClear: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
      <Button type="button" variant="link" size="inline" className="text-xs font-normal look-v2:text-subtle-foreground look-v2:hover:text-foreground" onClick={onSelectAll}>
        {filtering ? `Select filtered (${count})` : `Select all (${count})`}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={!clearable} onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

/**
 * Past this many options a searchable list mounts only the rows in view: a workspace can have tens of thousands of ad
 * accounts, and drawing every one froze the menu on open.
 */
export const VIRTUALIZE_OPTIONS_OVER = 200;
const OPTION_ROW_PX = 32;

export interface SearchStatus {
  searching: boolean;
  failed: boolean;
  retry: () => void;
}

/** Which status line a server-searched list shows for `term`, if any: a failure wins over a search in flight. */
export function readSearchStatusLine(term: string, status?: SearchStatus): 'failed' | 'searching' | null {
  if (!term.trim() || !status) return null;
  if (status.failed) return 'failed';
  return status.searching ? 'searching' : null;
}

export function FilterDropdown<V extends string = string>(props: FilterDropdownProps<V>) {
  const { options, align = 'end', className, variant = 'control', searchable, searchPlaceholder = 'Filter...', contentClassName, listClassName, emptyText, footer, disabled } = props;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const optionListRef = useRef<HTMLDivElement>(null);
  const virtualListRef = useRef<VirtualListHandle>(null);
  const trigger = triggerLabel(props);
  const active = props.active ?? (props.multiple === true && props.values.length > 0);
  const isSelected = (value: V) => (props.multiple ? props.values.includes(value) : props.value === value);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) return;
    setSearch('');
    props.onSearchChange?.('');
  };
  const close = () => changeOpen(false);
  const choose = (event: Event, value: V) => {
    if (!props.multiple) {
      props.onChange(value);
      return;
    }
    // A multi-select stays open while options are toggled.
    event.preventDefault();
    props.onValuesChange(isSelected(value) ? props.values.filter(v => v !== value) : [...props.values, value]);
  };
  const runAction = (action: FilterOptionAction) => {
    close();
    action.onSelect();
  };

  const filtered = search ? options.filter(o => matchesSearch(o, search)) : options;
  const virtualized = !!searchable && filtered.length > VIRTUALIZE_OPTIONS_OVER;
  // A new search starts the windowed list at its first match, so Enter (first mounted row) picks the best match.
  useEffect(() => { virtualListRef.current?.scrollToIndex(0, 'start'); }, [search]);
  const selectFiltered = () => {
    if (!props.multiple) return;
    const missing = filtered.map(o => o.value).filter(value => !props.values.includes(value));
    props.onValuesChange([...props.values, ...missing]);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (virtualized && event.key !== 'Enter') {
      // Only the rows in view are mounted: scroll the wanted end into the window, then focus it.
      virtualListRef.current?.focusIndex(event.key === 'ArrowUp' ? filtered.length - 1 : 0);
      return;
    }
    const items = optionListRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    const item = event.key === 'ArrowUp' ? items?.[items.length - 1] : items?.[0];
    if (event.key === 'Enter') {
      item?.click();
    } else {
      item?.focus();
    }
  };

  const renderOption = (opt: FilterOption<V>, index: number) => (
    <React.Fragment key={opt.value}>
      {opt.group && opt.group !== filtered[index - 1]?.group && <DropdownMenuLabel className="type-eyebrow">{opt.group}</DropdownMenuLabel>}
      <OptionRow
        opt={opt}
        selected={isSelected(opt.value)}
        checkbox={props.multiple === true && !!props.checkboxes}
        onSelect={(event) => choose(event, opt.value)}
        onAction={runAction}
      />
    </React.Fragment>
  );

  return (
    <DropdownMenu open={open && !disabled} onOpenChange={changeOpen}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {variant === 'row' ? (
          <FilterRowTrigger
            data-slot="filter-trigger"
            data-active={active || undefined}
            label={props.multiple ? props.label : props.prefix}
            icon={trigger.icon && <OptionIcon opt={trigger.icon} />}
            value={trigger.tag ? <span className="flex min-w-0 items-center gap-1.5"><span className="min-w-0 truncate">{trigger.text}</span>{trigger.tag}</span> : trigger.text}
            className={className}
          />
        ) : (
          <button
            id={props.id}
            type="button"
            data-slot="filter-trigger"
            data-active={active || undefined}
            aria-label={!props.multiple && props.name && trigger.text ?`${props.name}: ${trigger.text}` : undefined}
            className={cn(
              "look-v2:h-(--size-control-md) look-v2:px-2 look-v2:text-sm look-v2:border-input look-v2:text-foreground look-v2:hover:border-input look-v2:hover:bg-accent look-v2:data-[state=open]:bg-accent look-v2:data-active:bg-muted look-v2:focus-visible:border-ring look-v2:focus-visible:ring-0 look-v2:focus-visible:ring-offset-0 flex h-9 shrink-0 items-center gap-1.5 rounded-md border bg-card px-3 text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50",
              active ? "border-ring text-foreground" : "border-input text-muted-foreground hover:border-ring hover:text-foreground",
              className
            )}
          >
            {trigger.icon && <OptionIcon opt={trigger.icon} />}
            {!props.multiple && props.prefix && <span className="shrink-0 text-muted-foreground">{props.prefix}</span>}
            <span className="min-w-0 truncate">{trigger.text}</span>
            {trigger.tag}
            <ChevronDown className="size-3 text-muted-foreground/70 look-v2:size-4 look-v2:text-muted-foreground" />
          </button>
        )}
      </DropdownMenuTrigger>
      {/* Without a caller width, a searchable list grows past its minimum for long names with a hint or a tag ("Test Google" and its tag read "Test …"). */}
      <DropdownMenuContent align={align} className={cn(searchable && (contentClassName ? 'w-[228px] max-w-[calc(100vw-32px)]' : 'min-w-[228px] max-w-[min(20rem,calc(100vw-32px))]'), contentClassName)}>
        {searchable && (
          <ListSearchInput
            value={search}
            onValueChange={(next) => {
              setSearch(next);
              props.onSearchChange?.(next);
            }}
            placeholder={searchPlaceholder}
            autoFocus
            onClick={e => e.stopPropagation()}
            onKeyDown={handleSearchKeyDown}
          />
        )}
        {props.multiple && props.selectAll && filtered.length > 0 && (
          <SelectAllRow
            count={filtered.length}
            filtering={search !== ''}
            clearable={props.values.length > 0}
            onSelectAll={selectFiltered}
            onClear={() => props.onValuesChange([])}
          />
        )}
        <div ref={optionListRef} className={cn(!virtualized && 'max-h-72 overflow-y-auto', !virtualized && listClassName)}>
          {virtualized ? (
            <VirtualList
              handle={virtualListRef}
              items={filtered}
              getKey={(opt) => opt.value}
              estimateSize={OPTION_ROW_PX}
              className={cn('max-h-72', listClassName)}
              renderItem={(opt, index) => renderOption(opt, index)}
            />
          ) : filtered.map(renderOption)}
          {readSearchStatusLine(search, props.searchStatus) === 'failed' ? (
            <DropdownMenuItem onSelect={(event) => { event.preventDefault(); props.searchStatus?.retry(); }} className="text-muted-foreground">
              Couldn&apos;t search: try again
            </DropdownMenuItem>
          ) : filtered.length === 0 && (searchable || emptyText) && (
            <div className="px-3 py-2 text-xs text-muted-foreground look-v2:text-sm">
              {!search && emptyText ? emptyText : readSearchStatusLine(search, props.searchStatus) === 'searching' ? 'Searching…' : 'No results'}
            </div>
          )}
        </div>
        {footer && <div className="mt-1 border-t border-border">{footer(close)}</div>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
