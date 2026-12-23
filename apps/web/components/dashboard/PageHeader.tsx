import { ReactNode } from 'react';
import { mediumControlsInRow } from '@/components/ui/button';
import { cn } from '@/libs/design-system';

interface PageHeaderProps {
  /** Page title, shown outside the product look only: there the top bar's breadcrumb names the page. */
  title?: ReactNode;
  /** Optional subtitle/description below the title */
  description?: ReactNode;
  /** Optional action buttons, on the title's row when they fit and wrapped below it when they don't */
  actions?: ReactNode;
  /** Overrides the default bottom margin (e.g. `mb-0` inside a flex column that spaces its children itself). */
  className?: string;
}

/**
 * Page header: one row, the actions wrapping under the title when the viewport is too narrow for both.
 * Under the product look (the dashboard) only the actions are shown: at the end of the row from
 * `lg`, aligned left below it, and on a phone the primary (last) leads its "More actions" menu.
 */
export default function PageHeader({ title, description, actions, className = 'mb-6 look-v2:mb-(--size-page-gutter)' }: PageHeaderProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-3 look-v2:justify-start look-v2:lg:justify-end',
        !actions && 'look-v2:hidden',
        className,
      )}
    >
      <div className="min-w-0 look-v2:hidden">
        <h1 className="type-page-title">{title}</h1>
        {description && <p className="hidden sm:block type-caption mt-0.5">{description}</p>}
      </div>
      {actions && (
        <div
          className={cn(
            'flex flex-wrap items-center gap-2 look-v2:gap-1.5 look-v2:max-sm:flex-row-reverse look-v2:max-sm:justify-end',
            mediumControlsInRow,
          )}
        >
          {actions}
        </div>
      )}
    </div>
  );
}
