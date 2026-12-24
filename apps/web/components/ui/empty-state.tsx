import Link from 'next/link';
import type { MouseEvent, ReactNode } from 'react';
import { cn } from '@/libs/design-system';
import { Button } from '@/components/ui/button';
import { DisabledReason } from '@/components/ui/disabled-reason';
import { ErrorCircle, RefreshCw, type LucideIcon } from '@/components/ui/icons';
import { runInsteadOfLink } from './run-instead-of-link';
import { EmptyIllustration } from './empty-illustration/empty-illustration';
import type { EmptyIllustrationPage } from './empty-illustration/pages';

type EmptyStateSize = 'page' | 'section' | 'inline';

/** Runs `onClick`, or navigates to `href`. Give it an `icon` only when the icon says the action, as `plus` on a create. */
export interface EmptyStateAction {
  label: string;
  icon?: LucideIcon;
  onClick?: () => void;
  href?: string;
  variant?: 'default' | 'outline';
  disabled?: boolean;
  /** Disables the button and explains why in a tooltip. */
  disabledReason?: string | null;
  loading?: boolean;
}

export interface EmptyStateContent {
  icon?: LucideIcon;
  /** Replaces the icon with the page's drawing, on the pages whose first visit lands on this empty state. */
  illustration?: EmptyIllustrationPage;
  title: ReactNode;
  message?: ReactNode;
  /** Shown between the message and the actions, e.g. the steps of a first setup. */
  details?: ReactNode;
  action?: EmptyStateAction;
  /** An alternative to `action`, always outlined. */
  secondaryAction?: EmptyStateAction;
  /** Runs on a click anywhere on the card outside its own controls, for a card whose whole surface means one action. */
  onCardClick?: () => void;
}

// A menu opened from the card portals out of it, yet its clicks still bubble here through React.
const OWN_CONTROLS = 'button, a, input, [role="button"], [role="menu"], [role="menuitem"]';

/** Whether a click landed on one of the card's own controls, which act for themselves. */
export const isOwnControlClick = (event: MouseEvent<HTMLElement>) => !!(event.target as HTMLElement).closest(OWN_CONTROLS);

/**
 * A table's or list's empty state. Its icon is required and names what the list holds: the page's sidebar icon for a
 * page's main list, else the icon of what it lists.
 */
export type ListEmptyState = EmptyStateContent & { icon: LucideIcon };

const actionSize = { page: 'lg', section: 'md', inline: 'sm' } as const;

function EmptyStateButton({ action, size }: { action: EmptyStateAction; size: EmptyStateSize }) {
  const { label, icon: Icon, onClick, href, variant = 'default', disabled, disabledReason = null, loading } = action;
  const content = <>{Icon && <Icon />}{label}</>;
  const button = href && !disabledReason
    ? <Button asChild size={actionSize[size]} variant={variant}><Link href={href} onClick={runInsteadOfLink(onClick)}>{content}</Link></Button>
    : (
      <Button type="button" size={actionSize[size]} variant={variant} onClick={onClick} disabled={disabled || !!disabledReason} loading={loading}>
        {content}
      </Button>
    );
  return <DisabledReason reason={disabledReason}>{button}</DisabledReason>;
}

function EmptyStateActions({ action, secondaryAction, size }: Pick<EmptyStateContent, 'action' | 'secondaryAction'> & { size: EmptyStateSize }) {
  if (!action && !secondaryAction) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
      {action && <EmptyStateButton action={action} size={size} />}
      {secondaryAction && <EmptyStateButton action={{ ...secondaryAction, variant: 'outline' }} size={size} />}
    </div>
  );
}

/** Every illustrated empty state shares one shape whatever its container: top-aligned at the same offset, a one-line message
 *  and a medium button, so the first visit of each page reads the same. */
function IllustratedEmptyState({ illustration, title, message, details, action, secondaryAction, className }: Pick<EmptyStateContent, 'title' | 'message' | 'details' | 'action' | 'secondaryAction'> & { illustration: EmptyIllustrationPage; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center px-4 pt-16 pb-16 text-center', className)}>
      <EmptyIllustration page={illustration} />
      <p className="type-section-title mt-4">{title}</p>
      {message && <p className="type-caption mt-1 max-w-md">{message}</p>}
      {(action || secondaryAction) && <div className="mt-4"><EmptyStateActions action={action} secondaryAction={secondaryAction} size="section" /></div>}
      {details && <div className="mt-8 w-full max-w-3xl">{details}</div>}
    </div>
  );
}

/** "Nothing here yet": `page` fills an empty view, `section` sits inside a panel or table, `inline` is one muted line. The actions' button size follows `size`. */
export function EmptyState({ onCardClick, ...content }: EmptyStateContent & { size?: EmptyStateSize; tone?: 'neutral' | 'danger'; className?: string }) {
  if (!onCardClick) return <EmptyStateBody {...content} />;
  return (
    <div className="cursor-pointer" onClick={(event) => { if (!isOwnControlClick(event)) onCardClick(); }}>
      <EmptyStateBody {...content} />
    </div>
  );
}

function EmptyStateBody({
  icon: Icon,
  illustration,
  title,
  message,
  details,
  action,
  secondaryAction,
  size = 'page',
  tone = 'neutral',
  className,
}: Omit<EmptyStateContent, 'onCardClick'> & { size?: EmptyStateSize; tone?: 'neutral' | 'danger'; className?: string }) {
  const iconTone = tone === 'danger' ? 'text-foreground' : 'text-muted-foreground';
  if (size === 'inline') {
    return (
      <div className={cn('flex flex-wrap items-center gap-2 text-sm text-muted-foreground', className)}>
        {/* The icon and the text are one item, so a long message wraps beside the icon instead of leaving it alone on a line. */}
        <span className="flex min-w-0 items-start gap-2">
          {Icon && <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', tone === 'danger' && iconTone)} />}
          <span>{title}{message && <> {message}</>}</span>
        </span>
        <EmptyStateActions action={action} secondaryAction={secondaryAction} size={size} />
      </div>
    );
  }

  if (illustration) {
    return <IllustratedEmptyState illustration={illustration} title={title} message={message} details={details} action={action} secondaryAction={secondaryAction} className={className} />;
  }

  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 look-v2:gap-2', size === 'page' ? 'py-20' : 'py-10 look-v2:py-8', className)}>
      {Icon && (
        <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center look-v2:size-auto look-v2:bg-transparent">
          <Icon className={cn('w-6 h-6', iconTone)} />
        </div>
      )}
      <div className="text-center">
        <p className="type-section-title">{title}</p>
        {message && <p className="type-caption mt-1 max-w-sm">{message}</p>}
      </div>
      {details}
      {(action || secondaryAction) && <div className="mt-2"><EmptyStateActions action={action} secondaryAction={secondaryAction} size={size} /></div>}
    </div>
  );
}

/** A list or table that failed to load, in the empty state's shape: the message as its title and a Retry (`retryLabel` names a retry that does something else, such as a reload). */
export function ErrorState({ message, onRetry, retryLabel = 'Retry', size = 'section', className }: {
  message: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  size?: EmptyStateSize;
  className?: string;
}) {
  return (
    <EmptyState
      size={size}
      tone="danger"
      icon={ErrorCircle}
      title={message}
      action={onRetry && { label: retryLabel, icon: RefreshCw, variant: 'outline', onClick: onRetry }}
      className={className}
    />
  );
}
