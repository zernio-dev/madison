import { localMoment } from '@madison/core/limits/retry-time';
import type { FeedResponse, SweepKind } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { CheckRefusal } from '@madison/core/madison/services/check-refusal';
import type { FeedSweep } from '@madison/core/madison/types';

import { getJson } from './paged-list';
import { MADISON_PLATFORM_LABELS } from './platform';

/** A check that the cloud put on its queue: one run at a time, so it can wait a while there. */
const QUEUE_WAIT_MS = 5 * 60 * 1000;
const LOOK_EVERY_MS = 5 * 1000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The order goes before its run is there, for a moment: only a second look without both says that no check comes. */
const LOOKS_WITH_NONE = 2;

/** What to say of the check after one that gave no result; nothing when none is planned, or when that time went by meanwhile. */
export const nextByItself = (nextAt: string | null): string =>
  nextAt && Date.parse(nextAt) > Date.now() ? ` The next one starts by itself ${localMoment(new Date(nextAt))}.` : '';

const HOUR_MS = 3_600_000;
/** The check of this hour ended badly before the press, which started nothing: the queue runs a kind once in an hour. */
const nextByHand = (nextAt: string | null, startedAt: string): string =>
  nextByItself(nextAt) || ` You can start one again ${localMoment(new Date((Math.floor(Date.parse(startedAt) / HOUR_MS) + 1) * HOUR_MS))}.`;

/** The check read nothing. `again`: a new one can start at once, on a self-hosted Madison. */
export class NoDataError extends Error {
  readonly details: { reason?: CheckRefusal };
  constructor(message: string, { again }: { again: boolean }) {
    super(message);
    this.details = again ? { reason: 'again' } : {};
  }
}

interface End {
  run: FeedSweep | 'none' | null;
  nextAt: string | null;
  /** The first look saw the end: the check ran before the press. */
  before?: boolean;
}

/** The run of `kind` on one platform that started at `since` or later, when it ended. `none`: no such check runs or waits. Null: not in time. */
async function endOn(platform: MadisonPlatform, kind: SweepKind, since: string, until: number): Promise<End> {
  let none = 0;
  for (let look = 0; Date.now() < until; look += 1, await pause(LOOK_EVERY_MS)) {
    // A look with no answer is no end of the check: the next one sees it.
    const seen = (await getJson<FeedResponse>(`/api/feed?platform=${platform}`).catch(() => null))?.status.kinds[kind];
    if (!seen) continue;
    const { nextAt } = seen;
    if (seen.last && seen.last.startedAt >= since && seen.last.finishedAt) return { run: seen.last, nextAt, before: look === 0 };
    none = seen.running ? 0 : none + 1;
    if (none >= LOOKS_WITH_NONE) return { run: 'none', nextAt };
  }
  return { run: null, nextAt: null };
}

export interface CheckEnd {
  endedAt: string;
  /** The problems that the check found and that were not open before; null when not every ad account was checked. */
  opened: number | null;
  /** Every check of the answer ended before the press, which started nothing. */
  before?: true;
}

/**
 * Waits for the runs that answer one press, one per platform, and says how they ended: at once when they ended before the press. The feed of
 * all platforms has the last run of the first one only, so each is looked at by itself. Null when one still runs or waits after five minutes:
 * the feed goes on saying so. Throws what did not end well. `cloud`: a new one waits for the next hour.
 */
export async function endOfChecks(
  kind: SweepKind,
  since: Partial<Record<MadisonPlatform, string>>,
  { cloud }: { cloud: boolean },
): Promise<CheckEnd | null> {
  const until = Date.now() + QUEUE_WAIT_MS;
  const asked = Object.entries(since) as Array<[MadisonPlatform, string]>;
  const ends = await Promise.all(asked.map(async ([platform, from]) => ({ platform, ...(await endOn(platform, kind, from, until)) })));
  const ended: Array<{ at: string; opened: number }> = [];
  for (const { platform, run: end, nextAt, before } of ends) {
    const check = `The ${kind} check of ${MADISON_PLATFORM_LABELS[platform]}`;
    if (end === 'none') throw new Error(`${check} has not started yet.${nextByItself(nextAt)}`);
    if (end?.finishedAt && end.status !== 'ok') {
      const at = localMoment(new Date(end.finishedAt));
      const next = before && cloud ? nextByHand(nextAt, end.startedAt) : nextByItself(nextAt);
      const ran = before ? `${check} ran already ${at} and` : check;
      if (end.status === 'parked') throw new NoDataError(`${ran} got no data from Zernio.${next}`, { again: !cloud });
      throw new Error(before ? `${ran} failed.${next}` : `${check} failed ${at}.${next}`);
    }
    if (end?.finishedAt) ended.push({ at: end.finishedAt, opened: end.counts?.opened ?? 0 });
  }
  if (ended.length === 0 || ended.length < ends.length) return null;
  const [last] = ended.map(({ at }) => at).toSorted((a, b) => b.localeCompare(a));
  return {
    endedAt: last,
    opened: ended.reduce((sum, { opened }) => sum + opened, 0),
    ...(ends.every(({ before }) => before) ? { before: true } : {}),
  };
}
