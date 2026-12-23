'use client';

import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';

import type { SetupAnswer } from '@madison/core/madison';

import { getJson } from '../paged-list';

/** Outside MADISON_QUERY_KEY: the Refresh button of Monitoring must not wait for Zernio and the agent service. */
export const SETUP_KEY = ['madison-setup'];

/** The answer after a full look that failed: what was not known yet is not known, and no row waits for it any more. */
const withoutWait = ({ later: _later, ...seen }: SetupAnswer): SetupAnswer => ({
  ...seen,
  ads: seen.ads.map(({ checking: _checking, ...connection }) => connection),
});

/** People finish a step in another window, so a page that shows the steps looks again often. */
const STEPS_POLL_MS = 10 * 1000;
/** The notice goes away soon after its reason does, such as an agent service that only restarted. */
const ATTENTION_POLL_MS = 60 * 1000;
const POLL_MS = 5 * 60 * 1000;
const FRESH_MS = 30 * 1000;
/** Zernio has a new connection long before this. A page that stays open then looks as seldom as any other. */
const FOLLOW_MS = 10 * 60 * 1000;

/**
 * `showsSteps`: the page shows the steps themselves, not only that one needs attention. It reads them each time the person comes back to
 * its tab, so what they did at Zernio in another one shows by itself. `follows`: it looks often also while nothing needs attention,
 * for ten minutes at most. `opens`: the page is empty until it has the first answer, so that one does not wait long for Zernio. The full
 * one follows at once (`later`).
 */
export function useSetup({
  showsSteps = false,
  follows = false,
  opens = false,
}: { showsSteps?: boolean; follows?: boolean; opens?: boolean } = {}) {
  const followsSince = useRef(0);
  useEffect(() => {
    followsSince.current = follows ? Date.now() : 0;
  }, [follows]);
  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: async ({ client }) => {
      if (opens && !client.getQueryData(SETUP_KEY)) return getJson<SetupAnswer>('/api/setup?look=quick');
      try {
        return await getJson<SetupAnswer>('/api/setup');
      } catch (error) {
        const seen = client.getQueryData<SetupAnswer>(SETUP_KEY);
        if (!seen?.later) throw error;
        return withoutWait(seen);
      }
    },
    staleTime: FRESH_MS,
    refetchOnWindowFocus: showsSteps ? 'always' : true,
    refetchInterval: ({ state }) =>
      // Setup waits in the terminal for the choice about the earlier data, or the person chose to start fresh: the page follows
      // it closely (setup can stop with no delete, and the page then shows that the data stays).
      state.data?.earlierData && state.data.earlierData.choice !== 'keep'
        ? STEPS_POLL_MS
        : !state.data?.attention && !(showsSteps && state.data?.modelNone) && Date.now() - followsSince.current > FOLLOW_MS
          ? POLL_MS
          : showsSteps
            ? STEPS_POLL_MS
            : ATTENTION_POLL_MS,
    retry: false,
  });
  const { refetch } = setup;
  const later = setup.data?.later === true;
  useEffect(() => {
    if (later) void refetch({ cancelRefetch: false });
  }, [later, refetch]);
  useEffect(() => {
    if (!showsSteps) return;
    // Two windows side by side both stay visible: a click back into this one is a focus, and no change of the visibility.
    const back = () => void refetch({ cancelRefetch: false });
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [showsSteps, refetch]);
  return setup;
}
