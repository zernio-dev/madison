import type { MadisonConfig } from '@madison/core/madison/config';

/**
 * The ad accounts that this install's settings name, as the browser needs them. With none chosen, config.ts holds two
 * placeholders that stand for no account: they are not shown, so no page offers a platform or a campaign that is not there.
 */
export function watchedAccounts({
  accounts,
  chosen,
}: {
  accounts: readonly MadisonConfig[];
  chosen: ReadonlyArray<{ customerId: string }> | undefined;
}): Array<Pick<MadisonConfig, 'customerId' | 'platform' | 'currency' | 'timeZone'>> {
  const named = new Set(chosen?.map(({ customerId }) => customerId));
  return accounts
    .filter(({ customerId }) => named.has(customerId))
    .map(({ customerId, platform, currency, timeZone }) => ({ customerId, platform, currency, timeZone }));
}
