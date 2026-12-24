'use client';

import { useEffect, useState } from 'react';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';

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
/** A person finishes a step, and Zernio has a new connection, long before this. A page that stays open then looks as seldom as any other. */
const FOLLOW_MS = 10 * 60 * 1000;

/** When something began to need a person, as this window saw it: the dots and the bar are on every page, and a new page starts no new ten minutes. */
const neededSince = new WeakMap<QueryClient, number>();
function noteNeed(client: QueryClient, { attention }: SetupAnswer): void {
  if (!attention) neededSince.delete(client);
  else if (!neededSince.has(client)) neededSince.set(client, Date.now());
}

/**
 * Of a page that only says that something needs a person: it looks each minute for ten minutes, then as seldom as any other page, and once
 * when the person comes back into its window.
 *
 * `showsSteps`: the page shows the steps themselves, not only that one needs attention. It reads them each time the person comes back to
 * its tab, so what they did at Zernio in another one shows by itself. It looks often for ten minutes at most, then as seldom as any other
 * page (`rests` of useSetupLooks). `follows`: it looks often also while nothing needs attention. `opens`: the page is empty until it has
 * the first answer, so that one does not wait long for Zernio. The full one follows at once (`later`).
 */
export const useSetup = (page: SetupPageKind = {}) => useSetupLooks(page).setup;

interface SetupPageKind {
  showsSteps?: boolean;
  follows?: boolean;
  opens?: boolean;
}

/** As useSetup, for a page with a button to look again. `rests`: the page does not look often any more. */
export function useSetupLooks({ showsSteps = false, follows = false, opens = false }: SetupPageKind) {
  const client = useQueryClient();
  const [rests, setRests] = useState(false);
  useEffect(() => {
    setRests(false);
    const timer = setTimeout(() => setRests(true), FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [follows]);
  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: async () => {
      if (opens && !client.getQueryData(SETUP_KEY)) return getJson<SetupAnswer>('/api/setup?look=quick');
      try {
        const answer = await getJson<SetupAnswer>('/api/setup');
        noteNeed(client, answer);
        return answer;
      } catch (error) {
        const seen = client.getQueryData<SetupAnswer>(SETUP_KEY);
        if (!seen?.later) throw error;
        noteNeed(client, seen);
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
        : !state.data?.attention && (!follows || rests)
          ? POLL_MS
          : !showsSteps
            ? Date.now() - (neededSince.get(client) ?? Date.now()) < FOLLOW_MS
              ? ATTENTION_POLL_MS
              : POLL_MS
            : rests
              ? POLL_MS
              : STEPS_POLL_MS,
    retry: false,
  });
  const { refetch } = setup;
  const later = setup.data?.later === true;
  const needed = setup.data?.attention === true;
  useEffect(() => {
    if (later) void refetch({ cancelRefetch: false });
  }, [later, refetch]);
  useEffect(() => {
    if (!showsSteps && !needed) return;
    // Two windows side by side both stay visible: a click back into this one is a focus, and no change of the visibility.
    const back = () => {
      const { dataUpdatedAt = 0 } = client.getQueryState(SETUP_KEY) ?? {};
      if (showsSteps || Date.now() - dataUpdatedAt > FRESH_MS) void refetch({ cancelRefetch: false });
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [showsSteps, needed, client, refetch]);
  return { setup, rests };
}
