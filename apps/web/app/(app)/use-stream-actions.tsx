'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/sonner';
import type { ReviewFeedback, StreamPage } from '@madison/core/madison';
import { NoModelGiven, useModelNeed } from './model-provider/model-need';
import { MADISON_QUERY_KEY, postJson } from './paged-list';

const REVIEW_POLL_MS = 5000;

interface StreamFeedback {
  itemId: string;
  feedback: ReviewFeedback;
  note: string | undefined;
}

interface Dismissal {
  ids: string[];
  dismissed: boolean;
}

function postStreamFeedback({ itemId, feedback, note }: StreamFeedback): Promise<void> {
  return postJson(`/api/stream/${itemId}/feedback`, { feedback, ...(note ? { note } : {}) });
}

function postReview(itemId: string): Promise<void> {
  return postJson(`/api/alerts/${itemId}/review`, {});
}

function postDismissal({ ids, dismissed }: Dismissal): Promise<void> {
  return postJson('/api/stream/dismiss', { ids, dismissed });
}

/** How often to read the stream while Madison is reviewing an alert on the page, undefined when she is not. */
export function pollWhileReviewing(page: StreamPage | undefined): number | undefined {
  const reviewing = page?.items.some((entry) => entry.type === 'item' && entry.item.review?.status === 'running');
  return reviewing ? REVIEW_POLL_MS : undefined;
}

/** The ids of what is still on the page and can be cleared: a report only has one when Madison wrote on it. */
export function clearableIds(page: StreamPage | undefined): string[] {
  const items = (page?.items ?? []).flatMap((entry) => (entry.type === 'item' ? [entry.item] : entry.entry.item ? [entry.entry.item] : []));
  return items.filter((item) => item.dismissedAt === null).map((item) => item.id);
}

/** Rating, clearing and restoring, and asking for a review of, the items of the stream, wherever a tab lists them. */
export function useStreamActions() {
  const queryClient = useQueryClient();
  const { withModel } = useModelNeed();
  const refreshStream = () => queryClient.invalidateQueries({ queryKey: [...MADISON_QUERY_KEY, 'stream'] });
  const feedback = useMutation({
    mutationFn: postStreamFeedback,
    onSuccess: async () => {
      await refreshStream();
      toast.success('Noted, Madison will see it');
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  const dismiss = useMutation({
    mutationFn: postDismissal,
    onSuccess: async (_result, { ids, dismissed }) => {
      await refreshStream();
      const what = ids.length === 1 ? 'Item' : `${ids.length} items`;
      if (!dismissed) {
        toast.success(`${what} restored`);
        return;
      }
      toast(`${what} cleared`, {
        duration: 6000,
        action: { label: 'Undo', onClick: () => dismiss.mutate({ ids, dismissed: false }) },
      });
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  const review = useMutation({
    mutationFn: (itemId: string) => withModel(() => postReview(itemId)),
    onSuccess: async () => {
      await refreshStream();
      toast.success('Madison is reviewing it');
    },
    onError: (err: Error) => {
      if (!(err instanceof NoModelGiven)) toast.error(err.message, { duration: 6000 });
    },
  });
  return {
    /** The alert whose review is being requested. */
    reviewing: review.isPending ? review.variables : null,
    onReview: (itemId: string) => review.mutate(itemId),
    /** The item whose answer is being saved, or '' while a clear is. */
    pending: feedback.isPending ? feedback.variables.itemId : dismiss.isPending ? '' : null,
    onFeedback: (itemId: string, verdict: ReviewFeedback, note: string | undefined) => feedback.mutate({ itemId, feedback: verdict, note }),
    onDismiss: (itemId: string, dismissed: boolean) => dismiss.mutate({ ids: [itemId], dismissed }),
    onClearAll: (ids: string[]) => dismiss.mutate({ ids, dismissed: true }),
  };
}
