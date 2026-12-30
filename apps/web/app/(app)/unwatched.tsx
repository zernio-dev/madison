'use client';

import { localMoment } from '@madison/core/limits/retry-time';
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
 * `soFar`: nothing says that all is fine, because some alerts of one of them were not judged yet (`waits`), it has no daily report, or its
 * checks do not come any more.
 */
export interface Empty {
  checked: boolean;
  only: string | null;
  soFar?: boolean;
  /** `running`: the daily check that judges them runs now, or waits for its turn after an order. `nextAt`: when it comes; null when only hourly alerts wait. */
  waits?: { running: boolean; nextAt: string | null } | null;
}

export function emptyOf({ status: { unwatched, firstCheck }, accounts }: Pick<FeedResponse, 'status' | 'accounts'>): Empty {
  const some = notChecked(accounts).length > 0;
  const read = accounts.filter((one) => one.firstCheck === 'done' && !one.notJudged).map(({ platform }) => platform);
  const checked = unwatched ? unwatched.checked.filter((platform) => read.includes(platform)) : some ? read : [];
  const done = accounts.filter((one) => one.firstCheck === 'done' && !unwatched?.platforms.includes(one.platform));
  const waiting = done.filter(({ dailyWaits }) => dailyWaits);
  const [first] = waiting.flatMap(({ dailyWaits }) => dailyWaits?.nextAt ?? []).sort();
  const waits = waiting.length > 0 ? { running: waiting.some(({ running }) => running.includes('daily')), nextAt: first ?? null } : null;
  return {
    checked: firstCheck === 'done' && !unwatched && !some,
    only: checked.length > 0 ? namesOf(checked) : null,
    soFar:
      waits !== null ||
      done.some(({ message, lastCheckAt }) => message?.kind === 'no-report' || message?.kind === 'no-review' || lastCheckAt),
    waits,
  };
}

/** When the last check was, while the next one is late: the older one of two that are late. One ad account of two has its name, because the other one is checked. */
export function lateText({
  accounts,
  now,
  timeZone,
}: {
  accounts: ReadonlyArray<Pick<FeedResponse['accounts'][number], 'platform' | 'firstCheck' | 'lastCheckAt'>>;
  now: Date;
  timeZone: string;
}): string | null {
  const late = accounts.filter(({ lastCheckAt }) => lastCheckAt);
  const [last] = late.flatMap(({ lastCheckAt }) => lastCheckAt ?? []).sort();
  if (!last) return null;
  const some = accounts.some(({ firstCheck, lastCheckAt }) => firstCheck !== 'off' && !lastCheckAt);
  return `The last check${some ? ` of ${namesOf(late.map(({ platform }) => platform))}` : ''} was ${localMoment(new Date(last), now, timeZone)}.`;
}

/** When the alerts that wait are judged, in the time of the reader. `next`: when the next check is, for the hourly ones. */
export function waitsText({
  waits: { running, nextAt },
  next,
  now,
  timeZone,
}: {
  waits: NonNullable<Empty['waits']>;
  next: string | null;
  now: Date;
  timeZone: string;
}): string | null {
  if (running) return 'The daily check is running.';
  if (nextAt === null) return next;
  const at = new Date(nextAt);
  return `The daily check runs ${at <= now ? 'soon' : localMoment(at, now, timeZone)}.`;
}

/** The ad accounts that no check has read well, or whose last one read nothing: their empty lists say nothing. */
export const notChecked = (accounts: FeedResponse['accounts']) =>
  accounts.filter(({ firstCheck, notJudged }) => (firstCheck !== 'done' || notJudged) && firstCheck !== 'off');

/** A check that judges alerts runs on it, or is on its way: what became of the one before is no news now. */
export const isChecking = ({ firstCheck, running }: FeedResponse['accounts'][number]): boolean =>
  firstCheck === 'running' || running.some((kind) => kind !== 'weekly');

/** When the alerts that the last daily check did not judge are looked at again; null: an hourly check does it for one of these ad accounts. */
export function judgedText({
  accounts,
  now,
  timeZone,
}: {
  accounts: FeedResponse['accounts'];
  now: Date;
  timeZone: string;
}): string | null {
  if (accounts.length === 0 || accounts.some(({ judgedAt }) => !judgedAt)) return null;
  const at = new Date(accounts.flatMap(({ judgedAt }) => judgedAt ?? []).sort()[0]!);
  return `Madison tries again ${at <= now ? 'soon' : localMoment(at, now, timeZone)}.`;
}

/**
 * What to say about the ad accounts with no good check while another one has one; `next`: when the next check is. `ended`: the ones whose
 * login ended, which the bar over the page says.
 */
export function notCheckedText({
  accounts,
  ended,
  next,
  now,
  timeZone,
}: {
  accounts: FeedResponse['accounts'];
  ended: readonly MadisonPlatform[];
  next: string | null;
  now: Date;
  timeZone: string;
}): string | null {
  // The message of the ad account says why.
  const [one] = notChecked(accounts).filter(
    ({ platform, message }) => !ended.includes(platform) && (!message || message.kind === 'no-review'),
  );
  if (!one) return null;
  const name = MADISON_PLATFORM_LABELS[one.platform];
  if (isChecking(one)) return `The check of ${name} is running.`;
  const text =
    one.firstCheck === 'failed' || one.notJudged ? `The check of ${name} did not finish.` : `Madison has not checked ${name} yet.`;
  return `${text} ${judgedText({ accounts: [one], now, timeZone }) ?? next ?? 'Run a check in Runs.'}`;
}

export const SETTING_UP = 'Madison is setting up its checks';
/** Where no try left a reason. */
export const ALERTS_MISSING = "Madison's alerts in Zernio are missing or turned off.";
export const OWNER_ALLOWS = 'Ask the owner of the workspace to allow it.';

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
