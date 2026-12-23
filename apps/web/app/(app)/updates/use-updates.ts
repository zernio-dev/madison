'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Updates } from '@madison/core/madison/updates/updates';

import { getJson, postJson } from '../paged-list';

const UPDATES_KEY = ['madison-updates'];

/**
 * The version that runs, and the newer release that Madison knows. The check of the day starts from here, behind the page: what is
 * stored shows first, and a check that fails says nothing.
 */
export function useUpdates({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: UPDATES_KEY,
    queryFn: async ({ client, signal }) => {
      const stored = await getJson<Updates>('/api/updates');
      // The person pressed the switch meanwhile: its answer is the newer one.
      if (!stored.due || signal.aborted) return stored;
      client.setQueryData(UPDATES_KEY, stored);
      return postJson<Updates>('/api/updates/check', {}).catch(() => stored);
    },
    enabled,
    retry: false,
    staleTime: 5 * 60 * 1000,
    refetchInterval: 60 * 60 * 1000,
  });
}

/** The switch of Settings. A look that still runs is dropped: it could bring the state from before the press. */
export function useUpdateSwitch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (on: boolean) => {
      await client.cancelQueries({ queryKey: UPDATES_KEY });
      return postJson<Updates>('/api/updates', { on });
    },
    onSuccess: (now) => client.setQueryData(UPDATES_KEY, now),
  });
}
