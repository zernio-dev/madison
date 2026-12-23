/** All ads platform enum values in the accounts collection */
export const ADS_PLATFORM_VALUES = ['linkedinads', 'metaads', 'pinterestads', 'tiktokads', 'xads', 'googleads', 'openaiads', 'redditads', 'microsoftads', 'amazonads', 'tradedeskdsp', 'snapchatads', 'applovinads'];

export const AD_STATUS_VALUES = [
  'active',
  'pending_review',
  'paused',
  'rejected',
  'error',
  'completed',
  'cancelled',
] as const;

export type AdStatus = (typeof AD_STATUS_VALUES)[number];

export const LIVE_AD_STATUSES = ['active', 'pending_review'];
export const UNGROUPED_CAMPAIGN_ID = '__ungrouped__';

export const STOPPED_AD_STATUSES = ['paused', 'completed', 'cancelled'];

// Cancelled by us with nothing left to fetch: gone on the platform (the
// recovery lane re-checks those) or no longer reachable through the connection.
export const UNFOLLOWED_CANCELLED_PLATFORM_STATUSES = ['DELETED_ON_PLATFORM', 'ACCOUNT_DISCONNECTED', 'AD_ACCOUNT_UNREACHABLE'];

// Without cancelled: a long-cancelled ad keeps a null nextSyncDueAt, so
// counting it would mark its connection never-synced on every tick.
export const INITIAL_BACKFILL_STATUSES = [...LIVE_AD_STATUSES, 'paused', 'completed'];

export const SAME_TOKEN_ADS = ['linkedinads', 'metaads', 'pinterestads'];

export const STANDALONE_ADS = ['googleads', 'openaiads', 'redditads', 'microsoftads', 'amazonads', 'tradedeskdsp', 'snapchatads', 'applovinads'];

export const ADS_TO_PARENT_PLATFORM: Record<string, string | null> = {
  linkedinads: 'linkedin',
  metaads: 'facebook',
  pinterestads: 'pinterest',
  tiktokads: 'tiktok',
  xads: 'twitter',
  googleads: null,
  openaiads: null,
  redditads: null,
  microsoftads: null,
  amazonads: null,
  tradedeskdsp: null,
  snapchatads: null,
  applovinads: null,
};

export { POSTING_TO_ADS as POSTING_TO_ADS_PLATFORM };

export function isAdsPlatform(platform: string): boolean {
  return ADS_PLATFORM_VALUES.includes(platform);
}

export function getAdsChildPlatform(parentPlatform: string): string | null {
  return Object.entries(ADS_TO_PARENT_PLATFORM).find(([, parent]) => parent === parentPlatform)?.[0] ?? null;
}

export const POSTING_TO_ADS: Record<string, string> = {
  facebook: 'metaads',
  instagram: 'metaads',
  linkedin: 'linkedinads',
  pinterest: 'pinterestads',
  tiktok: 'tiktokads',
  twitter: 'xads',
};

export function toAdsConnectionPlatform(platform: string): string {
  return POSTING_TO_ADS[platform] ?? platform;
}

export const ADS_TO_POSTING: Record<string, string[]> = {
  metaads: ['facebook', 'instagram'],
  linkedinads: ['linkedin'],
  pinterestads: ['pinterest'],
  xads: ['twitter'],
  tiktokads: ['tiktok'],
};

export const AD_DOC_PLATFORM_TO_ADS: Record<string, string> = {
  facebook: 'metaads',
  instagram: 'metaads',
  google: 'googleads',
  tiktok: 'tiktokads',
  linkedin: 'linkedinads',
  pinterest: 'pinterestads',
  twitter: 'xads',
  openai: 'openaiads',
  reddit: 'redditads',
  microsoft: 'microsoftads',
  amazon: 'amazonads',
  tradedesk: 'tradedeskdsp',
  applovin: 'applovinads',
  snapchat: 'snapchatads',
};

/** The ad_account_links platform slugs an ad account's platform (facebook, instagram, google...) is linked under. */
export const linkPlatformsOfAdDoc = (adDocPlatform: string): string[] => (AD_DOC_PLATFORM_TO_ADS[adDocPlatform] ? [AD_DOC_PLATFORM_TO_ADS[adDocPlatform]] : []);

export function adDocPlatformsOf(connectionPlatform: string): string[] {
  return Object.entries(AD_DOC_PLATFORM_TO_ADS)
    .filter(([, owner]) => owner === connectionPlatform)
    .map(([adPlatform]) => adPlatform);
}

export const ADS_TO_AD_DOC_PLATFORM: Record<string, string> = {
  metaads: 'facebook',
  tiktokads: 'tiktok',
  linkedinads: 'linkedin',
  xads: 'twitter',
  pinterestads: 'pinterest',
  googleads: 'google',
  openaiads: 'openai',
  redditads: 'reddit',
  microsoftads: 'microsoft',
  amazonads: 'amazon',
  tradedeskdsp: 'tradedesk',
  applovinads: 'applovin',
  snapchatads: 'snapchat',
};

/** An ad platform as callers may name it, ads-connection slug included (googleads
 *  becomes google). metaads stays as sent: its ads are facebook OR instagram. */
export function isMetaAdDocPlatform(platform: string): boolean {
  return platform === 'facebook' || platform === 'instagram';
}

export function adDocPlatformForAccount(accountPlatform: string): string {
  const adsPlatform = toAdsConnectionPlatform(accountPlatform);
  return ADS_TO_AD_DOC_PLATFORM[adsPlatform] ?? adsPlatform;
}

export function toAdDocPlatform(platform: string): string {
  if (platform === 'metaads') return platform;
  return ADS_TO_AD_DOC_PLATFORM[platform] ?? platform;
}

export const SAME_TOKEN_POSTING_TO_ADS: Record<string, string> = {
  facebook: 'metaads',
  instagram: 'metaads',
  linkedin: 'linkedinads',
  pinterest: 'pinterestads',
};

export const SCOPE_TARGET_BY_CONNECT_PLATFORM: Record<string, string> = {
  facebook: 'metaads',
  instagram: 'metaads',
  linkedin: 'linkedinads',
  googleads: 'googleads',
  twitter: 'xads',
  redditads: 'redditads',
  microsoftads: 'microsoftads',
  tradedeskdsp: 'tradedeskdsp',
  snapchatads: 'snapchatads',
  tiktok: 'tiktokads',
};

const FORGETS_UNSELECTED_AD_ACCOUNTS = ['metaads', 'tiktokads'];

export function forgetsUnselectedAdAccounts(platform: string): boolean {
  return FORGETS_UNSELECTED_AD_ACCOUNTS.includes(platform);
}

export function parentEntityPlatforms(adPlatform: string): string[] {
  return ADS_TO_POSTING[AD_DOC_PLATFORM_TO_ADS[adPlatform]] ?? [adPlatform];
}
