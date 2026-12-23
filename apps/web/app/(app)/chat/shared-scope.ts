import { copyPlatformOf } from '@/components/ads/copy/ad-copy';
import type { StagedAdChange } from './ad-change-tree';

// Networks where Zernio writes the budget of an ad or an ad group on the campaign.
const CAMPAIGN_BUDGET = /^(?:google|amazon|apple|applovin|microsoft|openai)/;
const PLACES_OR_LANGUAGES = /^targeting\.(?:locations|countries|regions|cities|zips|metros|languages)(?:\.|$)/;

const NAMES_ONLY = /^(?:name|description|strategyId|actionId|goalId|audienceId|connectionId|adAccountId|accountId)$/;
const EXTENSIONS = /^(?:sitelinks|callouts|structuredSnippets|callAssets)(?:\.|$)/;

const ASSETS = 'Changes these assets in every campaign and ad group that uses them.';
const NEGATIVE_LIST = 'Changes the blocked searches of every campaign that uses this list.';
const AUDIENCE = 'Changes who sees the ads of everything that uses this audience.';
const CONVERSIONS = 'Can change what every campaign that counts these conversions optimizes for.';
/** Writes staged as their request on an object that campaigns share, by the names madison-agentd gives them. */
const SHARED_OBJECT: Record<string, string> = {
  updateCampaignAssets: ASSETS,
  updateAdSetAssets: ASSETS,
  updateAdGroupAssets: ASSETS,
  updateAdAccountExtensionAssets: ASSETS,
  replaceAdNegativeKeywordListKeywords: NEGATIVE_LIST,
  editAdNegativeKeywordListKeywords: NEGATIVE_LIST,
  deleteAdAccountNegativeKeywordList: NEGATIVE_LIST,
  deleteAdNegativeKeywordList: NEGATIVE_LIST,
  replaceAudienceCompanies: AUDIENCE,
  deleteAudience: AUDIENCE,
  updateTrackingGoals: CONVERSIONS,
  deleteTrackingConversionAction: CONVERSIONS,
  deleteTrackingCustomGoal: CONVERSIONS,
};
/** The same, for writes that can also only rename the object: a new name reaches no campaign. */
const SHARED_OBJECT_UNLESS_RENAMED: Record<string, string> = {
  updateAdAccountBidStrategy: 'Changes the bids of every campaign that uses this portfolio strategy.',
  updateTrackingConversionAction: CONVERSIONS,
  updateTrackingCustomGoal: CONVERSIONS,
  updateAudience: AUDIENCE,
};

/** What Zernio deletes over an ad with it. */
function deleteWarning({ platform, network }: { platform: string; network: ReturnType<typeof copyPlatformOf> }): string | null {
  if (network === 'meta') return 'Also deletes its ad set and campaign, if Zernio made them and nothing else is left in them.';
  if (platform.startsWith('linkedin'))
    return 'Also deletes its campaign and campaign group, if Zernio made them and nothing else is left in them.';
  if (/^(?:x$|xads|twitter)/.test(platform))
    return 'Also deletes its ad group and campaign, if Zernio made them and nothing else is left in them.';
  if (platform.startsWith('openai')) return 'Also tries to archive its ad group and campaign.';
  if (platform.startsWith('microsoft')) return 'Deletes its whole campaign, with every other ad in it, if Zernio made this ad.';
  return null;
}

/**
 * What a change does past the object it names: the writes Zernio takes on an ad or an ad group and makes on the
 * campaign or ad group over it, so that every ad there changes too. The keywords of a Google ad edit have their own
 * warning, beside the list.
 */
export function sharedScopeWarnings(change: StagedAdChange): string[] {
  const network = copyPlatformOf(change.platform);
  const platform = change.platform.trim().toLowerCase();
  const sets = (test: RegExp) => change.diff.some(({ field }) => test.test(field));
  const budget = sets(/^budget(?:\.|$)/);
  const warnings: string[] = [];
  const add = ({ what, owner, named }: { what: string; owner: string; named: 'ad' | 'ad group' }) =>
    warnings.push(`Changes the ${what} of the whole ${owner}, not only of this ${named}.`);

  if (change.type === 'ad_update') {
    if (budget)
      add({
        what: 'budget',
        owner: CAMPAIGN_BUDGET.test(platform) ? 'campaign' : network === 'meta' ? 'ad set' : 'campaign or ad group',
        named: 'ad',
      });
    if (sets(network === 'google' ? /^targeting(?:\.(?!keywords$|negativeKeywords$)|$)/ : /^targeting(?:\.|$)/)) {
      add({
        what: 'targeting',
        owner: network === 'google' ? 'campaign' : network === 'meta' ? 'ad set' : 'campaign or ad group',
        named: 'ad',
      });
      if (network === 'google' && sets(PLACES_OR_LANGUAGES))
        warnings.push('In a Demand Gen campaign, locations and languages can be those of the ad group.');
    }
    const demandGen = [
      ...(sets(/^demandGen\.audience(?:Id)?(?:\.|$)/) ? ['audience'] : []),
      ...(sets(/^demandGen\.channels(?:\.|$)/) ? ['channels'] : []),
    ];
    if (demandGen.length > 0) add({ what: demandGen.join(' and '), owner: 'ad group', named: 'ad' });
  }
  if (change.type === 'ad_set_update' && budget && CAMPAIGN_BUDGET.test(platform))
    add({ what: 'budget', owner: 'campaign', named: 'ad group' });
  // X has no switch on the ad: Zernio switches its line item.
  if ((change.type === 'ad_status' || change.type === 'ad_update') && sets(/^status$/) && /^(?:x$|xads|twitter)/.test(platform))
    warnings.push('Pauses or resumes the whole ad group, not only this ad.');
  // A search ad has its extensions on the campaign, also when it joins one that exists.
  if (change.type === 'ad_create' && network === 'google' && sets(/^(?:existingCampaignId|adSetId)$/) && sets(EXTENSIONS))
    warnings.push('Adds its sitelinks and other assets to the whole campaign, not only to this ad.');

  const operation = change.request?.operation ?? '';
  const shared =
    SHARED_OBJECT[operation] ??
    (change.diff.some(({ field }) => !NAMES_ONLY.test(field)) ? SHARED_OBJECT_UNLESS_RENAMED[operation] : undefined);
  if (shared) warnings.push(shared);
  const deletes = operation === 'deleteAd' ? deleteWarning({ platform, network }) : null;
  if (deletes) warnings.push(deletes);
  // Meta keeps its URL tags on the creative of the ad.
  if (/^updateAd(?:UrlTags|TrackingTags)$/.test(operation) && (network === 'google' || platform.startsWith('linkedin')))
    add({ what: 'URL tracking', owner: 'campaign', named: 'ad' });
  if (change.diff.some(({ field, after }) => field === 'allowSharedBudgetUpdate' && after === true))
    warnings.push('Can change a shared budget, and so the spend of every campaign that uses it.');
  return warnings;
}
