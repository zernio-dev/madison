'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { SetupAnswer } from '@madison/core/madison';

import { useSetup } from '../setup/use-setup';
import { CLOUD_KEYS_KEY } from './cloud-keys-api';

const CHANGED_KEY = ['madison-zernio-changed-at'];

/**
 * What Zernio answered last about the login or the key in use, the same for every part of Settings. `setup` is missing from a change of
 * the login or the key (`changed`) until the next answer: the one before it is about something else. `reading`: an answer is on its way.
 */
export function useZernioAnswer(): { setup: SetupAnswer | undefined; reading: boolean; changed: () => void } {
  const queryClient = useQueryClient();
  const { data, dataUpdatedAt, isFetching } = useSetup();
  const { data: changedAt = 0 } = useQuery({ queryKey: CHANGED_KEY, queryFn: () => 0, enabled: false, staleTime: Infinity });
  const changed = useCallback(() => void queryClient.setQueryData(CHANGED_KEY, Date.now()), [queryClient]);
  return { setup: dataUpdatedAt > changedAt ? data : undefined, reading: isFetching, changed };
}

/**
 * The set-up is read again by itself, and the keys are not. So each new answer of the set-up reads the keys too: another owner can connect
 * Zernio or change its rights, or its login can end, and the page follows.
 */
export function useKeysFollowSetup(): void {
  const queryClient = useQueryClient();
  const { dataUpdatedAt } = useSetup();
  const last = useRef(dataUpdatedAt);
  useEffect(() => {
    const first = last.current === 0;
    if (last.current === dataUpdatedAt) return;
    last.current = dataUpdatedAt;
    // The first answer comes beside the first read of the keys. A read that already runs goes on.
    if (!first) void queryClient.invalidateQueries({ queryKey: CLOUD_KEYS_KEY }, { cancelRefetch: false });
  }, [dataUpdatedAt, queryClient]);
}
