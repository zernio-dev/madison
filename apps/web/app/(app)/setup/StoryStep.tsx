import { type ReactNode, useCallback, useId, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ArrowLeft } from '@/components/ui/icons';
import { cn } from '@/libs/utils/cn';

import { StoryActionContext } from './StoryAction';

/**
 * One step of the first-run page, as a page of a short story: a bar with one part for each step and "Step N of M", the title and one
 * line that says what the step is for, its content, and one row of buttons: Back, which shows the step before, and at the other end the way on.
 * `onContinue` is the main button, off until the step can be left (`waitFor` says why, beside it). `onSkip` is a second, plain one, for
 * a step that can be left with something undone: its label says what. A step whose own content has the main button puts it in the same
 * row (StoryAction).
 */
export function StoryStep({
  number,
  total,
  title,
  text,
  onBack,
  onSkip,
  skipLabel = 'Skip',
  onContinue,
  continueLabel = 'Continue',
  canContinue = true,
  waitFor,
  busy = false,
  onKeySaved,
  children,
}: {
  number: number;
  total: number;
  title: string;
  text?: string | null;
  onBack?: () => void;
  onSkip?: () => void;
  skipLabel?: string;
  onContinue?: () => void;
  continueLabel?: string;
  canContinue?: boolean;
  waitFor?: string | null;
  busy?: boolean;
  /** The step waits for the model's key: the save of the key is its main button, and this comes after it. */
  onKeySaved?: () => void;
  children?: ReactNode;
}) {
  const reasonId = useId();
  const reason = canContinue ? null : waitFor;
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // How many buttons of the content stand in the place of Continue.
  const [taken, setTaken] = useState(0);
  const take = useCallback(() => {
    setTaken((count) => count + 1);
    return () => setTaken((count) => count - 1);
  }, []);
  const place = useMemo(() => ({ slot, take, onKeySaved }), [slot, take, onKeySaved]);
  const showsContinue = onContinue !== undefined && taken === 0;
  const progress = `Step ${number} of ${total}`;
  return (
    <section aria-label={`${progress}: ${title}`} className="space-y-6 @container">
      <div className="space-y-6 text-center lg:text-left">
        <div className="flex flex-col items-center gap-x-3 gap-y-2 lg:flex-row">
          <div aria-hidden className="flex gap-1.5">
            {Array.from({ length: total }, (_, index) => (
              <span
                key={index}
                className={cn('h-1 w-6 sm:w-8', index < number ? 'bg-primary' : 'bg-foreground/15 dark:bg-foreground/25')}
              />
            ))}
          </div>
          <p className="text-sm text-muted-foreground tabular-nums">{progress}</p>
        </div>
        <div className="space-y-1.5">
          <h2 className="type-heading-24 text-balance text-foreground">{title}</h2>
          {text ? <p className="type-body text-balance text-muted-foreground">{text}</p> : null}
        </div>
      </div>
      <StoryActionContext value={place}>{children ? <div className="space-y-3">{children}</div> : null}</StoryActionContext>
      {/* Back at the left, the way on at the right. On a narrow window they stand under each other, the main one first. */}
      <div className="flex flex-col-reverse gap-2 lg:flex-row lg:items-center">
        {onBack ? (
          <Button type="button" size="lg" variant="ghost" className="text-muted-foreground lg:-ml-3" disabled={busy} onClick={onBack}>
            <ArrowLeft aria-hidden /> Back
          </Button>
        ) : null}
        <div className="flex flex-col-reverse gap-x-3 gap-y-2 lg:ml-auto lg:flex-row lg:items-center">
          {onSkip ? (
            // A person who cannot go on has this one way: it looks like a button then.
            <Button type="button" size="lg" variant={showsContinue && !canContinue ? 'outline' : 'ghost'} disabled={busy} onClick={onSkip}>
              {skipLabel}
            </Button>
          ) : null}
          {reason && showsContinue ? (
            <p id={reasonId} className="text-center text-sm text-muted-foreground lg:text-right">
              {reason}
            </p>
          ) : null}
          <div ref={setSlot} className="flex flex-col empty:hidden" />
          {showsContinue ? (
            // The disabled text of the UI kit is a pale grey on a pale fill: this is the page's way on, so its off state keeps the
            // muted text colour, which reads in light and dark.
            <Button
              type="button"
              size="lg"
              className="lg:min-w-28 look-v2:disabled:not-aria-busy:text-muted-foreground"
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
