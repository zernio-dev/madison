import { z } from 'zod';
import { ZernioApiError, type ZernioApi, type ZernioApiQuery } from './client';

/**
 * Zernio's ad objects by platform id, names only: the one function that knows how `GET /api/v1/ads`, `/ads/ad-sets` and
 * `/ads/campaigns` are asked for them. It needs id lists (`platformAdId`, `adSetId`, `campaignId`, up to 100 each) and
 * `includeMetrics=false` on ads and campaigns (ZERNIO-2761). The lists hold removed objects too: no status filter is sent.
 */

export type AdObjectLevel = 'campaign' | 'adSet' | 'ad';

/** One object, with the platform ids of its parents where the level has them. A null name is one the sync holds without a name. */
export interface AdObject {
  id: string;
  name: string | null;
  /** Zernio's stored status (`active`, `paused`, `cancelled`, ...), as last synced. */
  status: string | null;
  adSetId: string | null;
  campaignId: string | null;
  /** On an ad: the names its ad set and campaign had when the ad last synced, for a parent the other lists do not hold. */
  adSetName?: string | null;
  campaignName?: string | null;
  /** On a campaign: its ad account's name as the sync stored it. */
  adAccountName?: string | null;
  /** On a campaign: its ad account's currency (ISO 4217, `EUR`), the one its budgets are in. */
  currency?: string | null;
  /** On a campaign or an ad set: the type of its own budget as synced; null without one of its own. */
  budgetType?: 'daily' | 'lifetime' | null;
}

/** A switch the platform reports for a campaign itself, in any network's words (as Zernio reads it). */
const OFF_SWITCHES = new Set(['PAUSED', 'DISABLE']);
/** Statuses an ad set or ad rolls up to while it delivers (Zernio's `LIVE_AD_STATUSES`). */
const LIVE_STATUSES = new Set(['active', 'pending_review']);

/**
 * The campaign's status as Zernio's ads tree shows it. `/ads/campaigns` rolls the status up from the campaign's ads, so a
 * campaign paused at its own switch while its ads stay on reads `active` there; the tree holds it at `paused`
 * (`holdByParentSwitch`), and so does this.
 */
function campaignStatusOf({
  status,
  platformCampaignStatus,
}: {
  status: string | null;
  platformCampaignStatus: string | null;
}): string | null {
  return status && LIVE_STATUSES.has(status) && OFF_SWITCHES.has(platformCampaignStatus?.toUpperCase() ?? '') ? 'paused' : status;
}

export interface AdObjectQuery {
  level: AdObjectLevel;
  /** The platform's ad account id: the Google customer id, Meta's `act_<n>`. */
  adAccountId: string;
  /** Zernio's ads connection; optional, the ad account alone already narrows the list. */
  accountId?: string;
  /** These platform ids only; absent reads every object of the ad account. */
  ids?: string[];
}

const pagination = z.object({ page: z.number(), pages: z.number() });
/** The stored budget, `{ amount, type }` as the platform keeps it; only its type is read. Anything else reads as none. */
const storedBudget = z
  .unknown()
  .optional()
  .transform((value): 'daily' | 'lifetime' | null => {
    const type = typeof value === 'object' && value !== null ? (value as { type?: unknown }).type : null;
    return type === 'daily' || type === 'lifetime' ? type : null;
  });
const nullableText = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

interface LevelSpec {
  path: string;
  /** The query parameter that takes a list of platform ids. */
  idParam: string;
  query: ZernioApiQuery;
  schema: z.ZodType<{ objects: AdObject[]; pagination: { page: number; pages: number } }>;
}

const LEVELS: Record<AdObjectLevel, LevelSpec> = {
  campaign: {
    path: '/api/v1/ads/campaigns',
    idParam: 'campaignId',
    // 100 is the most a page of campaigns holds; includeEmpty adds the campaigns with no ad yet.
    query: { includeMetrics: false, includeEmpty: true, limit: 100 },
    schema: z
      .object({
        campaigns: z.array(
          z.object({
            platformCampaignId: nullableText,
            campaignName: nullableText,
            status: nullableText,
            platformCampaignStatus: nullableText,
            platformAdAccountName: nullableText,
            currency: nullableText,
            budget: storedBudget,
          }),
        ),
        pagination,
      })
      .transform(({ campaigns, pagination }) => ({
        // A campaign Zernio created that never reached the platform has no platform id; nothing names it by one.
        objects: campaigns.flatMap((row) =>
          row.platformCampaignId
            ? [
                {
                  id: row.platformCampaignId,
                  name: row.campaignName,
                  status: campaignStatusOf(row),
                  adSetId: null,
                  campaignId: null,
                  adAccountName: row.platformAdAccountName,
                  currency: row.currency,
                  budgetType: row.budget,
                },
              ]
            : [],
        ),
        pagination,
      })),
  },
  adSet: {
    path: '/api/v1/ads/ad-sets',
    idParam: 'adSetId',
    // This list reads no metrics, so it takes no includeMetrics flag.
    query: { view: 'summary', limit: 500 },
    schema: z
      .object({
        adSets: z.array(
          z.object({
            platformAdSetId: nullableText,
            adSetName: nullableText,
            status: nullableText,
            platformCampaignId: nullableText,
            budget: storedBudget,
          }),
        ),
        pagination,
      })
      .transform(({ adSets, pagination }) => ({
        objects: adSets.flatMap((row) =>
          row.platformAdSetId
            ? [
                {
                  id: row.platformAdSetId,
                  name: row.adSetName,
                  status: row.status,
                  adSetId: null,
                  campaignId: row.platformCampaignId,
                  budgetType: row.budget,
                },
              ]
            : [],
        ),
        pagination,
      })),
  },
  ad: {
    path: '/api/v1/ads',
    idParam: 'platformAdId',
    query: { includeMetrics: false, view: 'summary', limit: 500 },
    schema: z
      .object({
        ads: z.array(
          z.object({
            platformAdId: nullableText,
            name: nullableText,
            status: nullableText,
            platformAdSetId: nullableText,
            platformCampaignId: nullableText,
            adSetName: nullableText,
            campaignName: nullableText,
          }),
        ),
        pagination,
      })
      .transform(({ ads, pagination }) => ({
        // An ad Zernio created that never reached the platform has no platform id; nothing names it by one.
        objects: ads.flatMap((row) =>
          row.platformAdId
            ? [
                {
                  id: row.platformAdId,
                  name: row.name,
                  status: row.status,
                  adSetId: row.platformAdSetId,
                  campaignId: row.platformCampaignId,
                  adSetName: row.adSetName,
                  campaignName: row.campaignName,
                },
              ]
            : [],
        ),
        pagination,
      })),
  },
};

/** The most ids one call takes. */
const MAX_IDS_PER_CALL = 100;
/** Stops a list that never ends: 50 pages of ad sets are 25 000 rows. */
const MAX_PAGES = 50;

/**
 * Every page, by page number. Rows come newest first, so a row the sync adds while this reads shifts the rest down one
 * place and is read twice; the duplicate is dropped. Rows are never deleted (removed objects stay), so none is skipped.
 */
async function readAllPages(api: ZernioApi, level: AdObjectLevel, query: ZernioApiQuery): Promise<AdObject[]> {
  const { path, query: fixed, schema } = LEVELS[level];
  const objects = new Map<string, AdObject>();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const answer = await api.get(path, { ...fixed, ...query, page }, schema);
    for (const object of answer.objects) if (!objects.has(object.id)) objects.set(object.id, object);
    if (answer.pagination.page >= answer.pagination.pages) return [...objects.values()];
  }
  throw new ZernioApiError(
    `GET ${path}: more than ${MAX_PAGES} pages of ${level} objects for ad account ${String(query.adAccountId)}${query[LEVELS[level].idParam] ? ', by id' : ''}`,
    'shape',
  );
}

export async function listAdObjects(api: ZernioApi, { level, adAccountId, accountId, ids }: AdObjectQuery): Promise<AdObject[]> {
  const query = { adAccountId, accountId };
  if (!ids) return readAllPages(api, level, query);
  const unique = [...new Set(ids)];
  const found: AdObject[] = [];
  // One chunk after the other, not all at once: a long list must not trip Zernio's rate limit.
  for (let start = 0; start < unique.length; start += MAX_IDS_PER_CALL) {
    const chunk = unique.slice(start, start + MAX_IDS_PER_CALL);
    const asked = new Set(chunk);
    // Only the asked ids: an answer that ignored the filter must not pass for one that kept it.
    const objects = await readAllPages(api, level, { ...query, [LEVELS[level].idParam]: chunk });
    found.push(...objects.filter((object) => asked.has(object.id)));
  }
  return found;
}

/** The rows the currency is looked for in: a campaign with no ad yet carries none, so one row may not be enough. */
const CURRENCY_ROWS = 5;

const currencyRows = z.object({ campaigns: z.array(z.object({ currency: nullableText })) });

/**
 * The ad account's currency (ISO 4217), as the sync stored it on its campaigns: one page of a few campaigns, read once
 * per ad account. Null when none of them carries it.
 */
export async function readAdAccountCurrency(api: ZernioApi, { adAccountId }: { adAccountId: string }): Promise<string | null> {
  const answer = await api.get(LEVELS.campaign.path, { adAccountId, includeMetrics: false, limit: CURRENCY_ROWS, page: 1 }, currencyRows);
  return answer.campaigns.find((row) => row.currency)?.currency ?? null;
}
