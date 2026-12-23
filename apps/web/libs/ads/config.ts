// Product vocabulary for ads: goals, CTAs and per-platform availability.
// Client-safe zero-import leaf; components deep-import it. The goal ->
// platform-objective maps live with each platform module (next to their
// reverse maps), NOT here.

export const AD_GOALS = {
  engagement:      { label: 'Engagement',      icon: '💬' },
  traffic:         { label: 'Traffic',          icon: '🔗' },
  awareness:       { label: 'Awareness',        icon: '👁' },
  video_views:     { label: 'Video Views',      icon: '▶️' },
  lead_generation: { label: 'Lead Generation',  icon: '📋' },
  lead_conversion: { label: 'Lead Conversion',  icon: '🧲' },
  job_applicants:  { label: 'Job Applicants',   icon: '💼' },
  conversions:     { label: 'Conversions',      icon: '🎯' },
  app_promotion:   { label: 'App Promotion',    icon: '📱' },
  catalog_sales:   { label: 'Catalog Sales',    icon: '🗂️' },
  page_likes:      { label: 'Page Likes',       icon: '👍' },
  page_visits:     { label: 'Page Visits & Followers', icon: '🏠' },
} as const;

export type AdGoal = keyof typeof AD_GOALS;

const AD_CTAS = {
  LEARN_MORE:  'Learn More',
  SHOP_NOW:    'Shop Now',
  SIGN_UP:     'Sign Up',
  BOOK_TRAVEL: 'Book Travel',
  CONTACT_US:  'Contact Us',
  DOWNLOAD:    'Download',
  GET_OFFER:   'Get Offer',
  GET_QUOTE:   'Get Quote',
  SUBSCRIBE:   'Subscribe',
  WATCH_MORE:  'Watch More',
  ADD_TO_CART: 'Add to Cart',
  APPLY_NOW:   'Apply Now',
  BOOK_NOW:    'Book Now',
  BUY_NOW:     'Buy Now',
  BUY_TICKETS: 'Buy Tickets',
  DONATE:      'Donate',
  DONATE_NOW:  'Donate Now',
  GET_DIRECTIONS: 'Get Directions',
  GET_SHOWTIMES:  'Get Showtimes',
  LISTEN_NOW:  'Listen Now',
  ORDER_NOW:   'Order Now',
  PLAY_GAME:   'Play Game',
  REQUEST_TIME: 'Request Time',
  SEE_MENU:    'See Menu',
  START_ORDER: 'Start Order',
  INSTALL_MOBILE_APP: 'Install App',
  USE_APP:     'Use App',
} as const;

export type AdCta = keyof typeof AD_CTAS;

export interface AdsPlatformConfig {
  /** Goals available for ad creation on this platform */
  goals: AdGoal[];
  /** CTAs available on this platform (empty = no CTA support) */
  ctas: AdCta[];
}

/** Meta (Facebook/Instagram) link_data CTA whitelist — both platforms use the
 *  same Meta Ads API. Exported: the platform adapter validates against this
 *  same list (single source of truth). CALL_NOW / WHATSAPP_MESSAGE /
 *  MESSAGE_PAGE / INSTAGRAM_MESSAGE are NOT here: those belong to the
 *  click-to-destination routes (/v1/ads/call, /v1/ads/messaging). */
export const META_CTAS: AdCta[] = [
  'LEARN_MORE', 'SHOP_NOW', 'SIGN_UP', 'BOOK_TRAVEL', 'CONTACT_US',
  'DOWNLOAD', 'GET_OFFER', 'GET_QUOTE', 'SUBSCRIBE', 'WATCH_MORE',
  'ADD_TO_CART', 'APPLY_NOW', 'BOOK_NOW', 'BUY_NOW', 'BUY_TICKETS',
  'DONATE', 'DONATE_NOW', 'GET_DIRECTIONS', 'GET_SHOWTIMES', 'LISTEN_NOW',
  'ORDER_NOW', 'PLAY_GAME', 'REQUEST_TIME', 'SEE_MENU', 'START_ORDER',
  'INSTALL_MOBILE_APP', 'USE_APP',
];

export const META_CALL_TO_ACTION_TYPES: readonly string[] = [
  'BOOK_TRAVEL', 'CONTACT_US', 'DONATE', 'DONATE_NOW', 'DOWNLOAD', 'GET_DIRECTIONS', 'GO_LIVE', 'INTERESTED',
  'LEARN_MORE', 'SEE_DETAILS', 'LIKE_PAGE', 'MESSAGE_PAGE', 'RAISE_MONEY', 'SAVE', 'SEND_TIP', 'SHOP_NOW',
  'SIGN_UP', 'VIEW_INSTAGRAM_PROFILE', 'INSTAGRAM_MESSAGE', 'LOYALTY_LEARN_MORE', 'PURCHASE_GIFT_CARDS',
  'PAY_TO_ACCESS', 'SEE_MORE', 'TRY_IN_CAMERA', 'WHATSAPP_LINK', 'GET_IN_TOUCH', 'TRY_NOW', 'ASK_A_QUESTION',
  'START_A_CHAT', 'CHAT_NOW', 'ASK_US', 'CHAT_WITH_US', 'SHOP_ON_RETAILER', 'BOOK_NOW', 'CHECK_AVAILABILITY',
  'ORDER_NOW', 'WHATSAPP_MESSAGE', 'GET_MOBILE_APP', 'INSTALL_MOBILE_APP', 'USE_MOBILE_APP', 'INSTALL_APP',
  'USE_APP', 'PLAY_GAME', 'TRY_DEMO', 'WATCH_VIDEO', 'WATCH_MORE', 'OPEN_LINK', 'NO_BUTTON', 'LISTEN_MUSIC',
  'MOBILE_DOWNLOAD', 'GET_OFFER', 'GET_OFFER_VIEW', 'BUY_NOW', 'BUY_TICKETS', 'UPDATE_APP', 'BET_NOW',
  'ADD_TO_CART', 'SELL_NOW', 'GET_SHOWTIMES', 'LISTEN_NOW', 'GET_EVENT_TICKETS', 'REMIND_ME', 'SEARCH_MORE',
  'PRE_REGISTER', 'SWIPE_UP_PRODUCT', 'SWIPE_UP_SHOP', 'PLAY_GAME_ON_FACEBOOK', 'VISIT_WORLD',
  'OPEN_INSTANT_APP', 'JOIN_GROUP', 'GET_PROMOTIONS', 'SEND_UPDATES', 'INQUIRE_NOW', 'VISIT_PROFILE',
  'CHAT_ON_WHATSAPP', 'EXPLORE_MORE', 'CONFIRM', 'JOIN_CHANNEL', 'MAKE_AN_APPOINTMENT', 'ASK_ABOUT_SERVICES',
  'BOOK_A_CONSULTATION', 'GET_A_QUOTE', 'BUY_VIA_MESSAGE', 'ASK_FOR_MORE_INFO', 'VIEW_PRODUCT', 'VIEW_CHANNEL',
  'WATCH_LIVE_VIDEO', 'JOIN_LIVE_VIDEO', 'IMAGINE', 'WATCH_NOW', 'STREAM_NOW', 'BUY_ACTIVITY_TICKETS', 'CALL',
  'MISSED_CALL', 'CALL_NOW', 'CALL_ME', 'APPLY_NOW', 'BUY', 'GET_QUOTE', 'SUBSCRIBE', 'RECORD_NOW', 'VOTE_NOW',
  'GIVE_FREE_RIDES', 'REGISTER_NOW', 'OPEN_MESSENGER_EXT', 'EVENT_RSVP', 'CIVIC_ACTION', 'SEND_INVITES',
  'REFER_FRIENDS', 'REQUEST_TIME', 'SEE_MENU', 'SEARCH', 'TRY_IT', 'TRY_ON', 'LINK_CARD', 'DIAL_CODE',
  'FIND_YOUR_GROUPS', 'START_ORDER',
];

const META_GOALS: AdGoal[] = [
  'engagement', 'traffic', 'awareness', 'video_views',
  'lead_generation', 'lead_conversion', 'conversions', 'app_promotion',
  'catalog_sales', 'page_likes', 'page_visits',
];

/**
 * Per-platform ads configuration.
 *
 * Platform keys match the `platform` field on SocialAccount documents
 * (e.g. 'facebook', 'instagram', 'tiktok', 'linkedin', 'pinterest', 'google', 'twitter').
 * Note: Google Ads uses 'google' here (matching the SocialAccount platform),
 * not 'googleads' (which is the connection platform ID in ConnectionsTab).
 */
export const ADS_PLATFORM_CONFIG: Record<string, AdsPlatformConfig> = {
  facebook: {
    goals: META_GOALS,
    ctas: META_CTAS,
  },
  instagram: {
    goals: META_GOALS,
    ctas: META_CTAS,
  },
  tiktok: {
    goals: ['engagement', 'traffic', 'awareness', 'video_views', 'lead_generation', 'conversions', 'app_promotion'],
    ctas: [],
  },
  linkedin: {
    goals: ['engagement', 'traffic', 'awareness', 'video_views', 'lead_generation', 'conversions', 'job_applicants'],
    ctas: [],
  },
  pinterest: {
    goals: ['engagement', 'traffic', 'awareness', 'video_views'],
    ctas: [],
  },
  google: {
    goals: ['engagement', 'traffic', 'awareness', 'video_views'],
    ctas: [],
  },
  twitter: {
    goals: ['engagement', 'traffic', 'awareness', 'video_views', 'app_promotion'],
    ctas: [],
  },
  openaiads: {
    goals: ['traffic', 'awareness', 'conversions'],
    // OpenAI Ads has no CTA concept: the chat_card creative has no button field.
    ctas: [],
  },
  microsoft: {
    goals: ['traffic'],
    ctas: [],
  },
  // Every goal some Amazon ad product takes; each product narrows it.
  amazon: {
    goals: ['conversions', 'traffic', 'awareness', 'video_views'],
    ctas: [],
  },
  // AppLovin creative sets carry no call-to-action field (a WEB brand button label is free text).
  applovin: {
    goals: ['app_promotion', 'conversions', 'lead_generation'],
    ctas: [],
  },
  reddit: {
    goals: ['traffic', 'awareness', 'conversions', 'video_views', 'lead_generation'],
    ctas: [
      'LEARN_MORE', 'SHOP_NOW', 'SIGN_UP', 'CONTACT_US', 'DOWNLOAD', 'GET_QUOTE',
      'SUBSCRIBE', 'APPLY_NOW', 'BOOK_NOW', 'BUY_TICKETS', 'DONATE_NOW', 'GET_DIRECTIONS',
      'GET_SHOWTIMES', 'LISTEN_NOW', 'ORDER_NOW', 'SEE_MENU', 'INSTALL_MOBILE_APP',
    ],
  },
  snapchat: {
    goals: ['awareness', 'engagement', 'traffic', 'video_views', 'conversions'],
    ctas: [
      'LEARN_MORE', 'SHOP_NOW', 'SIGN_UP', 'APPLY_NOW', 'BOOK_NOW', 'BUY_TICKETS', 'DONATE', 'DONATE_NOW',
      'DOWNLOAD', 'GET_OFFER', 'GET_QUOTE', 'GET_SHOWTIMES', 'LISTEN_NOW', 'ORDER_NOW', 'PLAY_GAME', 'SEE_MENU', 'WATCH_MORE',
    ],
  },
};

// SocialAccount documents store Google Ads platform as 'googleads', but the Ad model
// remaps it to 'google'. Add an alias so UI lookups (which use SocialAccount.platform)
// resolve correctly.
ADS_PLATFORM_CONFIG.googleads = ADS_PLATFORM_CONFIG.google;

// Same pattern for TikTok Ads. Ads-only TikTok connections live as 'tiktokads'
// SocialAccount docs (no posting sibling), so the UI's getPlatformGoals/CTA
// lookups need an alias to find the same options as the linked 'tiktok' case.
ADS_PLATFORM_CONFIG.tiktokads = ADS_PLATFORM_CONFIG.tiktok;

ADS_PLATFORM_CONFIG.redditads = ADS_PLATFORM_CONFIG.reddit;

ADS_PLATFORM_CONFIG.microsoftads = ADS_PLATFORM_CONFIG.microsoft;

ADS_PLATFORM_CONFIG.amazonads = ADS_PLATFORM_CONFIG.amazon;
ADS_PLATFORM_CONFIG.snapchatads = ADS_PLATFORM_CONFIG.snapchat;

ADS_PLATFORM_CONFIG.applovinads = ADS_PLATFORM_CONFIG.applovin;

/** Base 4 goals (fallback when platform is unknown or not yet selected) */
const DEFAULT_GOALS: AdGoal[] = ['engagement', 'traffic', 'awareness', 'video_views'];

export function getPlatformGoals(platform: string | undefined): { value: AdGoal; label: string; icon: string }[] {
  const goals = (platform && ADS_PLATFORM_CONFIG[platform]?.goals) || DEFAULT_GOALS;
  return goals.map(g => ({ value: g, label: AD_GOALS[g].label, icon: AD_GOALS[g].icon }));
}

export function getPlatformCtas(platform: string | undefined): { value: AdCta; label: string }[] {
  const ctas = (platform && ADS_PLATFORM_CONFIG[platform]?.ctas) || [];
  return ctas.map(c => ({ value: c, label: AD_CTAS[c] }));
}

const PLATFORM_HIERARCHY_LABELS: Record<string, { level1: string; level2: string; level3: string }> = {
  facebook:  { level1: 'Campaign', level2: 'Ad Set',    level3: 'Ad' },
  instagram: { level1: 'Campaign', level2: 'Ad Set',    level3: 'Ad' },
  google:    { level1: 'Campaign', level2: 'Ad Group',  level3: 'Ad' },
  googleads: { level1: 'Campaign', level2: 'Ad Group',  level3: 'Ad' },
  tiktok:    { level1: 'Campaign', level2: 'Ad Group',  level3: 'Ad' },
  linkedin:  { level1: 'Campaign Group', level2: 'Campaign', level3: 'Creative' },
  pinterest: { level1: 'Campaign', level2: 'Ad Group',  level3: 'Ad' },
  twitter:   { level1: 'Campaign', level2: 'Line Item', level3: 'Promoted Tweet' },
  amazon:    { level1: 'Campaign', level2: 'Ad Group',  level3: 'Ad' },
  applovin:  { level1: 'Campaign', level2: 'Campaign',  level3: 'Creative Set' },
  snapchat:  { level1: 'Campaign', level2: 'Ad Squad',  level3: 'Ad' },
};

/** Generic labels used when viewing mixed platforms (no platform filter) */
const DEFAULT_HIERARCHY_LABELS = { level1: 'Campaign', level2: 'Ad Set', level3: 'Ad' };

export function getHierarchyLabel(platform: string | undefined, level: 1 | 2 | 3): string {
  const labels = (platform && PLATFORM_HIERARCHY_LABELS[platform]) || DEFAULT_HIERARCHY_LABELS;
  return level === 1 ? labels.level1 : level === 2 ? labels.level2 : labels.level3;
}
