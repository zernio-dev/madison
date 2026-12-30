'use client';

import { useAccess } from './access';
import { useState } from 'react';
import { isOwnerId } from '@madison/core/madison/owner-identity';
import { ThumbsDown, ThumbsUp } from '@/components/ui/icons';
import type { ReviewFeedback } from '@madison/core/madison';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip } from '@/components/ui/tooltip';

export interface GivenFeedback {
  feedback: ReviewFeedback | null;
  feedbackBy: string | null;
  feedbackNote: string | null;
}

const VOTES = [
  { feedback: 'agree', label: 'Useful', icon: ThumbsUp },
  { feedback: 'disagree', label: 'Not useful', icon: ThumbsDown },
] as const;
/** The answer that a person gave: filled. */
const GIVEN = 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground look-v2:hover:bg-primary';

/** Two thumbs: whether something Madison published was useful. */
export function FeedbackButtons({
  given,
  busy,
  sending,
  onVote,
}: {
  given: GivenFeedback;
  /** Some action is in flight somewhere on the page, so nothing else can start. */
  busy: boolean;
  /** This item's feedback is the action in flight. */
  sending: boolean;
  onVote: (feedback: ReviewFeedback) => void;
}) {
  const [sent, setSent] = useState<ReviewFeedback | null>(null);
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Was this useful?">
      {VOTES.map(({ feedback, label, icon: Icon }) => (
        <Tooltip key={feedback} content={label}>
          <Button
            size="icon-sm"
            variant="ghost"
            className={given.feedback === feedback ? GIVEN : 'text-muted-foreground'}
            aria-label={label}
            aria-pressed={given.feedback === feedback}
            disabled={busy}
            onClick={() => {
              setSent(feedback);
              onVote(feedback);
            }}
          >
            {sending && sent === feedback ? <Spinner /> : <Icon aria-hidden />}
          </Button>
        </Tooltip>
      ))}
    </div>
  );
}

/** Who answered and why; asked for only after a vote, so the card stays quiet until then. */
export function FeedbackNote({
  given,
  open,
  busy,
  onOpen,
  onSend,
}: {
  given: GivenFeedback;
  open: boolean;
  busy: boolean;
  onOpen: (open: boolean) => void;
  onSend: (note: string | undefined) => void;
}) {
  const { canChat } = useAccess();
  const [typed, setTyped] = useState<string | null>(null);
  const note = typed ?? given.feedbackNote ?? '';
  const who = given.feedbackBy ? (isOwnerId(given.feedbackBy) ? 'You' : given.feedbackBy) : 'Someone';
  if (!open && !given.feedback) return null;
  return (
    <div className="space-y-3">
      {given.feedback ? (
        <p className="text-sm text-muted-foreground">
          <span>
            {who} found it {given.feedback === 'agree' ? 'useful' : 'not useful'}
            {given.feedbackNote ? `: ${given.feedbackNote}` : ''}
          </span>{' '}
          {open || !canChat ? null : (
            <button type="button" onClick={() => onOpen(true)} className="underline-offset-2 hover:text-foreground hover:underline">
              {given.feedbackNote ? 'Edit reason' : 'Add a reason'}
            </button>
          )}
        </p>
      ) : null}
      {open ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSend(note.trim() || undefined);
          }}
        >
          <Textarea
            value={note}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="Why? (optional)"
            aria-label="Why? (optional)"
            maxLength={2000}
            rows={2}
            className="min-h-9 bg-card text-sm"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => onOpen(false)}>
              Skip
            </Button>
            <Button type="submit" size="sm" variant="outline" disabled={busy}>
              Send reason
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
