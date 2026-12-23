'use client';

import { useQueries } from '@tanstack/react-query';

import type { SetupAnswer } from '@madison/core/madison';
import { hasWorkingAdAccount } from '@madison/core/madison/setup/contract';
import { isReadyToChoose } from '@madison/core/madison/setup/connect-contract';

import { MADISON_QUERY_KEY } from '../paged-list';
import { listAdAccounts, ListsAreBusy } from './connect-api';

/**
 * Whether the person has no ad account to choose: Zernio works, no chosen ad account does, and no platform is connected, or the ones that are connected have no ad
 * account that Madison can work on. A list that Zernio does not give counts as none, as on the server (hasAdAccountToChoose), which checks it again: a
 * login of an ad platform that does not work stops nobody.
 */
export function useNoAdAccount({ zernio, ads }: Pick<SetupAnswer, 'zernio' | 'ads'>, { enabled }: { enabled: boolean }): boolean {
  const asks = enabled && zernio === 'connected' && !hasWorkingAdAccount(ads);
  const connected = ads.filter(({ state }) => state !== 'missing');
  const lists = useQueries({
    queries: connected.map(({ platform }) => ({
      queryKey: [...MADISON_QUERY_KEY, 'ad-accounts-to-choose', platform],
      queryFn: () => listAdAccounts(platform),
      enabled: asks,
      staleTime: 30 * 1000,
      // It was not read: that is no answer, so it is asked again.
      retry: (_failures: number, error: Error) => error instanceof ListsAreBusy,
      retryDelay: 3000,
    })),
  });
  return asks && lists.every(({ data, isError }) => (data ? !data.adAccounts.some(isReadyToChoose) : isError));
}
