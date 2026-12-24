'use client';

import { useQuery } from '@tanstack/react-query';

import type { AdsConnection, ZernioState } from '@madison/core/madison';
import { accountsNeedAttention } from '@madison/core/madison/setup/contract';
import type { AccountDetails } from '@madison/core/madison/setup/account-details-contract';

import { getJson } from '../paged-list';
import { useSetupLooks } from '../setup/use-setup';

/** Under it, a save of an ad account reads the details again (ConnectAds). */
export const ACCOUNT_DETAILS_KEY = ['madison-ad-accounts'];
/** The hourly checks and the daily figures move slowly. */
const POLL_MS = 5 * 60 * 1000;

export interface AdAccounts {
  zernio: ZernioState;
  cloud: boolean;
  connections: AdsConnection[];
}

/**
 * The one place that says where the list of the Ad accounts page comes from: the connections as the set-up reads them from Zernio, and
 * beside them what Madison knows itself (`details`, a read of its own, so that a slow Zernio does not hold it back).
 * `follows`: as of useSetup, while the person is back from a login of an ad platform.
 */
export function useAdAccounts({ follows = false }: { follows?: boolean } = {}) {
  const { setup, rests } = useSetupLooks({ showsSteps: true, follows });
  const details = useQuery({
    queryKey: ACCOUNT_DETAILS_KEY,
    queryFn: async () => (await getJson<{ accounts: AccountDetails[] }>('/api/ad-accounts')).accounts,
    refetchInterval: POLL_MS,
    retry: false,
  });
  const accounts: AdAccounts | null = setup.data
    ? { zernio: setup.data.zernio, cloud: setup.data.cloud === true, connections: setup.data.ads }
    : null;
  return {
    accounts,
    /** Also while it is read once more after a failure: the page then waits again. */
    loading: accounts === null && setup.isFetching,
    error: setup.error?.message ?? null,
    refetch: () => setup.refetch(),
    /** Something is still missing, and the page does not look often any more. */
    rests: rests && setup.data !== undefined && accountsNeedAttention(setup.data),
    details,
  };
}
