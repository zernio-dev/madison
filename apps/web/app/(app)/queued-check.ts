import { localMoment } from '@madison/core/limits/retry-time';
import type { FeedResponse, SweepKind } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { FeedSweep } from '@madison/core/madison/types';

import { getJson } from './paged-list';
import { MADISON_PLATFORM_LABELS } from './platform';

/** A check that the cloud put on its queue: one run at a time, so it can wait a while there. */
const QUEUE_WAIT_MS = 5 * 60 * 1000;
const LOOK_EVERY_MS = 5 * 1000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The order goes before its run is there, for a moment: only a second look without both says that no check comes. */
const LOOKS_WITH_NONE = 2;

/** The run of `kind` on one platform that started at `since` or later, when it ended. `none`: no such check runs or waits. Null: not in time. */
async function endOn(platform: MadisonPlatform, kind: SweepKind, since: string, until: number): Promise<FeedSweep | 'none' | null> {
  let none = 0;
  for (; Date.now() < until; await pause(LOOK_EVERY_MS)) {
    // A look with no answer is no end of the check: the next one sees it.
    const seen = (await getJson<FeedResponse>(`/api/feed?platform=${platform}`).catch(() => null))?.status.kinds[kind];
    if (!seen) continue;
    if (seen.last && seen.last.startedAt >= since && seen.last.finishedAt) return seen.last;
    none = seen.running ? 0 : none + 1;
    if (none >= LOOKS_WITH_NONE) return 'none';
  }
  return null;
}

export interface CheckEnd {
  endedAt: string;
  /** The problems that the check found and that were not open before; null when not every ad account was checked. */
  opened: number | null;
}

/**
 * Waits for the runs that answer one press, one per platform, and says how they ended: at once when they ended before the press. The feed of
 * all platforms has the last run of the first one only, so each is looked at by itself. Null when one still runs or waits after five minutes:
 * the feed goes on saying so. Throws what did not end well.
 */
export async function endOfChecks(kind: SweepKind, since: Partial<Record<MadisonPlatform, string>>): Promise<CheckEnd | null> {
  const until = Date.now() + QUEUE_WAIT_MS;
  const asked = Object.entries(since) as Array<[MadisonPlatform, string]>;
  const ends = await Promise.all(asked.map(async ([platform, from]) => ({ platform, end: await endOn(platform, kind, from, until) })));
  const ended: Array<{ at: string; opened: number }> = [];
  for (const { platform, end } of ends) {
    const check = `The ${kind} check of ${MADISON_PLATFORM_LABELS[platform]}`;
    if (end === 'none') throw new Error(`${check} has not started yet. The next one runs by itself.`);
    // `parked`: it could read no data.
    if (end?.finishedAt && end.status !== 'ok')
      throw new Error(`${check} failed ${localMoment(new Date(end.finishedAt))}. The next one runs by itself.`);
    if (end?.finishedAt) ended.push({ at: end.finishedAt, opened: end.counts?.opened ?? 0 });
  }
  if (ended.length === 0 || ended.length < ends.length) return null;
  const [last] = ended.map(({ at }) => at).toSorted((a, b) => b.localeCompare(a));
  return { endedAt: last, opened: ended.reduce((sum, { opened }) => sum + opened, 0) };
}
