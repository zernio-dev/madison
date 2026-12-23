import { whoIs } from '@madison/core/madison/owner-identity';
import type { FindingReview, Problem } from '@madison/core/madison';
import { isRuledOut } from './focus-rows';
import type { Tone } from './tone';
import type { useMoment } from './use-moment';

export const VERDICT: Record<FindingReview['verdict'], { label: string; tone: Tone }> = {
  real: { label: 'Real problem', tone: 'danger' },
  expected: { label: 'Expected', tone: 'neutral' },
  noise: { label: 'Noise', tone: 'neutral' },
};

/** A signal opens and closes with its check, so it is either still happening (since when), cleared by staff, or back to normal. */
export function stateNote(problem: Problem, moment: ReturnType<typeof useMoment>): string {
  const at = (iso: string) => moment(iso, problem.platform);
  if (problem.state === 'resolved' && problem.resolvedAt) return `Back to normal ${at(problem.resolvedAt)}`;
  if (problem.state === 'acked')
    return `Cleared${problem.ackedBy ? ` by ${whoIs(problem.ackedBy)}` : ''}, ongoing since ${at(problem.firstSeenAt)}`;
  return `Ongoing since ${at(problem.firstSeenAt)}`;
}

/** The check fired, but Madison looked and it is expected, or noise: its severity is what the check said, not what she thinks. */
export const ruledOut = (problem: Problem) => (problem.review && isRuledOut(problem) ? VERDICT[problem.review.verdict] : null);
