import { logger } from '../logger';
import { listAdObjects, readAdAccountCurrency, type AdObject } from '../zernio-api/ad-objects';
import type { ZernioApi } from '../zernio-api/client';
import { placeAdChangesWith } from './place-ad-changes';
import type { ZernioReads } from './zernio-reads';

const namesOf = (objects: AdObject[]) => new Map(objects.flatMap((object) => (object.name ? [[object.id, object.name] as const] : [])));
const parentsOf = (pairs: Array<readonly [string, string | null]>) =>
  new Map(pairs.flatMap(([id, parent]) => (parent ? [[id, parent] as const] : [])));

/** An ad account's currency does not change: a found one is kept an hour, so the panel's poll reads it once, not every 30 s. */
const CURRENCY_TTL_MS = 60 * 60 * 1000;
/** An account with no currency on its campaigns yet may get one at the next sync: asked again after 10 minutes. */
const NO_CURRENCY_TTL_MS = 10 * 60 * 1000;

export type CurrencyCache = Map<string, { currency: string | null; at: number }>;

/** The currency from the cache while it is fresh, else the read. A failed read is not kept: it throws as before. */
export async function cachedCurrency({
  cache,
  adAccountId,
  read,
  now = Date.now(),
}: {
  cache: CurrencyCache;
  adAccountId: string;
  read: () => Promise<string | null>;
  now?: number;
}): Promise<string | null> {
  const kept = cache.get(adAccountId);
  if (kept && now - kept.at < (kept.currency ? CURRENCY_TTL_MS : NO_CURRENCY_TTL_MS)) return kept.currency;
  const currency = await read();
  cache.set(adAccountId, { currency, at: now });
  return currency;
}

/**
 * Zernio's data read over its public API with an API key, the only way Madison reads it. `zernioReads()` builds it
 * from `process.env` when no runtime registered reads; a runtime with no `process.env` registers
 * `setZernioReads(zernioApiReads(zernioApiFromEnv(env)))`.
 */
export function zernioApiReads(api: ZernioApi): ZernioReads {
  // Kept with this client: a process reuses one, so the cache outlives a request; another client never reads it.
  const currencies: CurrencyCache = new Map();
  return {
    // The feed and the Changes tab only label ad groups with these names: if Zernio does not answer, they show the ids.
    async listAdSetNames({ accountId, platformAdAccountId, platformAdSetIds }) {
      if (platformAdSetIds.length === 0) return new Map();
      try {
        return namesOf(await listAdObjects(api, { level: 'adSet', adAccountId: platformAdAccountId, accountId, ids: platformAdSetIds }));
      } catch (error) {
        logger.warn('[madison/zernio-api] ad set names not read, showing ids', {
          platformAdAccountId,
          ids: platformAdSetIds.length,
          error: error instanceof Error ? error.message : String(error),
        });
        return new Map();
      }
    },

    // The ads first, for the ad sets they sit in; then those ad sets with the asked ones, for their names and campaigns;
    // then the campaigns, for their names.
    async findMetaObjects({ customerId, adIds, adSetIds }) {
      const ads = adIds.length === 0 ? [] : await listAdObjects(api, { level: 'ad', adAccountId: customerId, ids: adIds });
      const adSetOfAd = parentsOf(ads.map((ad) => [ad.id, ad.adSetId] as const));
      const allAdSetIds = [...new Set([...adSetIds, ...adSetOfAd.values()])];
      const adSets =
        allAdSetIds.length === 0 ? [] : await listAdObjects(api, { level: 'adSet', adAccountId: customerId, ids: allAdSetIds });
      const campaignOfAdSet = parentsOf(adSets.map((adSet) => [adSet.id, adSet.campaignId] as const));
      const campaignIds = [...new Set(campaignOfAdSet.values())];
      const campaigns =
        campaignIds.length === 0 ? [] : await listAdObjects(api, { level: 'campaign', adAccountId: customerId, ids: campaignIds });
      return { adSetOfAd, campaignOfAdSet, adSetNames: namesOf(adSets), campaignNames: namesOf(campaigns) };
    },

    // The id lists the API adds to the three lists place each change.
    placeAdChanges: (changes) =>
      placeAdChangesWith({
        changes,
        reads: {
          readAds: (adAccountId, ids) => listAdObjects(api, { level: 'ad', adAccountId, ids }),
          readAdSets: (adAccountId, ids) => listAdObjects(api, { level: 'adSet', adAccountId, ids }),
          readCampaigns: (adAccountId, ids) => listAdObjects(api, { level: 'campaign', adAccountId, ids }),
          readCurrency: (adAccountId) =>
            cachedCurrency({ cache: currencies, adAccountId, read: () => readAdAccountCurrency(api, { adAccountId }) }),
        },
      }),
  };
}
