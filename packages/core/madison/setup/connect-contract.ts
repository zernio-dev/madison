import { z } from 'zod';

const platform = z.enum(['google', 'meta']);
const zernioId = z.string().regex(/^[0-9a-f]{24}$/, { error: 'must be a Zernio id' });

export const chooseAdAccountSchema = z.strictObject({ platform, connectionId: zernioId, customerId: z.string().min(1).max(40) });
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

/** How a login in Zernio ended: `pending` while the person has not finished it. */
export interface ConnectOutcome {
  status: 'connected' | 'failed' | 'pending';
  message: string | null;
  /** The person did not allow access on the platform's page: the page says it in its own words. */
  denied?: true;
}

export interface AdAccountChoice {
  connectionId: string;
  customerId: string;
  name: string | null;
  businessName: string | null;
  currency: string | null;
  timeZone: string | null;
  /** Only a connection whose login has ended reaches it: Madison can read nothing of it until the person connects again. */
  loginEnded?: true;
}

/** Madison reads days and money in the ad account's own time zone and currency, so it cannot work on one without them. */
export const isUsable = ({ currency, timeZone }: AdAccountChoice): boolean => Boolean(currency && timeZone);

/** One that a person can choose now, and that Madison then works on: they do not go on without an ad account. */
export const isReadyToChoose = (account: AdAccountChoice): boolean => isUsable(account) && !account.loginEnded;

/** `details.reason` of a refused end of the set-up: the person went on without an ad account, and has one to choose now. */
export const CHOOSE_AD_ACCOUNT = 'choose_ad_account';
