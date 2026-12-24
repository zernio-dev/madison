import { useState } from 'react';
import type { Problem, ProblemsPage } from '@madison/core/madison';
import { ALL, usePagedList } from './paged-list';
import { pollWhileSignalReviewed } from './use-signal-review';

/** The most the API gives at once: more than one check finds on one campaign. */
const PROBLEMS_READ = 100;

/**
 * The problem that is open beside a list, null when none is. A review can rule it out, which takes it off the list: it is then read
 * by itself, so the person who asked for the review sees its answer.
 */
export function useOpenedProblem({ items, openId }: { items: readonly Problem[]; openId: string | null }): Problem | null {
  const listed = items.find(({ id }) => id === openId) ?? null;
  const [last, setLast] = useState(listed);
  if (listed && listed !== last) setLast(listed);
  const left = !listed && last?.id === openId && last.reviewRequest?.status === 'running' ? last : null;
  const alone = usePagedList<ProblemsPage>({
    list: 'problems',
    filters: { days: ALL, checkKey: left?.checkKey ?? ALL, campaignId: left?.scope.campaignId ?? ALL },
    limit: PROBLEMS_READ,
    enabled: left !== null,
    pollEvery: pollWhileSignalReviewed,
  });
  if (!left) return listed;
  // A cleared one is not in this answer either, and its drawer closes. Until it comes, the hook can have the one of another problem.
  return alone.data && !alone.isPlaceholderData ? (alone.data.items.find(({ id }) => id === openId) ?? null) : left;
}
