import { useId, type ReactNode } from 'react';
import { cn } from '@/libs/utils/cn';

/** A titled panel of Settings: its name and what it is for on one bar, an action on the right, rows under it. */
export function SettingsPanel({
  title,
  description = null,
  action = null,
  children = null,
}: {
  title: string;
  description?: string | null;
  action?: ReactNode;
  /** None: the panel is one row, its title and its action. */
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="overflow-hidden rounded-lg border border-border bg-card">
      <header
        className={cn(
          'flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2',
          children !== null && 'border-b border-border',
        )}
      >
        <div className="min-w-0">
          <h2 id={id} className="text-sm font-medium text-foreground">
            {title}
          </h2>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
