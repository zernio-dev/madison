import { whoIs } from '@madison/core/madison/owner-identity';
import type { FindingReview, Problem } from '@madison/core/madison';
import { closedLabel } from '@madison/core/madison/feed/closed-label';
import { isRuledOut } from './focus-rows';
import type { TagTone } from './tone';
import type { useMoment } from './use-moment';

export const VERDICT: Record<FindingReview['verdict'], { label: string; tone: TagTone }> = {
  real: { label: 'Real problem', tone: 'strong' },
  expected: { label: 'Expected', tone: 'neutral' },
  noise: { label: 'Noise', tone: 'neutral' },
};

/** How a problem ended. An event is seen once, so no check can see it end: it closes by its age. */
export const endedLabel = ({ lifecycle, severity }: Pick<Problem, 'lifecycle' | 'severity'>): string =>
  lifecycle === 'event' ? closedLabel(severity) : 'Back to normal';

/** A signal is either still happening (since when), cleared by staff, or over. */
export function stateNote(problem: Problem, moment: ReturnType<typeof useMoment>): string {
  const at = (iso: string) => moment(iso, problem.platform);
  if (problem.state === 'resolved' && problem.resolvedAt)
    return `${endedLabel(problem)}${problem.lifecycle === 'event' ? ', on' : ''} ${at(problem.resolvedAt)}`;
  if (problem.state === 'acked')
    return `Cleared${problem.ackedBy ? ` by ${whoIs(problem.ackedBy)}` : ''}, ongoing since ${at(problem.firstSeenAt)}`;
  return `Ongoing since ${at(problem.firstSeenAt)}`;
}

/** The check fired, but Madison looked and it is expected, or noise: its severity is what the check said, not what she thinks. */
export const ruledOut = (problem: Problem) => (problem.review && isRuledOut(problem) ? VERDICT[problem.review.verdict] : null);
