'use client';

import { useAccess } from './access';
import { withLocalMoments } from '@madison/core/limits/retry-time';
import type { ReactNode } from 'react';
import { Activity, MessageSquareText, RefreshCw, Undo2 } from '@/components/ui/icons';
import { Eraser, Lightbulb, Wrench } from '@/components/shell/madison-icons';
import type { Problem } from '@madison/core/madison';
import { Button } from '@/components/ui/button';
import { problemAsk, useAskMadison } from './ask-madison';
import { comparisonOf } from './comparison';
import { ComparisonBars } from './ComparisonBars';
import { ErrorBanner } from './paged-list';
import { endedLabel, ruledOut, stateNote, VERDICT } from './problem-notes';
import { problemWords } from './problem-words';
import { SEVERITY_TAG } from './severity-tag';
import { Tag, type Tone } from './tone';
import { useClearSignal } from './use-clear-signal';
import { useMoment } from './use-moment';
import { useSignalReview } from './use-signal-review';

function SectionTitle({ icon: Icon, children, aside }: { icon: typeof Activity; children: string; aside?: ReactNode }) {
  return (
    <h4 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm font-medium text-foreground">
      <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
      {children}
      {aside}
    </h4>
  );
}

function MadisonReview({ problem }: { problem: Problem }) {
  const { review } = problem;
  if (!review) {
    return (
      <section aria-label="Madison" className="space-y-2">
        <SectionTitle icon={Lightbulb}>Madison&apos;s read</SectionTitle>
        <p className="max-w-prose text-sm text-muted-foreground">Madison has not looked at this one yet.</p>
      </section>
    );
  }
  const verdict = VERDICT[review.verdict];
  const fix = review.proposedFix;
  return (
    <>
      <section aria-label="Madison" className="space-y-3">
        <SectionTitle
          icon={Lightbulb}
          aside={
            <>
              <Tag tone={verdict.tone}>{verdict.label}</Tag>
              <span className="text-xs font-normal text-muted-foreground">{Math.round(review.confidence * 100)}% sure</span>
            </>
          }
        >
          Madison&apos;s read
        </SectionTitle>
        <p className="max-w-prose text-base font-medium leading-snug text-foreground">{review.cause}</p>
        <p className="max-w-prose text-sm leading-relaxed text-foreground">{review.explanation}</p>
      </section>
      {fix ? (
        <section aria-label="Suggested fix" className="space-y-3">
          <SectionTitle icon={Wrench}>Suggested fix</SectionTitle>
          <div className="max-w-prose space-y-2 rounded-md bg-muted/40 px-4 py-3">
            <p className="text-sm text-foreground">
              <span className="font-medium">{fix.action}</span> <span className="text-muted-foreground">on {fix.target}</span>
            </p>
            <p className="text-sm leading-relaxed text-foreground">{fix.rationale}</p>
          </div>
        </section>
      ) : null}
    </>
  );
}

/** What happened, what Madison makes of it and the fix she suggests, with what a person can do about it. */
export function ProblemDetail({ problem, checkLabel }: { problem: Problem; checkLabel: string }) {
  const moment = useMoment();
  const words = problemWords(problem);
  // One that is over says so in the place of how serious it was.
  const tag: { label: string; tone: Tone } =
    problem.state === 'resolved' ? { label: endedLabel(problem), tone: 'neutral' } : SEVERITY_TAG[problem.severity];
  const verdict = ruledOut(problem);
  const comparison = comparisonOf(problem);
  const askMadison = useAskMadison();
  const { canChat } = useAccess();
  const request = problem.reviewRequest ?? null;
  const signalReview = useSignalReview({ findingId: problem.id, request });
  const clearing = useClearSignal();
  const cleared = problem.state === 'acked';
  return (
    <article className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Tag tone={verdict ? 'neutral' : tag.tone}>{tag.label}</Tag>
        <span className="text-sm text-muted-foreground">
          {checkLabel}
          {verdict ? '. Madison does not think it needs a fix.' : ''}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {request?.status === 'done' && request.finishedAt && !signalReview.reviewing ? (
            <span className="text-xs text-muted-foreground">Reviewed {moment(request.finishedAt, problem.platform)}</span>
          ) : null}
          {canChat && problem.state !== 'resolved' ? (
            <Button
              size="sm"
              variant="outline"

              disabled={signalReview.reviewing}
              onClick={signalReview.ask}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${signalReview.reviewing ? 'animate-spin' : ''}`} aria-hidden />{' '}
              {signalReview.reviewing ? 'Reviewing...' : 'Review'}
            </Button>
          ) : null}
          {canChat ? (
            <Button size="sm" variant="outline" onClick={() => askMadison(problemAsk(problem))}>
              <MessageSquareText className="h-3.5 w-3.5" aria-hidden /> Ask Madison
            </Button>
          ) : null}
          {canChat && problem.state !== 'resolved' ? (
            <Button
              size="sm"
              variant="outline"

              disabled={clearing.pending}
              onClick={() => clearing.setCleared(problem.id, !cleared)}
            >
              {cleared ? <Undo2 className="h-3.5 w-3.5" aria-hidden /> : <Eraser className="h-3.5 w-3.5" aria-hidden />}{' '}
              {cleared ? 'Restore' : 'Clear'}
            </Button>
          ) : null}
        </div>
      </div>
      {request?.status === 'failed' ? (
        <ErrorBanner message={`Review failed: ${withLocalMoments(request.error ?? 'Madison could not review it')}`} />
      ) : null}
      <div className="space-y-2">
        <h3 className="text-xl font-medium leading-snug text-foreground">{words.headline}</h3>
        <p className="text-sm text-muted-foreground">{stateNote(problem, moment)}</p>
      </div>
      {comparison ? <ComparisonBars comparison={comparison} tone={verdict ? 'neutral' : tag.tone} /> : null}
      {words.detail ? (
        <section aria-label="What happened" className="space-y-3">
          <SectionTitle icon={Activity}>What happened</SectionTitle>
          <p className="max-w-prose text-sm leading-relaxed text-foreground">{words.detail}</p>
        </section>
      ) : null}
      <MadisonReview problem={problem} />
    </article>
  );
}
