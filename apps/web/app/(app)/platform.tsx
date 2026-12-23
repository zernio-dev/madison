'use client';

import { createContext, useContext } from 'react';
import type { FilterOption } from '@/components/ui/filter-dropdown';
import { MADISON_PLATFORM_NAMES, type MadisonConfig, type MadisonPlatform } from '@madison/core/madison/config';
import { PlatformTile, type PlatformType } from '@/libs/platform-icons';

export const ALL_PLATFORMS = 'all';

/** The icon of each account's ad platform. */
export const MADISON_PLATFORM_ICONS: Record<MadisonPlatform, PlatformType> = { google: 'googleads', meta: 'metaads' };

/** The ad network's full name, as the platform filter and the routine picker write it. The badge writes the short name. */
export const MADISON_PLATFORM_LABELS: Record<MadisonPlatform, string> = { google: 'Google Ads', meta: 'Meta Ads' };

/** Every platform's icon side by side, so "All platforms" shows what it covers. */
function AllPlatformsIcon() {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <PlatformTile platform={MADISON_PLATFORM_ICONS.google} size="sm" />
      <PlatformTile platform={MADISON_PLATFORM_ICONS.meta} size="sm" />
    </span>
  );
}

const PLATFORM_OPTIONS: FilterOption[] = [
  { value: ALL_PLATFORMS, label: 'All platforms', icon: AllPlatformsIcon },
  { value: 'google', label: MADISON_PLATFORM_LABELS.google, platform: MADISON_PLATFORM_ICONS.google },
  { value: 'meta', label: MADISON_PLATFORM_LABELS.meta, platform: MADISON_PLATFORM_ICONS.meta },
];
export type PlatformView = MadisonPlatform | typeof ALL_PLATFORMS;

/** The platform the whole page is narrowed to; every list reads it, so one pick moves them all. */
const PlatformContext = createContext<PlatformView>(ALL_PLATFORMS);
export const PlatformProvider = PlatformContext.Provider;
export const usePlatform = () => useContext(PlatformContext);

/** An ad account Madison watches, as the browser needs it. */
export type WatchedAccount = Pick<MadisonConfig, 'customerId' | 'platform'> & Partial<Pick<MadisonConfig, 'currency' | 'timeZone'>>;

/**
 * The accounts Madison watches, from the app layout. The browser cannot read the company's madison.yaml, so there
 * `madisonAccounts()` of `@madison/core/madison/config` is not this install's list.
 */
const AccountsContext = createContext<readonly WatchedAccount[] | null>(null);
export const AccountsProvider = AccountsContext.Provider;
export function useWatchedAccounts(): readonly WatchedAccount[] {
  const accounts = useContext(AccountsContext);
  if (!accounts) throw new Error('useWatchedAccounts needs the AccountsProvider of the app layout');
  return accounts;
}

/** The time zone of each account Madison watches. */
export const useAccountZones = (): Array<{ platform: MadisonPlatform; timeZone: string }> =>
  (useContext(AccountsContext) ?? []).flatMap(({ platform, timeZone }) => (timeZone ? [{ platform, timeZone }] : []));

/** `Google Ads`, as the rule form names an account (two of one platform with their ids), and its currency. An account that is not watched: its id. */
export const useAccountFacts = (customerId: string): AccountFacts => accountFacts(useContext(AccountsContext) ?? [], customerId);

/** The same names, for a list of accounts. */
export function useAccountNames(): (customerId: string) => string {
  const accounts = useContext(AccountsContext) ?? [];
  return (customerId) => accountFacts(accounts, customerId).name;
}

/** The currencies, for a list of accounts. */
export function useAccountCurrencies(): (customerId: string) => string | undefined {
  const accounts = useContext(AccountsContext) ?? [];
  return (customerId) => accountFacts(accounts, customerId).currency;
}

interface AccountFacts {
  name: string;
  currency?: string;
}

function accountFacts(accounts: readonly WatchedAccount[], customerId: string): AccountFacts {
  const account = accounts.find((one) => one.customerId === customerId);
  if (!account) return { name: `Ad account ${customerId}` };
  const label = MADISON_PLATFORM_LABELS[account.platform];
  const alone = accounts.filter(({ platform }) => platform === account.platform).length === 1;
  return { name: alone ? label : `${label} ${customerId}`, currency: account.currency };
}

/** The company's own page with the spend, clicks and conversions of every campaign (`adsDashboardUrl` in its settings), from the app layout. Null shows no link. */
const AdsDashboardContext = createContext<string | null>(null);
export const AdsDashboardProvider = AdsDashboardContext.Provider;
export const useAdsDashboardUrl = () => useContext(AdsDashboardContext);

/** The platform picker's choices: every platform at once, then each one this install watches. */
export function usePlatformOptions(): FilterOption[] {
  const watched = useWatchedAccounts();
  return PLATFORM_OPTIONS.filter(({ value }) => value === ALL_PLATFORMS || watched.some(({ platform }) => platform === value));
}

/** A platform's logo where it stands without its name: a screen reader gets the name. */
export function PlatformLogo({ platform, size = 'md' }: { platform: MadisonPlatform; size?: 'md' | 'lg' }) {
  return (
    <span role="img" aria-label={MADISON_PLATFORM_NAMES[platform]} className="inline-flex shrink-0">
      <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size={size} />
    </span>
  );
}

/**
 * Which account a row is from. Shown only while the page lists both platforms, since narrowed to one every row is from it;
 * `always` keeps it on a row the platform made itself, where it says who.
 */
export function PlatformBadge({ platform, always = false }: { platform: MadisonPlatform | undefined; always?: boolean }) {
  const view = usePlatform();
  if (!platform || (view !== ALL_PLATFORMS && !always)) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-sm text-foreground">
      <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="md" />
      {MADISON_PLATFORM_NAMES[platform]}
    </span>
  );
}
