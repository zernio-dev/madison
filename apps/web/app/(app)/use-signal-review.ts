'use client';

import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/sonner';
import type { AlertReview, ProblemsPage } from '@madison/core/madison';
import { NoModelGiven, useModelNeed } from './model-provider/model-need';
import { MADISON_QUERY_KEY, postJson } from './paged-list';

const REVIEW_POLL_MS = 5000;

/** How often to read a list of problems while Madison reviews one of them, undefined when she does not. */
export const pollWhileSignalReviewed = (page: ProblemsPage | undefined) =>
  page?.items.some((problem) => problem.reviewRequest?.status === 'running') ? REVIEW_POLL_MS : undefined;

/** A review takes minutes. One that got stuck counts as running for days: the page then reads as seldom as ever. */
const REVIEW_FOLLOW_MS = 10 * 60 * 1000;

/** The same for a list that is read on a page that stays open: often for the first minutes of each review only. */
export function useReviewPoll() {
  const since = useRef(new Map<string, number>());
  return useCallback((page: ProblemsPage | undefined) => {
    const running = page?.items.filter((problem) => problem.reviewRequest?.status === 'running') ?? [];
    const now = Date.now();
    since.current = new Map(running.map(({ id }) => [id, since.current.get(id) ?? now]));
    return [...since.current.values()].some((at) => now - at < REVIEW_FOLLOW_MS) ? REVIEW_POLL_MS : undefined;
  }, []);
}

/**
 * Asks Madison to review one signal. Where the review stands comes from the server with the list, so it survives a tab switch:
 * the request counts as reviewing until the refreshed list says so itself.
 */
export function useSignalReview({ findingId, request }: { findingId: string; request: AlertReview | null }) {
  const queryClient = useQueryClient();
  const { withModel } = useModelNeed();
  const ask = useMutation({
    mutationFn: () => withModel(() => postJson(`/api/findings/${findingId}/review`, {})),
    onSuccess: async () => {
      toast.success('Madison is reviewing it');
      await queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
    },
    onError: (err: Error) => {
      if (!(err instanceof NoModelGiven)) toast.error(err.message, { duration: 6000 });
    },
  });
  return { ask: () => ask.mutate(), reviewing: ask.isPending || request?.status === 'running' };
}
