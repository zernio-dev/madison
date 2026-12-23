'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DismissLock } from '@/components/ui/dismiss-lock';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { toast } from '@/components/ui/sonner';
import { useHasMore } from '@/components/ui/use-has-more';
import { cn } from '@/libs/utils/cn';
import type { RuleReview, UserRule } from '@madison/core/madison/user-rules/contract';
import { MADISON_QUERY_KEY } from '../paged-list';
import { useAccountFacts } from '../platform';
import { DraftConditions } from './DraftConditions';
import { reviewRule, turnOnReviewed } from './rules-api';
import { changeSentence, changeText, confirmSentence, limitsSentence, ruleSubject, scheduleLabel } from './rule-words';

const listOf = (names: string[], total: number) =>
  total > names.length ? `${names.join(', ')} and ${total - names.length} more` : names.join(', ');

function Review({ review: { rule, now, past } }: { review: RuleReview }) {
  const { draft } = rule;
  const { name, currency } = useAccountFacts(rule.customerId);
  if (!draft?.change) return null;
  return (
    <div className="space-y-4 text-sm">
      {rule.approval === 'automatic' ? (
        <Callout tone="danger" title="No person approves each change">
          This rule changes your live ads by itself, when its conditions are true.
        </Callout>
      ) : (
        <Callout title="It asks before each change">{`${rule.approvers.join(', ')} can approve. Without an approval, nothing changes.`}</Callout>
      )}
      <section>
        <h3 className="font-medium">What it changes</h3>
        <p>{`${name}. ${ruleSubject(draft)}. ${scheduleLabel(draft)}.${confirmSentence(draft)}`}</p>
        <DraftConditions draft={draft} />
        <p>
          {changeSentence(draft.change.step, currency)}. {limitsSentence(draft.change)}.
        </p>
      </section>
      <section>
        <h3 className="font-medium">Now</h3>
        <p>
          {now.matched === 0
            ? `None of the ${now.evaluated} it checks match.`
            : `${now.matched} of ${now.evaluated} match: ${listOf(now.names, now.matched)}.`}
        </p>
      </section>
      <section>
        <h3 className="font-medium">{`From ${past.from} to ${past.to}`}</h3>
        {past.unknown > 0 ? (
          <Callout tone="warning">{`Zernio could not work out ${past.unknown} ${past.unknown === 1 ? 'change' : 'changes'}, for example because it has no stored budget. The rule can still make them.`}</Callout>
        ) : null}
        {past.blind ? (
          <Callout tone="warning">
            Zernio has no past numbers for some of these conditions, so it cannot show all that the rule would have done. The rule can still
            change ads.
          </Callout>
        ) : null}
        <p>
          {past.total === 0
            ? past.unknown > 0
              ? 'It found no other change.'
              : "The replay found no change. It uses whole days and today's budgets, so the rule can still change ads."
            : `It would have made ${past.total} ${past.total === 1 ? 'change' : 'changes'}. The last ones:`}
        </p>
        <ul className="list-disc pl-5">
          {past.changes.map(({ date, name, type, from, to }, index) => (
            <li key={index}>{`${date}, ${name}: ${changeText({ type, from, to, money: true, currency: past.currency })}`}</li>
          ))}
        </ul>
        {past.total > 0 && /_(bid|target)$/.test(draft.change.step.type) ? (
          <p className="text-xs text-muted-foreground">
            Zernio has no history of bids and targets. This count does not know when the amount was reached, so the rule can make fewer
            changes.
          </p>
        ) : null}
        {past.notes.map((note) => (
          <p key={note} className="text-xs text-muted-foreground">
            {note}
          </p>
        ))}
      </section>
    </div>
  );
}

const BELOW = ['below'] as const;
/** A double click on "Show the rest" ends before "Turn on" works in its place. */
const PAUSE_MS = 600;

/**
 * The buttons are always in sight, and the review may be longer than the panel: while some of it is below the edge, the main button
 * shows the next part. It turns the rule on only when the end of the text is on the screen.
 */
function ReviewFoot({
  body,
  label,
  automatic,
  read,
  refused,
  busy,
  onClose,
  onFocusText,
  onTurnOn,
}: {
  body: RefObject<HTMLDivElement | null>;
  label: string;
  automatic: boolean;
  read: boolean;
  refused: boolean;
  busy: boolean;
  onClose: () => void;
  onFocusText: () => void;
  onTurnOn: () => void;
}) {
  const { below } = useHasMore({ ref: body, edges: BELOW });
  const more = below && !busy;
  const atEnd = read && !below;
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!atEnd) return;
    const timer = setTimeout(() => setSettled(true), PAUSE_MS);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [atEnd]);
  // At the end the button is off for the pause, and a button that is off loses the focus.
  const main = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!below && main.current && main.current === document.activeElement) onFocusText();
  }, [below, onFocusText]);
  /** Less than one screen at a time, so no line is jumped over. */
  const showNext = () => {
    if (body.current) body.current.scrollTop += body.current.clientHeight * 0.85;
  };
  // Both texts hold the width, so the button keeps its size and its place.
  const text = (words: string, shown: boolean) => (
    <span aria-hidden={!shown} className={cn('col-start-1 row-start-1', !shown && 'invisible')}>
      {words}
    </span>
  );
  return (
    <DrawerFooter wrap>
      <Button variant="outline" onClick={onClose} disabled={busy}>
        Keep it paused
      </Button>
      <Button
        ref={main}
        variant={automatic && !more ? 'destructive' : 'default'}
        disabled={!more && (!settled || refused)}
        loading={busy}
        onClick={more ? showNext : onTurnOn}
      >
        <span className="grid justify-items-center">
          {text('Show the rest', more)}
          {text(label, !more)}
        </span>
      </Button>
    </DrawerFooter>
  );
}

/** The one way to turn on a rule that changes ads: what it would do now, what it would have done, its limits, then the person's click. */
export function ReviewDialog({ rule, refresh, onClose }: { rule: UserRule; refresh: () => Promise<unknown>; onClose: () => void }) {
  // Read again at each opening, and not in between: the click turns on exactly the version of this answer.
  const review = useQuery({
    queryKey: [...MADISON_QUERY_KEY, 'rule-review', rule.id],
    queryFn: () => reviewRule(rule),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const turnOn = useMutation({
    mutationFn: turnOnReviewed,
    onSuccess: () => {
      toast.success('Rule turned on');
      onClose();
    },
    // Not awaited: a slow list must not hide why Zernio refused.
    onSettled: () => {
      void refresh();
    },
  });
  const error = review.error ?? turnOn.error;
  const body = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const focusText = useCallback(() => text.current?.focus({ preventScroll: true }), []);
  // Why Zernio refused is the last line of the text.
  useEffect(() => {
    if (turnOn.isError && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [turnOn.isError]);
  const automatic = review.data?.rule.approval === 'automatic';
  return (
    <DrawerShell
      open
      onOpenChange={(open) => {
        if (!open && !turnOn.isPending) onClose();
      }}
      // The focus is in the part that scrolls, so the arrow keys and Page Down read on.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        focusText();
      }}
      size="lg"
      title={`Turn on "${rule.name}"?`}
      description={<span className="sr-only">Look at what the rule would change. Nothing has changed yet.</span>}
    >
      <DismissLock locked={turnOn.isPending} />
      <p role="status" className="sr-only">
        {turnOn.isPending ? 'Turning on the rule…' : ''}
      </p>
      <DrawerBody ref={body}>
        <div ref={text} tabIndex={-1} className="space-y-4 outline-none">
          {review.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              Zernio works out what the rule would change. This can take a minute.
            </p>
          ) : null}
          {review.data ? <Review review={review.data} /> : null}
          {error ? (
            <Callout tone="danger" role="alert">
              {error.message}
            </Callout>
          ) : null}
        </div>
      </DrawerBody>
      <ReviewFoot
        body={body}
        label={automatic ? 'Turn on, change ads without asking' : 'Turn on'}
        automatic={automatic}
        read={review.data !== undefined}
        refused={turnOn.isError}
        busy={turnOn.isPending}
        onClose={onClose}
        onFocusText={focusText}
        onTurnOn={() => {
          if (!review.data) return;
          // Every button is off while it runs: with the focus on one of them, Tab would leave the panel.
          focusText();
          turnOn.mutate(review.data);
        }}
      />
    </DrawerShell>
  );
}
