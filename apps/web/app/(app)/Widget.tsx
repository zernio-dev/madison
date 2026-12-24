'use client';

import type { ReactNode } from 'react';
import { InfoTip } from '@/components/admin-ui/InfoTip';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MoreHorizontal } from '@/components/ui/icons';
import { cn } from '@/libs/design-system';

export interface WidgetAction {
  label: string;
  onSelect: () => void;
}

/** "Title window": the header every Monitoring card wears, with an optional ⋯ menu of what the card leads to. */
export function Widget({
  title,
  logo,
  shortTitle,
  window,
  info,
  badge,
  aside,
  actions = [],
  className,
  bodyClassName,
  children,
}: {
  title: string;
  /** Before the title. */
  logo?: ReactNode;
  /** The words of the header where the title has no room: a screen reader still hears the title. */
  shortTitle?: string;
  /** The span of time the card reads, such as "12h" or "This week". */
  window?: string;
  info?: string;
  badge?: ReactNode;
  /** Controls at the right of the header, before the menu (a view switch). */
  aside?: ReactNode;
  actions?: WidgetAction[];
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <Card data-section={title} className={cn('flex h-full min-w-0 flex-col rounded-lg look-v2:border-border', className)}>
      <header className="flex h-12 shrink-0 items-center gap-2 px-4">
        {logo}
        <h2 className="min-w-0 truncate text-sm font-medium text-foreground" aria-label={shortTitle ? title : undefined}>
          {shortTitle ?? title}
        </h2>
        {window ? <span className="shrink-0 text-xs text-muted-foreground">{window}</span> : null}
        {info ? <InfoTip content={info} /> : null}
        {badge}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {aside}
          {actions.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="-mr-1.5 size-7 text-muted-foreground" aria-label={`More on ${title}`}>
                  <MoreHorizontal className="size-4" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {actions.map((action) => (
                  <DropdownMenuItem key={action.label} onSelect={action.onSelect}>
                    {action.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>
      <div className={cn('flex min-h-0 flex-1 flex-col px-4 pb-4', bodyClassName)}>{children}</div>
    </Card>
  );
}
