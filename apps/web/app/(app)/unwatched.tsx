'use client';

import type { FeedResponse } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { ZernioConnectFrom } from '@madison/core/madison/setup/cloud-keys-contract';

import { MADISON_PLATFORM_LABELS, useWatchedAccounts, type WatchedAccount } from './platform';
import { useAccessNeed } from './settings/access-need';
import { AllowChanges, CHANGES_WAIT, VIEWS_ONLY } from './settings/ZernioLoginField';
import { useCloudKeys } from './settings/cloud-keys-api';

const namesOf = (platforms: readonly MadisonPlatform[]) => platforms.map((platform) => MADISON_PLATFORM_LABELS[platform]).join(' and ');

/**
 * What an empty list of problems means: nothing is wrong (`checked`), nothing on the platforms that are checked (`only`), or nothing yet.
 * `soFar`: the daily alerts of one of them were not judged yet, so nothing says that all is fine.
 */
export interface Empty {
  checked: boolean;
  only: string | null;
  soFar?: boolean;
}

export function emptyOf({ status: { unwatched, firstCheck }, accounts }: Pick<FeedResponse, 'status' | 'accounts'>): Empty {
  const waits = notChecked(accounts).length > 0;
  const checked = unwatched?.checked ?? (waits ? accounts.flatMap((one) => (one.firstCheck === 'done' ? [one.platform] : [])) : []);
  const soFar = accounts.some((one) => one.dailyWaits && one.firstCheck === 'done' && !unwatched?.platforms.includes(one.platform));
  return { checked: firstCheck === 'done' && !unwatched && !waits, only: checked.length > 0 ? namesOf(checked) : null, soFar };
}

/** The ad accounts that no check has read well yet: their empty lists say nothing. */
const notChecked = (accounts: FeedResponse['accounts']) =>
  accounts.filter(({ firstCheck }) => firstCheck !== 'done' && firstCheck !== 'off');

/** What to say about the ad accounts with no good check while another one has one; `next`: when the next check is. */
export function notCheckedText({ accounts, next }: { accounts: FeedResponse['accounts']; next: string | null }): string | null {
  const [one] = notChecked(accounts);
  if (!one) return null;
  const name = MADISON_PLATFORM_LABELS[one.platform];
  if (one.firstCheck === 'running') return `The check of ${name} is running.`;
  const text = one.firstCheck === 'failed' ? `The check of ${name} did not finish.` : `Madison has not checked ${name} yet.`;
  return `${text} ${next ?? 'Run a check in Runs.'}`;
}

export const SETTING_UP = 'Madison is setting up its checks';
/** Where no try left a reason. */
export const ALERTS_MISSING = "Madison's alerts in Zernio are missing or turned off.";
export const OWNER_ALLOWS = 'Ask an owner of the workspace to allow it.';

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

/** What a login that may only read keeps Madison from, and the way to change it, which the bar over the page can have already. */
export function ReadsOnly({ by, from }: { by: 'owner' | 'member'; from: ZernioConnectFrom }) {
  if (useAccessNeed()?.kind === 'right') return <p>Madison can only view your ads.</p>;
  if (by === 'member')
    return (
      <p>
        {VIEWS_ONLY} {OWNER_ALLOWS}
      </p>
    );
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
  const { state, platforms, problem, gone, late } = unwatched;
  if (state === 'making') return { state, title: SETTING_UP, act: null };
  if (state === 'made' && kinds.hourly.running) return { state, title: 'The check is running', act: null };
  // The alerts are there, and nothing reads them.
  if (late) return { state, title: 'The last check did not run', text: 'Start it in Runs.', act: null };
  if (state === 'made') return { state, title: "Madison's checks are set up", act: null };
  const act =
    readsOnly === 'asking' ? null : readsOnly === 'no' ? (
      <p>{problem ?? ALERTS_MISSING}</p>
    ) : (
      <ReadsOnly by={readsOnly} from="monitoring" />
    );
  return { state, title: notWatched({ accounts, platforms, gone }), act };
}
