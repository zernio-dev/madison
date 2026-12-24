'use client';

import { useEffect, type ReactNode } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { textareaClassName } from '@/components/ui/textarea';
import { cn } from '@/libs/utils/cn';
import { CatalogChip, CatalogIcon } from './CatalogChip';
import { splitTokens, type CatalogEntry } from './catalog-tokens';
import { TokenField, type TokenFieldProps } from './TokenField';
import { useCatalog, useCatalogMenu, type CatalogMenuState } from './use-catalog-menu';

function sectionsOf(entries: CatalogEntry[]): Array<{ group: string; rows: Array<{ entry: CatalogEntry; index: number }> }> {
  const sections: Array<{ group: string; rows: Array<{ entry: CatalogEntry; index: number }> }> = [];
  entries.forEach((entry, index) => {
    const last = sections.at(-1);
    if (last && last.group === entry.group) last.rows.push({ entry, index });
    else sections.push({ group: entry.group, rows: [{ entry, index }] });
  });
  return sections;
}

function CatalogList({ menu }: { menu: CatalogMenuState }) {
  const activeId = menu.optionId(menu.activeIndex);
  useEffect(() => {
    document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  return (
    <div
      role="listbox"
      id={menu.listId}
      aria-label={menu.kind === 'command' ? 'Skills and tools' : 'Products, records, assets, skills and knowledge'}
      className="max-h-72 overflow-y-auto"
    >
      {sectionsOf(menu.entries).map((section) => (
        <div key={section.group} role="group" aria-label={section.group || undefined}>
          {section.group ? (
            <p aria-hidden className="type-eyebrow px-1.5 pb-0.5 pt-1.5">
              {section.group}
            </p>
          ) : null}
          {section.rows.map(({ entry, index }) => (
            <div
              key={entry.token}
              id={menu.optionId(index)}
              role="option"
              aria-selected={index === menu.activeIndex}
              onMouseMove={() => {
                if (index !== menu.activeIndex) menu.setActive(index);
              }}
              onClick={() => menu.pick(entry)}
              className={cn(
                'flex cursor-default items-start gap-2 rounded-sm px-1.5 py-1 text-sm',
                index === menu.activeIndex && 'bg-accent text-accent-foreground',
              )}
            >
              <CatalogIcon entry={entry} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0">{entry.title}</span>
                  {entry.kind === 'tool' ? null : (
                    <span className="truncate font-mono text-xs tracking-tighter text-muted-foreground">{entry.token}</span>
                  )}
                </p>
                {entry.description ? <p className="type-caption truncate">{entry.description}</p> : null}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** Focus stays in the field while the menu is open: typing filters it and the hook's key handler moves through it. */
export function CatalogMenu({ menu, children }: { menu: CatalogMenuState; children: ReactNode }) {
  return (
    <Popover
      open={menu.open}
      onOpenChange={(open) => {
        if (!open) menu.dismiss();
      }}
    >
      <PopoverAnchor asChild>
        <div>{children}</div>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={8}
        className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-1rem)] p-1 look-v2:p-1"
        onOpenAutoFocus={keepFocus}
        onCloseAutoFocus={keepFocus}
        onMouseDown={keepFocus}
        onInteractOutside={(event) => {
          if (menu.fieldRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <CatalogList menu={menu} />
      </PopoverContent>
    </Popover>
  );
}

const LINE_HEIGHT_REM = 1.25;

/** A prompt field of a form: `rows` is how tall it starts, and it grows with its text from there before it scrolls. */
export function CatalogField({
  value,
  onValueChange,
  rows = 3,
  ...props
}: Pick<TokenFieldProps, 'id' | 'placeholder' | 'disabled' | 'aria-invalid' | 'aria-describedby'> & {
  value: string;
  onValueChange: (value: string) => void;
  rows?: number;
}) {
  const { field, menu } = useCatalogMenu({ value, onValueChange });
  return (
    <CatalogMenu menu={menu}>
      <TokenField
        {...props}
        {...field}
        value={value}
        className={cn(textareaClassName, 'block max-h-64 overflow-y-auto')}
        style={{ minHeight: `calc(${rows * LINE_HEIGHT_REM}rem + 1rem + 2px)` }}
      />
    </CatalogMenu>
  );
}

export function CatalogText({ text, className }: { text: string; className?: string }) {
  const catalog = useCatalog();
  return (
    <p className={className}>
      {splitTokens({ text, catalog }).map((part, index) => (part.entry ? <CatalogChip key={index} entry={part.entry} /> : part.text))}
    </p>
  );
}
