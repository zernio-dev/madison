'use client';

import { type QueryClient, queryOptions, useQuery } from '@tanstack/react-query';

import type { AdsConnection } from '@madison/core/madison';
import { type AdAccountChoice, isReadyToChoose } from '@madison/core/madison/setup/connect-contract';

import { listAdAccounts } from './connect-api';

/** The connection of the chosen ad account does not reach it any more. */
const ENDED = new Set<AdsConnection['state']>(['reconnect', 'not_found']);

const listOf = ({ platform, state, customerId }: AdsConnection) =>
  queryOptions({
    queryKey: ['madison-other-connection', platform, customerId, state],
    queryFn: async () => (await listAdAccounts(platform)).adAccounts,
    staleTime: 30_000,
    retry: false,
  });

/**
 * The chosen ad account through another connection in Zernio: a person who connects the same login again on another Zernio profile gets a
 * new one, and Madison stays on the old one until somebody chooses. Null while nobody knows of one. `enabled`: the person may choose.
 */
export function useOtherConnection(connection: AdsConnection, enabled: boolean): AdAccountChoice | null {
  const { state, customerId } = connection;
  const asks = enabled && customerId !== null && ENDED.has(state);
  const { data } = useQuery({ ...listOf(connection), enabled: asks });
  const other = asks && data?.find((account) => account.customerId === customerId && !account.inUse && isReadyToChoose(account));
  return other || null;
}

/** Reads the list of useOtherConnection after a login that ended now. A list that does not come leaves no other connection to offer. */
export async function lookForOtherConnection(queryClient: QueryClient, connection: AdsConnection): Promise<void> {
  const list = listOf(connection);
  // One that is on its way since before the login ended does not have the new connection.
  await queryClient.cancelQueries({ queryKey: list.queryKey });
  await queryClient.fetchQuery({ ...list, staleTime: 0 }).catch(() => undefined);
}
