import { adChangeLevelOf } from '@madison/core/ads/place-ad-changes';
import { type PlacedAdChange, zernioReads } from '@madison/core/ads/zernio-reads';
import { logger } from '@madison/core/logger';
import type { MadisonStagedAdChange } from '@madison/core/madison';

import { withUnseenShown } from '@/libs/unseen-signs';

/**
 * The parent of an ad group or an ad when it was not read. Named, so the tree says the parent is unknown instead of
 * showing an "Unnamed campaign"; every change without a read parent shares this one node.
 */
const UNREAD_CAMPAIGN = { id: null, name: 'Campaign not read yet', status: null };
const UNREAD_AD_GROUP = { id: null, name: 'Ad group not read yet', status: null };

/**
 * What a change says about its own place without a read of Zernio: its level, and the object it acts on by id and
 * name. The campaign and ad group above an ad group or an ad, their statuses and the account's name stay unknown.
 */
function placeWithoutReads<Change extends MadisonStagedAdChange>(change: Change): PlacedAdChange<Change> {
  const level = adChangeLevelOf(change.type, change.request);
  const own = { id: change.targetId, name: change.targetName, status: null };
  return {
    ...change,
    level,
    adAccountName: null,
    adAccountCurrency: null,
    targetBudgetType: null,
    campaign: level === 'campaign' ? own : level === 'other' ? null : UNREAD_CAMPAIGN,
    adGroup: level === 'ad_group' ? own : level === 'ad' ? UNREAD_AD_GROUP : null,
    ad: level === 'ad' ? own : null,
  };
}

/**
 * The most the placement may take. The route already waits up to 120 s for madison-agentd within its 150 s, and the
 * placement reads up to three Zernio lists per ad account one after the other: a slow Zernio must not make the request
 * run out of time, so past this the changes are shown by their own fields.
 */
const PLACE_TIMEOUT_MS = 20_000;

function withinTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Zernio did not place the changes within ${PLACE_TIMEOUT_MS / 1000} s`)), PLACE_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** The panel polls: while Zernio does not answer, one warning a minute is enough. */
const WARN_EVERY_MS = 60_000;
let warnedAt = -Infinity;

/**
 * Each staged change with its place in the account tree, read from Zernio's synced ad objects over its public API. When
 * that read fails or takes too long, the changes are shown by what they say themselves: staff can still read and decide them, without
 * the names of the parents.
 */
export async function placeStagedAdChanges<Change extends MadisonStagedAdChange>(changes: Change[]): Promise<PlacedAdChange<Change>[]> {
  return (await placed(changes)).map(withSignsShown);
}

/** The same value, with each sign in its texts that nobody sees written out. */
function withSignsShown<T>(value: T): T {
  if (typeof value === 'string') return withUnseenShown(value) as T;
  if (Array.isArray(value)) return value.map(withSignsShown) as T;
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [withUnseenShown(key), withSignsShown(inner)])) as T;
}

async function placed<Change extends MadisonStagedAdChange>(changes: Change[]): Promise<PlacedAdChange<Change>[]> {
  if (changes.length === 0) return [];
  try {
    return await withinTime(zernioReads().placeAdChanges(changes));
  } catch (error) {
    if (Date.now() - warnedAt >= WARN_EVERY_MS) {
      warnedAt = Date.now();
      logger.warn('[chat/ad-changes] staged changes not placed through Zernio, shown by their own fields', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return changes.map(placeWithoutReads);
  }
}
