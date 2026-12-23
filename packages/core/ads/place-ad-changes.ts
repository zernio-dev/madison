import type { AdObject } from '../zernio-api/ad-objects';
import type { AdChangeLevel, AdChangeParent, PlaceableAdChange, PlacedAdChange } from './zernio-reads';

/** The level of the ad account each staged change type acts on (as in Zernio). */
const LEVEL_OF_TYPE: Record<string, AdChangeLevel> = {
  campaign_status: 'campaign',
  campaign_update: 'campaign',
  campaign_targeting: 'campaign',
  campaign_create: 'campaign',
  ad_set_status: 'ad_group',
  ad_set_update: 'ad_group',
  ad_set_create: 'ad_group',
  ad_status: 'ad',
  ad_update: 'ad',
  ad_create: 'ad',
};

/**
 * The writes staged as their request (type `operation`) that act on one object of a level. Zernio stores the object's
 * id from the request path as the change's `targetId` (`DELETE /v1/ads/campaigns/{campaignId}`).
 */
const LEVEL_OF_OPERATION: Record<string, AdChangeLevel> = { deleteAdCampaign: 'campaign', deleteAdSet: 'ad_group', deleteAd: 'ad' };

/** `other` is a staged write of a request no level names. */
export const adChangeLevelOf = (type: string, request?: { operation: string } | null): AdChangeLevel =>
  LEVEL_OF_TYPE[type] ?? (type === 'operation' && request ? LEVEL_OF_OPERATION[request.operation] : undefined) ?? 'other';

/** Zernio's synced ad objects of one ad account by platform id, removed ones included. */
export interface PlacedObjectReads {
  readAds(adAccountId: string, ids: string[]): Promise<AdObject[]>;
  readAdSets(adAccountId: string, ids: string[]): Promise<AdObject[]>;
  readCampaigns(adAccountId: string, ids: string[]): Promise<AdObject[]>;
  /** The ad account's currency from the first of its campaigns, when the campaign reads gave none; null when unknown. */
  readCurrency?(adAccountId: string): Promise<string | null>;
}

/** A change that sets an amount of money: a budget (an update writes `budget.amount`, a create `budgetAmount`), a bid or a cap. */
const writesMoney = (change: PlaceableAdChange) =>
  (change.diff ?? []).some(({ field }) =>
    /(?:^|\.)(?:amount|budgetAmount|budgetValue|lifetimeBudgetCap|bidAmount|cpcBid|maxCpc|targetCpa|spendCap|(?:daily|lifetime)MinSpendTarget)$/.test(
      field,
    ),
  );

/**
 * The ad account's currency: from a campaign row already read, else, only when a change sets an amount of money, from one more
 * read for the whole ad account. That read failing leaves the currency unknown; it never fails the placement.
 */
async function currencyOf({
  adAccountId,
  campaigns,
  changes,
  reads,
}: {
  adAccountId: string;
  campaigns: AdObject[];
  changes: PlaceableAdChange[];
  reads: PlacedObjectReads;
}): Promise<string | null> {
  const read = campaigns.find((campaign) => campaign.currency)?.currency ?? null;
  // With no ad account id the read would answer for any ad account.
  if (read || !adAccountId || !reads.readCurrency || !changes.some(writesMoney)) return read;
  return reads.readCurrency(adAccountId).catch(() => null);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** The one value that these fields give. Two that differ name no single object: none of them then says where a change goes. */
function onlyOne(...values: unknown[]): string | null {
  const said = new Set(values.map(text).filter((value) => value !== null));
  return said.size === 1 ? [...said][0]! : null;
}

/** Where a create names its campaign: a new ad that makes its own ad set names that ad set's campaign as `existingCampaignId`. */
const CAMPAIGN_IDS = ['campaignId', 'platformCampaignId', 'existingCampaignId'];
const AD_GROUP_IDS = ['adSetId', 'adGroupId', 'platformAdSetId'];

const unique = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((id): id is string => typeof id === 'string'))];

const byId = (objects: AdObject[]) => new Map(objects.map((object) => [object.id, object]));

/** Reads only when there is something to read: most panels hold changes of one level. */
const readIds = (read: (adAccountId: string, ids: string[]) => Promise<AdObject[]>, adAccountId: string, ids: string[]) =>
  // A keyword write on Zernio's API v1 names no ad account: its objects keep their ids alone.
  ids.length === 0 || !adAccountId ? Promise.resolve([]) : read(adAccountId, ids);

const valuesOf = (change: PlaceableAdChange) => new Map((change.diff ?? []).map((entry) => [entry.field, entry.after]));

/**
 * The parents and the name a create gives in its own request, under the names the create endpoints take. Zernio reads
 * them from the stored request; the change's diff holds the same top-level values (only the control flags are left out).
 */
function parentsOfCreate(change: PlaceableAdChange): { campaignId: string | null; adGroupId: string | null; name: string | null } {
  const after = change.creates ? valuesOf(change) : new Map<string, unknown>();
  return {
    campaignId: onlyOne(...CAMPAIGN_IDS.map((id) => after.get(id))),
    adGroupId: onlyOne(...AD_GROUP_IDS.map((id) => after.get(id))),
    name: text(after.get('name')),
  };
}

/** A copy names what it copies and where the copy goes, which can be in another campaign: its ids are no single place. */
const isCopy = (change: PlaceableAdChange) => /Copy$|^duplicate/.test(change.request?.operation ?? '');

/**
 * The campaign, ad group or ad a write at no level acts inside, by the ids its request names (keywords, negatives,
 * assets, a schedule). The change stays at no level: this only says where the tree shows it. A copy has no such place.
 */
function parentsOfOther(change: PlaceableAdChange): { campaignId: string | null; adGroupId: string | null; adId: string | null } {
  const after = isCopy(change) ? new Map<string, unknown>() : valuesOf(change);
  return { campaignId: text(after.get('campaignId')), adGroupId: text(after.get('adSetId')), adId: text(after.get('adId')) };
}

/**
 * The campaign and ad group a new ad makes for itself, by the names its request gives them (Zernio's `/v1/ads/create`).
 * An ad that names an existing parent by id makes none at that level, and Zernio ignores the name then.
 */
function madeWithAd(change: PlaceableAdChange): { campaign: AdChangeParent | null; adGroup: AdChangeParent | null } {
  const after = change.creates && change.type === 'ad_create' ? valuesOf(change) : new Map<string, unknown>();
  const made = (name: string | null, ids: string[]): AdChangeParent | null =>
    name && !ids.some((id) => text(after.get(id))) ? { id: null, name, status: 'new' } : null;
  return {
    // An ad group is in a campaign already.
    campaign: made(text(after.get('campaignName')), [...CAMPAIGN_IDS, ...AD_GROUP_IDS]),
    adGroup: made(
      text(after.get('adSetName')) ?? text(after.get('demandGen.adGroupName')) ?? text(after.get('assetGroup.name')),
      AD_GROUP_IDS,
    ),
  };
}

/** A synced object, or the one the change names when the sync has not seen it. */
function parentOf({
  id,
  object,
  fallbackName,
}: {
  id: string | null;
  object: AdObject | undefined;
  fallbackName?: string | null;
}): AdChangeParent {
  return { id, name: object?.name ?? fallbackName ?? null, status: object?.status ?? null };
}

/** One ad account's changes: its ads first, for the ad sets they sit in; then those ad sets, for their campaigns; then the campaigns. */
async function placeInAccount<Change extends PlaceableAdChange>(
  adAccountId: string,
  changes: Change[],
  reads: PlacedObjectReads,
): Promise<PlacedAdChange<Change>[]> {
  const seeds = changes.map((change) => {
    const level = adChangeLevelOf(change.type, change.request);
    const inside = level === 'other' ? parentsOfOther(change) : null;
    // A copy is a create too, and the campaign it names is where the copy goes.
    const create = isCopy(change) ? { campaignId: null, adGroupId: null, name: null } : parentsOfCreate(change);
    return { change, level, create, inside, adId: level === 'ad' ? change.targetId : (inside?.adId ?? null) };
  });
  const ads = byId(await readIds(reads.readAds, adAccountId, unique(seeds.map(({ adId }) => adId))));
  const withAd = seeds.map((seed) => {
    const ad = seed.adId ? ads.get(seed.adId) : undefined;
    const adGroupId =
      seed.level === 'ad_group'
        ? seed.change.targetId
        : seed.level === 'ad'
          ? (ad?.adSetId ?? seed.create.adGroupId)
          : (ad?.adSetId ?? seed.inside?.adGroupId ?? null);
    return { ...seed, ad, adGroupId };
  });
  const adSets = byId(await readIds(reads.readAdSets, adAccountId, unique(withAd.map(({ adGroupId }) => adGroupId))));
  const placed = withAd.map((seed) => {
    const fromAdGroup = seed.adGroupId ? adSets.get(seed.adGroupId)?.campaignId : undefined;
    const campaignId =
      seed.level === 'campaign'
        ? seed.change.targetId
        : // The parent that Zernio gives comes before the one that the request names.
          (seed.ad?.campaignId ?? fromAdGroup ?? seed.inside?.campaignId ?? seed.create.campaignId);
    return { ...seed, campaignId };
  });
  const campaigns = byId(await readIds(reads.readCampaigns, adAccountId, unique(placed.map(({ campaignId }) => campaignId))));
  // Each campaign row names its ad account; with no campaign read, the tree shows the ad account id.
  const adAccountName = [...campaigns.values()].find((campaign) => campaign.adAccountName)?.adAccountName ?? null;
  // And its currency, which every budget of the ad account is in.
  const adAccountCurrency = await currencyOf({ adAccountId, campaigns: [...campaigns.values()], changes, reads });

  return placed.map(({ change, level, ad, adId, adGroupId, campaignId, create }) => {
    const ownName = change.targetName ?? (change.creates ? create.name : null);
    const own = (object: AdObject | undefined) => parentOf({ id: change.targetId, object, fallbackName: ownName });
    const campaign = campaignId ? campaigns.get(campaignId) : undefined;
    const adGroup = adGroupId ? adSets.get(adGroupId) : undefined;
    const made = madeWithAd(change);
    return {
      ...change,
      targetName: ownName,
      level,
      adAccountName,
      adAccountCurrency,
      targetBudgetType: (level === 'campaign' ? campaign?.budgetType : level === 'ad_group' ? adGroup?.budgetType : null) ?? null,
      campaign:
        level === 'campaign'
          ? own(campaign)
          : campaignId
            ? parentOf({ id: campaignId, object: campaign, fallbackName: ad?.campaignName })
            : adGroupId
              ? null
              : made.campaign,
      adGroup:
        level === 'ad_group'
          ? own(adGroup)
          : adGroupId
            ? parentOf({ id: adGroupId, object: adGroup, fallbackName: ad?.adSetName })
            : made.adGroup,
      ad: level === 'ad' ? own(ad) : adId ? parentOf({ id: adId, object: ad }) : null,
    };
  });
}

/**
 * Each staged change with its level and the campaign, ad group and ad it acts on or sits under, each with its synced
 * status, so staff read the changes as a tree, as in Zernio's app. Parents come from Zernio's synced objects, read by
 * id over its public API; a create names its parents itself; an object the sync has not seen keeps its id alone. The
 * order of `changes` is kept. A failed read throws: the caller then shows the changes by their own fields.
 */
export async function placeAdChangesWith<Change extends PlaceableAdChange>({
  changes,
  reads,
}: {
  changes: Change[];
  reads: PlacedObjectReads;
}): Promise<PlacedAdChange<Change>[]> {
  const accounts = new Map<string, Change[]>();
  for (const change of changes) accounts.set(change.adAccountId, [...(accounts.get(change.adAccountId) ?? []), change]);
  const placed = new Map<Change, PlacedAdChange<Change>>();
  // One ad account after the other, so the reads stay under Zernio's rate limit.
  for (const [adAccountId, accountChanges] of accounts) {
    const placedInAccount = await placeInAccount(adAccountId, accountChanges, reads);
    accountChanges.forEach((change, index) => placed.set(change, placedInAccount[index]));
  }
  return changes.map((change) => placed.get(change) as PlacedAdChange<Change>);
}
