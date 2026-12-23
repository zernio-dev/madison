'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/sonner';
import type { AlertReview } from '@madison/core/madison';
import { MADISON_QUERY_KEY, postJson } from './paged-list';

/**
 * Asks Madison to review one signal. Where the review stands comes from the server with the list, so it survives a tab switch:
 * the request counts as reviewing until the refreshed list says so itself.
 */
export function useSignalReview({ findingId, request }: { findingId: string; request: AlertReview | null }) {
  const queryClient = useQueryClient();
  const ask = useMutation({
    mutationFn: () => postJson(`/api/findings/${findingId}/review`, {}),
    onSuccess: async () => {
      toast.success('Madison is reviewing it');
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  return { ask: () => ask.mutate(), reviewing: ask.isPending || request?.status === 'running' };
}
