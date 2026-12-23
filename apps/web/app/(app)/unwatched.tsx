'use client';

import type { FeedResponse } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { ZernioConnectFrom } from '@madison/core/madison/setup/cloud-keys-contract';

import { MADISON_PLATFORM_LABELS, useWatchedAccounts, type WatchedAccount } from './platform';
import { AllowChanges, CHANGES_WAIT } from './settings/ZernioLoginField';
import { useCloudKeys } from './settings/cloud-keys-api';

const namesOf = (platforms: readonly MadisonPlatform[]) => platforms.map((platform) => MADISON_PLATFORM_LABELS[platform]).join(' and ');

/** What an empty list of problems means: nothing is wrong (`checked`), nothing on the platforms that are checked (`only`), or nothing yet. */
export function emptyOf({ unwatched, firstCheck }: FeedResponse['status']): { checked: boolean; only: string | null } {
  return {
    checked: firstCheck === 'done' && !unwatched,
    only: unwatched && unwatched.checked.length > 0 ? namesOf(unwatched.checked) : null,
  };
}

export const SETTING_UP = 'Madison is setting up its checks';
export const OWNER_ALLOWS = 'An owner allows it in Settings.';

/** One platform of two has its name, because Madison watches the other one. `gone`: the alerts were there before. */
export function notWatched({
  accounts,
  platforms,
  gone = false,
}: {
  accounts: readonly Pick<WatchedAccount, 'platform'>[];
  platforms: readonly MadisonPlatform[];
  gone?: boolean;
}): string {
  const some = accounts.some(({ platform }) => !platforms.includes(platform));
  return `Madison does not watch your ${some ? namesOf(platforms) : 'ads'}${gone ? '' : ' yet'}`;
}

/**
 * Whether the Zernio login may only read, and who can change that: the button is for an owner, `member` is anybody else. `no`: the login
 * may change ads, or there is none. `asking`: not known yet.
 */
export function useReadsOnly({ enabled }: { enabled: boolean }): 'asking' | 'owner' | 'member' | 'no' {
  const { data: keys, isError } = useCloudKeys({ enabled });
  if (enabled && !keys && !isError) return 'asking';
  const login = keys?.zernioLogin;
  if (login?.state !== 'connected' || login.mayWrite) return 'no';
  return keys?.canChange ? 'owner' : 'member';
}

/** What a login that may only read keeps Madison from, and the way to change it. */
export function ReadsOnly({ by, from }: { by: 'owner' | 'member'; from: ZernioConnectFrom }) {
  if (by === 'member') return <p>{OWNER_ALLOWS}</p>;
  return (
    <div className="space-y-3">
      <p>{CHANGES_WAIT}</p>
      <AllowChanges from={from} size="sm" />
    </div>
  );
}

/**
 * The ad accounts that no check of Madison's watches: what to say about them, and the way to change it. A Zernio login that may only
 * read cannot make the alerts that the checks read: an owner gives it the right to at Zernio. Null: something watches each of them.
 */
export function useUnwatched({ unwatched, kinds }: FeedResponse['status'], { cloud }: { cloud: boolean }) {
  const accounts = useWatchedAccounts();
  const missing = unwatched?.state === 'missing';
  const readsOnly = useReadsOnly({ enabled: cloud && missing });
  if (!unwatched) return null;
  const { state, platforms, problem, gone } = unwatched;
  if (state === 'making') return { state, title: SETTING_UP, act: null };
  if (state === 'made') return { state, title: kinds.hourly.running ? 'The check is running' : "Madison's checks are set up", act: null };
  const act =
    readsOnly === 'asking' ? null : readsOnly === 'no' ? (
      <p>{problem ?? "Madison's alerts in Zernio are missing or turned off."}</p>
    ) : (
      <ReadsOnly by={readsOnly} from="monitoring" />
    );
  return { state, title: notWatched({ accounts, platforms, gone }), act };
}
