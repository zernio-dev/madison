'use client';

import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { useTheme } from 'next-themes';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';

import { DropdownMenuRadioGroup } from '@/components/ui/dropdown-menu';
import { Monitor, Moon, Sun } from '@/components/ui/icons';

type ThemeChoice = 'light' | 'dark' | 'system';

const CHOICES: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

const isChoice = (theme: string | undefined): theme is ThemeChoice => theme === 'light' || theme === 'dark' || theme === 'system';

/** The kept choice. Before the first drawing on the client it is not known (it lives in the browser): nothing is marked then. */
function useThemeChoice() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return { choice: mounted && isChoice(theme) ? theme : undefined, setTheme };
}

/** The menu moves up and down only; along this row the left and right arrows move too. */
function moveAlongRow(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  items[(index + step + items.length) % items.length]?.focus();
}

/**
 * Light, dark or the system's look, as one row of the account menu: the word Theme, then the three looks as icons. Each icon is a
 * radio item of the menu (`menuitemradio`, named for the screen reader). A pick keeps the menu open, so the new look shows at once.
 * The choice is kept in this browser (`ThemeProvider`).
 */
export function ThemeMenuRow() {
  const { choice, setTheme } = useThemeChoice();
  const labelId = useId();
  return (
    <div className="look-v2:px-1.5 flex items-center justify-between gap-2 px-2 py-1">
      <span id={labelId} className="text-sm text-foreground">
        Theme
      </span>
      <DropdownMenuRadioGroup
        aria-labelledby={labelId}
        value={choice ?? ''}
        onValueChange={(value) => {
          if (isChoice(value)) setTheme(value);
        }}
        onKeyDown={moveAlongRow}
        className="flex items-center gap-0.5 rounded-md border border-border bg-muted/50 p-0.5"
      >
        {CHOICES.map(({ value, label, icon: Icon }) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            aria-label={label}
            title={label}
            textValue={label}
            onSelect={(event) => event.preventDefault()}
            className="inline-flex size-7 cursor-default items-center justify-center rounded-[5px] text-muted-foreground outline-hidden transition-colors select-none hover:text-foreground focus:bg-accent focus:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-xs data-[state=checked]:ring-1 data-[state=checked]:ring-border"
          >
            <Icon aria-hidden className="size-4" />
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}
