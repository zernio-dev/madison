import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import { Check, TriangleAlert } from '@/components/ui/icons';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';
import { cn } from '@/libs/utils/cn';

/** `done`: finished. `current`: a person has something to do. `waiting`: Madison does it, and it is not ready. */
export type StepState = 'done' | 'current' | 'waiting';

/**
 * One connection of the set-up or of Settings: its name, one short line when there is something to say, and its state. Done, with nothing to do, it is
 * one quiet line; else a card with the sign of a row that needs attention, or a tick.
 */
export function SetupStep({
  title,
  line,
  pill,
  state,
  open = true,
  children,
}: {
  title: string;
  line?: string | null;
  pill?: { label: string; variant: PillVariant };
  state: StepState;
  open?: boolean;
  children?: ReactNode;
}) {
  // Done, with nothing more to say or to do: one quiet line, with no card.
  if (state === 'done' && !(open && children))
    return (
      <div role="group" aria-label={title} className="flex items-center gap-2 text-sm">
        <Check aria-hidden className="size-4 shrink-0 text-success" />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="font-medium text-foreground">{title}</h2>
          {line ? <p className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{line}</p> : null}
          {pill ? <span className="text-muted-foreground">{pill.label}</span> : null}
        </div>
      </div>
    );
  return (
    <Card padding="none" role="group" aria-label={title} className={cn('px-4 py-3', state === 'waiting' && 'bg-muted/30')}>
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-medium',
            state === 'done' ? 'bg-success-subtle text-success' : 'bg-warning-subtle text-warning',
          )}
        >
          {state === 'done' ? <Check className="size-4" /> : <TriangleAlert className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h2 className={cn('type-section-title', state === 'waiting' && 'text-muted-foreground')}>{title}</h2>
            {pill ? <StatusPill label={pill.label} variant={pill.variant} /> : null}
          </div>
          {line ? <p className="type-body mt-0.5 text-muted-foreground">{line}</p> : null}
          {open && children ? <div className="mt-3 space-y-3">{children}</div> : null}
        </div>
      </div>
    </Card>
  );
}
