"use client";

import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Check, type LucideIcon } from '@/components/ui/icons';
import { Count } from '@/components/ui/count';
import { Tooltip } from '@/components/ui/tooltip';
import { ResponsiveLabel } from '@/components/ui/responsive-label';
import { cn } from '@/libs/design-system';

export interface SubNavItem<T extends string> {
  value: T;
  label: string;
  /** Replaces `label` on phones, e.g. "New" for "New campaign". */
  shortLabel?: string;
  icon?: LucideIcon;
  /** Drawn before the label in place of `icon`, e.g. an account's photo on a tab per account. */
  leading?: ReactNode;
  /** A hover and focus hint in place of the native title, e.g. an icon-only account tab's handle and profile. */
  tooltip?: ReactNode;
  count?: number;
  /** `primary` turns the count into a filled coral badge, for unread or needs-attention counts. */
  countTone?: 'muted' | 'primary';
  /** Shows only the icon; the label becomes its aria-label and title. */
  iconOnly?: boolean;
  disabled?: boolean;
  /** Tooltip, e.g. why the item is disabled. */
  title?: string;
}

/**
 * `choice` looks like `pill` until picked; use it where the pill is a form value (a key's permission, a role), not for views or filters.
 * It is a radio group (role="radiogroup", arrow keys move the pick) and the picked one carries a check.
 */
type SubNavVariant = 'underline' | 'pill' | 'choice';
type SubNavSize = 'sm' | 'md';

const focusRing = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background';

/** `choice` shares the pill's frame, sizes and ring; only its picked state differs (itemClass). */
type SubNavFrame = Exclude<SubNavVariant, 'choice'>;

const containerClass: Record<SubNavFrame, string> = {
  underline: 'flex items-center border-b border-border',
  pill: 'inline-flex items-center gap-0.5 rounded-md border border-input bg-card p-0.5 look-v2:gap-1 look-v2:border-0 look-v2:bg-transparent look-v2:p-0',
};

const itemClass: Record<SubNavVariant, { base: string; active: string; idle: string }> = {
  underline: {
    base: '-mb-px border-b-2 border-transparent font-medium look-v2:font-normal',
    active: 'text-foreground',
    idle: 'text-muted-foreground hover:text-foreground',
  },
  pill: {
    base: 'rounded-sm font-medium look-v2:rounded-none look-v2:font-normal',
    active: 'bg-muted text-foreground look-v2:bg-transparent',
    idle: 'text-muted-foreground hover:text-foreground',
  },
  // A pill that is a form value: under the new look the picked one is filled like a checked switch or checkbox. With only the
  // faint ring it read as an unpicked button, and many people clicked the picked "Read and write" in New API key again.
  // The fill alone still read as a dark button, and people clicked the picked pill again, so the picked one also carries a check.
  choice: {
    base: 'rounded-sm font-medium look-v2:rounded-none look-v2:font-normal',
    active: 'bg-muted text-foreground look-v2:bg-foreground look-v2:text-background',
    idle: 'text-muted-foreground hover:text-foreground',
  },
};

/** The active item's mark, one element per SubNav that slides to the item picked: the underline, or the pill's border under the new look. */
const indicatorClass: Record<SubNavFrame, string> = {
  underline: 'pointer-events-none absolute inset-x-0 -bottom-0.5 h-0.5 bg-foreground',
  pill: 'pointer-events-none absolute inset-0 hidden ring-1 ring-inset ring-border look-v2:block',
};

const INDICATOR_SLIDE = { type: 'spring', stiffness: 600, damping: 42 } as const;

const sizeClass: Record<SubNavFrame, Record<SubNavSize, string>> = {
  underline: { sm: 'look-v2:h-(--size-control-sm) look-v2:px-2 look-v2:text-sm h-8 px-2.5 text-xs', md: 'look-v2:h-(--size-control-md) look-v2:px-2 h-9 px-3 text-sm' },
  // Item heights plus the group's p-0.5 and border make the group h-8 / h-9, so it lines up with buttons and inputs. The new look drops the group frame, so each item takes a control height itself.
  pill: { sm: 'h-6.5 px-2 text-xs look-v2:h-(--size-control-sm) look-v2:px-1.5 look-v2:text-sm', md: 'look-v2:h-(--size-control-md) look-v2:px-2 h-7.5 px-2.5 text-sm' },
};

/** Section tabs (`underline`, role="tablist"), a segmented control (`pill`, toggle buttons) or a form value (`choice`, radios). */
export function SubNav<T extends string>({
  items,
  value,
  onChange,
  variant = 'underline',
  size = 'md',
  rule = true,
  thickMark = false,
  className,
  'aria-label': ariaLabel,
}: {
  items: SubNavItem<T>[];
  /** The active item; none is marked while undefined. */
  value?: T;
  onChange: (value: T) => void;
  variant?: SubNavVariant;
  size?: SubNavSize;
  /** Underline tabs only: false drops the rule under the row, for tabs that stand alone (the picked tab keeps its line). */
  rule?: boolean;
  /** Underline tabs only: a 3px mark under the picked tab instead of 2px, for tabs of pictures where a hairline gets lost. */
  thickMark?: boolean;
  className?: string;
  'aria-label'?: string;
}) {
  const isTabs = variant === 'underline';
  const isChoice = variant === 'choice';
  const styles = itemClass[variant];
  const frame: SubNavFrame = variant === 'choice' ? 'pill' : variant;
  const indicatorId = useId();
  const reduceMotion = useReducedMotion();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // A radio group is one tab stop: the picked radio, or the first enabled one while none is picked.
  const enabled = items.flatMap((item, index) => (item.disabled ? [] : [index]));
  const pickedIndex = items.findIndex((item) => item.value === value && !item.disabled);
  const tabStop = pickedIndex >= 0 ? pickedIndex : enabled[0];

  // Arrow keys move between tabs and between choices (picking as they go), as the ARIA tabs and radio group patterns do.
  const moveWithArrows = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || enabled.length === 0) return;
    event.preventDefault();
    const at = enabled.indexOf(index);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    buttons.current[next]?.focus();
    onChange(items[next].value);
  };

  return (
    <div role={isTabs ? 'tablist' : isChoice ? 'radiogroup' : 'group'} aria-label={ariaLabel} className={cn(containerClass[frame], isTabs && !rule && 'border-b-0', className)}>
      {items.map((item, index) => {
        const active = item.value === value;
        // The picked choice's check takes the place of its icon, except on an icon-only choice, where the icon is the label.
        const checked = isChoice && active && !item.iconOnly;
        const Icon = checked ? Check : item.icon;
        const button = (
          <button
            key={item.value}
            ref={(button) => { buttons.current[index] = button; }}
            type="button"
            role={isTabs ? 'tab' : isChoice ? 'radio' : undefined}
            aria-selected={isTabs ? active : undefined}
            aria-checked={isChoice ? active : undefined}
            aria-pressed={isTabs || isChoice ? undefined : active}
            tabIndex={isChoice ? (index === tabStop ? 0 : -1) : undefined}
            onKeyDown={isChoice || isTabs ? (event) => moveWithArrows(event, index) : undefined}
            aria-label={item.iconOnly ? item.label : undefined}
            title={item.tooltip ? undefined : item.title ?? (item.iconOnly ? item.label : undefined)}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={cn(
              'relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap transition-colors',
              focusRing,
              styles.base,
              sizeClass[frame][size],
              // Pressed: an idle item tints while held, so a quick switch between sections shows each click landed.
              active ? styles.active : cn(styles.idle, 'not-disabled:active:bg-foreground/10'),
              item.iconOnly && 'aspect-square px-0 look-v2:px-0',
              // A leading picture (an account photo) carries a logo that hangs past its corner: the item grows around it so the logo clears the rule.
              item.leading && 'h-auto p-1.5 pb-2 look-v2:h-auto look-v2:px-1.5',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            {active && (
              <motion.span
                aria-hidden
                layoutId={indicatorId}
                transition={reduceMotion ? { duration: 0 } : INDICATOR_SLIDE}
                className={cn(indicatorClass[frame], isTabs && thickMark && 'h-0.75')}
              />
            )}
            {item.leading && !checked ? item.leading : Icon && <Icon aria-hidden className={cn('size-4', checked && '-ml-0.5')} />}
            {!item.iconOnly && <ResponsiveLabel label={item.label} shortLabel={item.shortLabel} />}
            {item.count !== undefined && !item.iconOnly && <SubNavCount count={item.count} tone={item.countTone ?? 'muted'} onFill={active && variant === 'choice'} />}
          </button>
        );
        return item.tooltip ? <Tooltip key={item.value} delay={200} className="max-w-64" content={item.tooltip}>{button}</Tooltip> : button;
      })}
    </div>
  );
}

/** `onFill`: on a picked `choice` pill, which the new look fills dark, a muted count takes the pill's own text color, dimmed. */
function SubNavCount({ count, tone, onFill }: { count: number; tone: 'muted' | 'primary'; onFill: boolean }) {
  if (tone === 'muted') return <span className={cn('tabular-nums text-muted-foreground', onFill && 'look-v2:text-current look-v2:opacity-70')}>{count}</span>;
  return <Count count={count} tone="brand" />;
}
