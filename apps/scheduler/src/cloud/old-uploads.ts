import { getDb } from '@madison/core/db/client';
import { madisonWorkspaces } from '@madison/core/db/schema/madison-tenancy';
import type { R2BucketLike } from '@madison/core/madison/brain/store/r2';
import type { RunLogger } from '../run-scheduled';
import { inTime, shuffled } from './purge-deleted';

const DAY_MS = 24 * 60 * 60_000;
/** Nothing new starts after this time: the rest goes on the next day. */
const BUDGET_MS = 60_000;
/** The zip of an import, as core's brain/store/r2.ts writes it. */
const UPLOAD = /^ws\/[^/]+\/brain-upload\/[0-9a-f]{40}$/;

/** Every workspace, also a deleted one: its row stays, and an import can have ended after its delete. */
export async function allWorkspaceIds(): Promise<string[]> {
  return (await getDb().select({ id: madisonWorkspaces.id }).from(madisonWorkspaces)).map(({ id }) => id);
}

/**
 * Deletes the zips of brain imports that a stopped Worker left more than a day ago, and nothing else. An import removes its own zip, and
 * the old ones of its workspace: this is for a workspace that nobody opens. It never throws: the cron has other work.
 */
export async function removeOldUploads(
  {
    listIds,
    bucket,
    logger,
  }: { listIds(): Promise<string[]>; bucket: Pick<R2BucketLike, 'list' | 'delete'>; logger: Pick<RunLogger, 'info' | 'warn'> },
  now: Date,
  clock: () => number = Date.now,
): Promise<void> {
  const until = clock() + BUDGET_MS;
  let [removed, failed] = [0, 0];
  try {
    for (const workspaceId of shuffled(await listIds(), Math.floor(now.getTime() / DAY_MS))) {
      if (clock() >= until) break;
      const prefix = `ws/${workspaceId}/brain-upload/`;
      try {
        // One page of 1,000, which is also the most that R2 deletes in one call.
        const { objects } = await inTime(bucket.list({ prefix }));
        const old = objects
          .filter(({ key, uploaded }) => key.startsWith(prefix) && UPLOAD.test(key) && uploaded.getTime() < now.getTime() - DAY_MS)
          .map(({ key }) => key);
        if (old.length === 0) continue;
        await inTime(bucket.delete(old));
        removed += old.length;
      } catch {
        failed++;
      }
    }
  } catch {
    failed++;
  }
  if (removed > 0) logger.info('Old uploads of brain imports removed', { removed });
  if (failed > 0) logger.warn('Old uploads of brain imports were not removed; the next daily run tries again', { failed });
}
