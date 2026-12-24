import { z } from 'zod';

const platform = z.enum(['google', 'meta']);
const zernioId = z.string().regex(/^[0-9a-f]{24}$/, { error: 'must be a Zernio id' });

export const chooseAdAccountSchema = z.strictObject({
  platform,
  connectionId: zernioId,
  customerId: z.string().min(1).max(40),
  /** The person asks for Madison's usual alerts on this login (`RulesStatus.asks`). */
  usual: z.literal(true).optional(),
});
export const platformSchema = platform;

/**
 * The page that the person comes back to: the set-up page, or Ad accounts. A fixed list, never an address from the page. `settings`
 * is what a page from before Ad accounts sends, where Settings had them.
 */
export const CONNECT_RETURN_PATHS = { setup: '/setup', accounts: '/ad-accounts', settings: '/ad-accounts' } as const;
export type ConnectReturn = keyof typeof CONNECT_RETURN_PATHS;
export const startConnectSchema = z.strictObject({ platform, from: z.enum(['setup', 'accounts', 'settings']).default('accounts') });
/** The way back carries only this value (`?connect=`): it names the request that the page started, and nothing that Zernio says. */
export const connectStateSchema = z.string().regex(/^[0-9a-f]{32}$/, { error: 'must be a connect state' });

/** The pages where a person does what a login of an ad platform needs first, most of them of Zernio. The answer of a refusal names one (`details.zernioPage`). */
export const ZERNIO_PAGES = {
  billing: { text: 'Open Zernio billing', href: 'https://zernio.com/dashboard/billing' },
  addCard: { text: 'Open Zernio billing', href: 'https://zernio.com/dashboard/billing?add_payment_method=1' },
  setUpBilling: { text: 'Open Zernio billing', href: 'https://zernio.com/dashboard/billing?set_up_billing=1' },
  cardCheck: { text: 'Open Zernio billing', href: 'https://zernio.com/dashboard/billing?verify_card=1' },
  contact: { text: 'Contact Zernio', href: 'https://zernio.com/enterprise' },
  profiles: { text: 'Open Zernio profiles', href: 'https://zernio.com/dashboard/console-profiles' },
  /** Madison's own places where the connection with Zernio is made again. During the set-up it is the set-up page (setup/zernio-way.ts). */
  connection: { text: 'Connect Zernio', href: '/settings#zernio-login' },
  settings: { text: 'Open Settings', href: '/settings' },
  /** The same after a refusal by rights: the connection works, so the set-up page has nothing to connect again. */
  rights: { text: 'Connect Zernio', href: '/settings#zernio-login' },
  settingsRights: { text: 'Open Settings', href: '/settings' },
} as const;
export type ZernioPage = keyof typeof ZERNIO_PAGES;
/** After a refusal by rights, beside the button to the place where the connection is made again. `press`: the button above it in the set-up. */
export const rightsAgain = (press?: string): string => `Or ${press ? `press “${press}” and ` : ''}connect Zernio again with all rights.`;
/** A page that an answer names, when it is one of these: a link never comes from an answer. */
export const zernioPageOf = (name: unknown): ZernioPage | undefined =>
  typeof name === 'string' && Object.hasOwn(ZERNIO_PAGES, name) ? (name as ZernioPage) : undefined;

/**
 * What Zernio's way back says of a login that failed. The person's address brings it, so it is only words of a fixed list, and each
 * counts only when Zernio itself says that the login failed with the code that the word belongs to (`readAdsLogin`).
 */
const refusalWordsSchema = z.object({
  reason: z
    .enum(['free_tier_exceeded', 'card_verification_required', 'workspace_billing_required', 'enterprise_required'])
    .optional()
    .catch(undefined),
  can_add_card: z.enum(['true', 'false']).optional().catch(undefined),
  error_reason: z.enum(['google_ads_account_not_enabled', 'ad_accounts_not_granted', 'no_pages_granted']).optional().catch(undefined),
});
export interface RefusalWords {
  reason?: z.infer<typeof refusalWordsSchema>['reason'];
  canAddCard?: boolean;
  /** Why the ad platform's part of the login failed. */
  loginReason?: z.infer<typeof refusalWordsSchema>['error_reason'];
}
export function refusalWordsOf(params: URLSearchParams): RefusalWords {
  const { reason, can_add_card: may, error_reason: loginReason } = refusalWordsSchema.parse(Object.fromEntries(params));
  return { ...(reason ? { reason } : {}), ...(may ? { canAddCard: may === 'true' } : {}), ...(loginReason ? { loginReason } : {}) };
}

/** How a login in Zernio ended: `pending` while the person has not finished it. */
export interface ConnectOutcome {
  status: 'connected' | 'failed' | 'pending';
  message: string | null;
  /** The person did not allow access on the platform's page: the page says it in its own words. */
  denied?: true;
  /** The person has something to do in Zernio first, on this page of it. */
  zernioPage?: ZernioPage;
  /** Of a login that worked: it is the one of the ad account that is chosen, or another one. Not set when Zernio does not say it. */
  ofChosen?: boolean;
}

/**
 * Why a list of ad accounts is not whole: Zernio did not give `some` of them, or only those behind a login that has `ended` are missing.
 * Null when it is whole.
 */
export type MissingAdAccounts = 'some' | 'ended' | null;

export interface AdAccountChoice {
  connectionId: string;
  customerId: string;
  name: string | null;
  businessName: string | null;
  currency: string | null;
  timeZone: string | null;
  /** Only a connection whose login has ended reaches it: Madison can read nothing of it until the person connects again. */
  loginEnded?: true;
  /** Madison works on this ad account through this connection now. */
  inUse?: true;
}

/** Madison reads days and money in the ad account's own time zone and currency, so it cannot work on one without them. */
export const isUsable = ({ currency, timeZone }: AdAccountChoice): boolean => Boolean(currency && timeZone);

/** One that a person can choose now, and that Madison then works on: they do not go on without an ad account. */
export const isReadyToChoose = (account: AdAccountChoice): boolean => isUsable(account) && !account.loginEnded;

/** `details.reason` of a refused end of the set-up: the person went on without an ad account, and has one to choose now. */
export const CHOOSE_AD_ACCOUNT = 'choose_ad_account';

/** `details.reason` of a refused end of the set-up: Zernio, or the ad account, does not work any more. The first step says what is wrong. */
export const NOT_CONNECTED = 'not_connected';

/** `details.reason` of an ad account that is not saved: it was chosen from the list of another Zernio login. */
export const ZERNIO_CHANGED = 'zernio_changed';

/** `details.reason` of a list that Madison did not read, as it reads others of the workspace: it says nothing about the ad accounts. */
export const LISTS_ARE_BUSY = 'lists_are_busy';
