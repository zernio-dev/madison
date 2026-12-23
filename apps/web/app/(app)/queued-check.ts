import type { FeedResponse, SweepKind } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import type { FeedSweep } from '@madison/core/madison/types';

import { getJson } from './paged-list';
import { MADISON_PLATFORM_LABELS } from './platform';

/** A check that the cloud put on its queue: one run at a time, so it can wait a while there. */
const QUEUE_WAIT_MS = 5 * 60 * 1000;
const LOOK_EVERY_MS = 5 * 1000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The first look at the feed of one platform that shows the end of the run of `kind` that started after `queuedAt`; null when none came in time. */
async function endOn(platform: MadisonPlatform, kind: SweepKind, queuedAt: string, until: number): Promise<FeedSweep | null> {
  while (Date.now() < until) {
    await pause(LOOK_EVERY_MS);
    // A look with no answer is no end of the check: the next one sees it.
    const feed = await getJson<FeedResponse>(`/api/feed?platform=${platform}`).catch(() => null);
    const last = feed?.status.kinds[kind].last;
    if (last && last.startedAt >= queuedAt && last.finishedAt) return last;
  }
  return null;
}

/**
 * Waits for the runs that one press put on the queue, one per platform (`platforms`), and answers when the last one ended. The feed of all
 * platforms has the state of the first one only, so each is looked at by itself. Throws what did not end well.
 */
export async function endOfQueued(
  kind: SweepKind,
  { queuedAt, platforms }: { queuedAt: string; platforms: MadisonPlatform[] },
): Promise<string> {
  const until = Date.now() + QUEUE_WAIT_MS;
  const ends = await Promise.all(platforms.map(async (platform) => ({ platform, end: await endOn(platform, kind, queuedAt, until) })));
  const named = (list: typeof ends) => list.map(({ platform }) => MADISON_PLATFORM_LABELS[platform]).join(' and ');
  const failed = ends.filter(({ end }) => end?.status === 'failed');
  if (failed.length > 0) throw new Error(`The ${kind} check of ${named(failed)} did not finish. The next one runs by itself.`);
  const open = ends.filter(({ end }) => end === null);
  if (open.length > 0) throw new Error(`The ${kind} check of ${named(open)} still waits for its turn. Look again in a few minutes.`);
  return ends
    .map(({ end }) => end!.finishedAt!)
    .sort()
    .at(-1)!;
}
