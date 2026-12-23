import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import { Check, TriangleAlert } from '@/components/ui/icons';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';
import { cn } from '@/libs/utils/cn';

/** `done`: finished. `current`: the step to do now. `waiting`: it needs an earlier step first. */
export type StepState = 'done' | 'current' | 'waiting';

const MARKER: Record<StepState, string> = {
  done: 'bg-success-subtle text-success',
  current: 'bg-primary text-primary-foreground',
  waiting: 'bg-muted text-muted-foreground',
};
/** A row without a number that is not done, such as Zernio in Settings before it is connected. */
const NEEDS_ATTENTION = 'bg-warning-subtle text-warning';

/**
 * One part of a step of the set-up: its marker, its name, one short line when there is something to say, and its state. A step that is not open shows only
 * that line, and its children are not drawn. Without a number it is a row of the same look (the company and Claude on the first-run page, once done).
 */
export function SetupStep({
  marker,
  title,
  line,
  pill,
  state,
  open = true,
  children,
}: {
  /** The number in the marker: a part of a step of the first-run page. */
  marker?: number;
  title: string;
  line?: string | null;
  pill?: { label: string; variant: PillVariant };
  state: StepState;
  open?: boolean;
  children?: ReactNode;
}) {
  const needsAttention = state !== 'done' && marker === undefined;
  return (
    <Card padding="md" role="group" aria-label={title} className={cn(state === 'waiting' && 'bg-muted/30')}>
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-medium',
            needsAttention ? NEEDS_ATTENTION : MARKER[state],
          )}
        >
          {state === 'done' ? <Check className="size-4" /> : needsAttention ? <TriangleAlert className="size-4" /> : marker}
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
