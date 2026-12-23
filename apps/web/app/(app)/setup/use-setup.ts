'use client';

import { useQuery } from '@tanstack/react-query';

import type { SetupAnswer } from '@madison/core/madison';

import { getJson } from '../paged-list';

/** Outside MADISON_QUERY_KEY: the Refresh button of Monitoring must not wait for Zernio and the agent service. */
export const SETUP_KEY = ['madison-setup'];

/** People finish a step in another window, so a page that shows the steps looks again often. */
const STEPS_POLL_MS = 10 * 1000;
/** The notice goes away soon after its reason does, such as an agent service that only restarted. */
const ATTENTION_POLL_MS = 60 * 1000;
const POLL_MS = 5 * 60 * 1000;
const FRESH_MS = 30 * 1000;

/**
 * `showsSteps`: the page shows the steps themselves, not only that one needs attention. It reads them each time the person comes back to
 * its tab, so what they did at Zernio in another one shows by itself. `follows`: it looks often also while nothing needs attention.
 */
export function useSetup({ showsSteps = false, follows = false }: { showsSteps?: boolean; follows?: boolean } = {}) {
  return useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => getJson<SetupAnswer>('/api/setup'),
    staleTime: FRESH_MS,
    refetchOnWindowFocus: showsSteps ? 'always' : true,
    refetchInterval: ({ state }) =>
      // Setup waits in the terminal for the choice about the earlier data, or the person chose to start fresh: the page follows
      // it closely (setup can stop with no delete, and the page then shows that the data stays).
      state.data?.earlierData && state.data.earlierData.choice !== 'keep'
        ? STEPS_POLL_MS
        : !state.data?.attention && !follows
          ? POLL_MS
          : showsSteps
            ? STEPS_POLL_MS
            : ATTENTION_POLL_MS,
    retry: false,
  });
}
