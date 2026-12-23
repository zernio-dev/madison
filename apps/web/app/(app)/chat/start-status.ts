import type { ChangeField } from '@/components/ads/changes/change-fields';
import type { StagedAdChange } from './ad-change-tree';

/** The object's own status. A new ad set can also set the one of its campaign: that is not its own. */
export const OWN_STATUS = {
  campaign: ['status', 'campaignStatus'],
  ad_group: ['status', 'adSetStatus'],
  ad: ['status', 'adStatus'],
  other: ['status', 'adStatus', 'statusOption'],
};

/** The networks that switch a new ad on when its request names no status, by the start of their name. */
const ADS_START_ACTIVE =
  /^(?:meta|facebook|instagram|google|tiktok|linkedin|pinterest|x$|xads|twitter|openai|reddit|microsoft|snapchat|amazon|applovin)/;
/** Always made paused: every ad on The Trade Desk, and an ad of a Google Performance Max or Demand Gen campaign. */
const ALWAYS_PAUSED = /^(?:tradedesk|thetradedesk|ttd)/;
const PAUSED_CAMPAIGN_TYPE = /^(?:pmax|performance_max|demand_gen)$/i;
const PAUSED_CAMPAIGN_FIELD = /^(?:assetGroup|demandGen)(?:\.|$)/;

/** What each create does with no status in its request, as Zernio's API document says it. `ad`: by the network. */
const STARTS: Record<string, 'Paused' | 'ad'> = {
  campaign_create: 'Paused',
  ad_set_create: 'Paused',
  ad_create: 'ad',
  boostPost: 'ad',
  createAdAccountBoost: 'ad',
  createMessagingAd: 'ad',
  createCtwaAd: 'ad',
  createCallAd: 'ad',
  createGoogleAssetGroup: 'Paused',
  duplicateAd: 'Paused',
  duplicateAdSet: 'Paused',
  duplicateAdCampaign: 'Paused',
  createAdCopy: 'Paused',
  createAdSetCopy: 'Paused',
  createCampaignCopy: 'Paused',
};

function adStartOf({ platform, diff }: StagedAdChange): string {
  const network = platform.trim().toLowerCase();
  const pausedType = diff.some(
    ({ field, after }) =>
      PAUSED_CAMPAIGN_FIELD.test(field) || (field === 'campaignType' && typeof after === 'string' && PAUSED_CAMPAIGN_TYPE.test(after)),
  );
  if (ALWAYS_PAUSED.test(network) || (network.startsWith('google') && pausedType)) return 'Paused';
  return ADS_START_ACTIVE.test(network) ? 'Active' : 'Not set, it can go live';
}

/**
 * The status that a new object starts with when its change sets none of its own: a new ad, a boost and a message ad go live
 * with the confirm. Null for a change that names its status, or that makes nothing that can run.
 */
export function startStatusOf(change: StagedAdChange): ChangeField | null {
  const start = change.type === 'operation' ? STARTS[change.request?.operation ?? ''] : STARTS[change.type];
  if (!start || change.unread) return null;
  const own = OWN_STATUS[change.level ?? 'other'];
  if (change.diff.some(({ field }) => own.includes(field))) return null;
  const after = start === 'ad' ? adStartOf(change) : start;
  return { kind: 'value', key: 'status', label: 'Status', before: null, after, beforeUnknown: false };
}
