import type { ReactNode } from 'react';

import { Check } from '@/components/ui/icons';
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
  nameFirst = false,
  name = null,
  detail = null,
  text,
  actions = null,
  pill = true,
  done = false,
  tight = false,
  children,
}: {
  icon: ReactNode;
  title: string;
  /** The account's name is the main thing of the row, and the title comes under it. */
  nameFirst?: boolean;
  /** The account's own name: it wraps, and is never cut. */
  name?: string | null;
  /** Dim, under the name: an id, or the kind of login. It wraps, and is never cut. */
  detail?: string | null;
  text: StateText;
  /** Show the state as a pill. Off when the button beside it says the same thing. */
  pill?: boolean;
  /** The buttons of the row, beside its state. */
  actions?: ReactNode;
  /** Shows a check mark by the name: this one is set. */
  done?: boolean;
  /** Only a title and one short button: they stay beside each other on a phone too. */
  tight?: boolean;
  /** Under the row, across its width. */
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3" role="group" aria-label={title}>
      <div className={cn('flex min-w-0 flex-1 items-center gap-3', tight ? 'basis-20' : 'basis-56')}>
        {icon}
        <div className="min-w-0">
          {name && nameFirst ? <p className="text-base font-semibold text-foreground [overflow-wrap:anywhere]">{name}</p> : null}
          <p className={cn('flex items-center gap-1 text-sm text-foreground', !(name && nameFirst) && 'font-medium')}>
            {title}
            {done ? <Check aria-label="Done" role="img" className="size-4 text-success" /> : null}
          </p>
          {name && !nameFirst ? <p className="text-sm text-foreground [overflow-wrap:anywhere]">{name}</p> : null}
          {detail ? <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{detail}</p> : null}
          {text.help ? <p className="text-sm text-muted-foreground">{text.help}</p> : null}
        </div>
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
        {pill ? <StatusPill label={text.label} variant={text.variant} /> : null}
        {actions}
      </div>
      {children ? <div className="min-w-0 basis-full space-y-2 empty:hidden">{children}</div> : null}
    </div>
  );
}
