import { useId, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import { StatusPill } from '@/components/ui/status-pill';
import { cn } from '@/libs/utils/cn';

/**
 * One step of the first-run page, as a page of a short story: "Step N of M" with a bar, the title, one or two sentences that say
 * what the step sets up, its content, and the buttons. Back shows the step before. `onContinue` is the main button, off until the step
 * can be left (`waitFor` says why, for a screen reader only: the open card shows it to everyone else). `onSkip` is a second, plain one, for a step that can be left with something undone:
 * its label says what. A step whose own content has the main button gives no `onContinue`.
 */
export function StoryStep({
  number,
  total,
  title,
  text,
  optional = false,
  onBack,
  onSkip,
  skipLabel = 'Skip',
  onContinue,
  continueLabel = 'Continue',
  canContinue = true,
  waitFor,
  busy = false,
  children,
}: {
  number: number;
  total: number;
  title: string;
  text?: string | null;
  optional?: boolean;
  onBack?: () => void;
  onSkip?: () => void;
  skipLabel?: string;
  onContinue?: () => void;
  continueLabel?: string;
  canContinue?: boolean;
  waitFor?: string | null;
  busy?: boolean;
  children?: ReactNode;
}) {
  const reasonId = useId();
  const reason = canContinue ? null : waitFor;
  const progress = `Step ${number} of ${total}`;
  return (
    <section aria-label={`${progress}: ${title}`} className="space-y-4 @container">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">{progress}</p>
          {optional ? <StatusPill label="Optional" variant="neutral" /> : null}
        </div>
        <div aria-hidden className="grid gap-1" style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }}>
          {Array.from({ length: total }, (_, index) => (
            <span
              key={index}
              className={cn('h-1 rounded-full', index < number ? 'bg-primary' : 'bg-foreground/20 dark:bg-foreground/30')}
            />
          ))}
        </div>
      </div>
      <div className="space-y-1">
        <h2 className="type-section-title">{title}</h2>
        {text ? <p className="type-body text-muted-foreground">{text}</p> : null}
      </div>
      {children ? <div className="space-y-3">{children}</div> : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        {onBack ? (
          <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {reason ? (
            <p id={reasonId} className="sr-only">
              {reason}
            </p>
          ) : null}
          {onSkip ? (
            <Button type="button" variant="outline" disabled={busy} onClick={onSkip}>
              {skipLabel}
            </Button>
          ) : null}
          {onContinue ? (
            // The disabled text of the UI kit is a pale grey on a pale fill: this is the page's way on, so its off state keeps the
            // muted text colour, which reads in light and dark.
            <Button
              type="button"
              className="look-v2:disabled:not-aria-busy:text-muted-foreground"
              disabled={!canContinue || busy}
              aria-describedby={reason ? reasonId : undefined}
              onClick={onContinue}
            >
              {continueLabel}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
