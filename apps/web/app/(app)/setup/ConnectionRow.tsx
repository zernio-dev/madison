import type { ReactNode, Ref } from 'react';

import { StatusPill } from '@/components/ui/status-pill';
import { cn } from '@/libs/utils/cn';

import type { StateText } from './connection-text';

/**
 * One connection on the set-up steps and in Settings: its tile and name on the left, its state and its one action on the right,
 * and below them whatever needs the full width. The caller's panel is the `@container`, so the row lays out by the panel's
 * width and not the screen's: on a narrow panel the right side wraps under the text.
 */
export function ConnectionRow({
  icon,
  title,
  label = title,
  nameFirst = false,
  name = null,
  detail = null,
  text = null,
  actions = null,
  pill = true,
  tight = false,
  ref,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  icon: ReactNode;
  title: string;
  /** The row's name for a screen reader, when the title alone does not say which row it is. */
  label?: string;
  /** The account's name is the main thing of the row, and the title comes under it. */
  nameFirst?: boolean;
  /** The account's own name: it wraps, and is never cut. */
  name?: string | null;
  /** Dim, under the name: an id, or the kind of login. It wraps, and is never cut. */
  detail?: string | null;
  /** Its state; null when another row says it. */
  text?: StateText | null;
  /** Show the state as a pill. Off when the button beside it says the same thing. */
  pill?: boolean;
  /** The buttons of the row, beside its state. */
  actions?: ReactNode;
  /** Only a name and one short button or state: they stay beside each other on a phone too. */
  tight?: boolean;
  /** Under the row, across its width. */
  children?: ReactNode;
}) {
  return (
    <div ref={ref} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3" role="group" aria-label={label}>
      <div className={cn('flex min-w-0 flex-1 items-center gap-3', tight ? 'basis-20' : 'basis-56')}>
        {icon}
        <div className="min-w-0">
          {name && nameFirst ? <p className="text-base font-semibold text-foreground [overflow-wrap:anywhere]">{name}</p> : null}
          <p className={cn('text-sm text-foreground', !(name && nameFirst) && 'font-medium')}>{title}</p>
          {name && !nameFirst ? <p className="text-sm text-foreground [overflow-wrap:anywhere]">{name}</p> : null}
          {detail ? <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{detail}</p> : null}
          {text?.help ? <p className="text-sm text-muted-foreground">{text.help}</p> : null}
        </div>
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
        {pill && text ? <StatusPill label={text.label} variant={text.variant} /> : null}
        {actions}
      </div>
      {children ? <div className="min-w-0 basis-full space-y-2 empty:hidden">{children}</div> : null}
    </div>
  );
}
