'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/sonner';
import { MADISON_QUERY_KEY, postJson } from './paged-list';

interface Clearing {
  ids: string[];
  cleared: boolean;
}

const postClearing = ({ ids, cleared }: Clearing) => postJson<{ ids: string[] }>('/api/findings/clear', { ids, cleared });

/** Clears signals off the open problems (one, or the page's open ones, with an undo), or brings cleared ones back. */
export function useClearSignal() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: MADISON_QUERY_KEY });
  const restore = useMutation({
    mutationFn: (ids: string[]) => postClearing({ ids, cleared: false }),
    onSuccess: async (_result, ids) => {
      await refresh();
      toast.success(ids.length === 1 ? 'Signal restored' : `${ids.length} signals restored`);
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  const offerUndo = (ids: string[]) =>
    toast(`${ids.length === 1 ? 'Signal cleared' : `${ids.length} signals cleared`}, kept in History`, {
      duration: 6000,
      action: { label: 'Undo', onClick: () => restore.mutate(ids) },
    });
  const clear = useMutation({
    mutationFn: (ids: string[]) => postClearing({ ids, cleared: true }),
    onSuccess: async ({ ids }) => {
      await refresh();
      if (ids.length > 0) offerUndo(ids);
    },
    onError: (err: Error) => toast.error(err.message, { duration: 6000 }),
  });
  return {
    pending: clear.isPending || restore.isPending,
    setCleared: (id: string, cleared: boolean) => (cleared ? clear.mutate([id]) : restore.mutate([id])),
    clearMany: (ids: string[]) => clear.mutate(ids),
  };
}
