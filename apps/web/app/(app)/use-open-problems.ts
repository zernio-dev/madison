import type { ProblemsPage } from '@madison/core/madison';
import { ALL, usePagedList } from './paged-list';
import { IMPORTANT, OPEN_ONLY } from './ProblemsPanel';
import { useReviewPoll } from './use-signal-review';

/** The most the API gives at once. */
const PROBLEMS_READ = 100;

/** Every important problem that is open now, whatever the lists of the page are filtered to; the most serious come first. */
export const useOpenProblems = () =>
  usePagedList<ProblemsPage>({
    list: 'problems',
    filters: { days: ALL, important: IMPORTANT, openOnly: OPEN_ONLY },
    limit: PROBLEMS_READ,
    pollEvery: useReviewPoll(),
  });
