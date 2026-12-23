'use client';

import { useQuery } from '@tanstack/react-query';

import { localMoment } from '@madison/core/limits/retry-time';
import type { RulesStatus } from '@madison/core/madison/setup/rules-contract';

import { getJson } from '../paged-list';

export const RULES_KEY = ['madison-setup-rules'];

/** While the server makes rules, the line changes within seconds. */
const MAKING_POLL_MS = 3 * 1000;
/** A failed try is tried again by the scheduler, minutes later at the soonest. */
const POLL_MS = 60 * 1000;

/**
 * Madison's own rules on the chosen ad accounts, as the server records them: the server makes them when an ad account is chosen, and
 * the scheduler tries again after a failure. The page only reads. `enabled`: an ad account is chosen.
 */
export function useRulesStatus(enabled: boolean) {
  return useQuery({
    queryKey: RULES_KEY,
    // An answer without the list shows no line, and breaks nothing.
    queryFn: async () => (await getJson<{ rules?: RulesStatus[] }>('/api/setup/rules')).rules ?? [],
    enabled,
    refetchInterval: ({ state }) => (state.data?.some((rules) => rules.state === 'making') ? MAKING_POLL_MS : POLL_MS),
    retry: false,
  });
}

/** One line for a person: the rules are being made, are ready, or failed, with the time of the next try when there is one. */
export function rulesLine(rules: RulesStatus): string {
  if (rules.state === 'making') return 'Making alert rules…';
  if (rules.state === 'ready') return 'Alert rules ready.';
  const at = rules.nextTryAt ? localMoment(new Date(rules.nextTryAt)) : null;
  return ['Alert rules not made yet.', rules.problem, at ? `Madison tries again ${at}.` : null].filter(Boolean).join(' ');
}
