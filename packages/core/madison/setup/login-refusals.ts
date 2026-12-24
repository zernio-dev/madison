import type { MadisonPlatform } from '../config';
import type { RefusalWords, ZernioPage } from './connect-contract';
import { NO_RIGHT, rightsPage } from './zernio-ask';

/** What is certain of a login that failed with a code that has no sentence here. The code is in the log. */
export const LOGIN_NOT_FINISHED: Record<MadisonPlatform, string> = {
  google: 'Google or Zernio did not finish the login. Try again.',
  meta: 'Meta or Zernio did not finish the login. Try again.',
};

/**
 * Why the login of an ad platform failed, in Madison's words: Zernio's code on the connection, and for some codes the reason of the way
 * back. Only a code that says one thing has a sentence. Null for each other one (`LOGIN_NOT_FINISHED`).
 */
export function loginRefusal(code: string | null | undefined, { loginReason }: RefusalWords): { text: string; page?: ZernioPage } | null {
  switch (code) {
    case 'missing_google_permissions':
      return { text: 'Google did not give access to your Google Ads. Try again, and tick the Google Ads box on Google’s page.' };
    case 'google_ads_no_ad_accounts':
      return loginReason === 'google_ads_account_not_enabled'
        ? { text: 'The Google Ads account of this login is not active. Look at it in Google Ads, or try again with another login.' }
        : { text: 'This Google login has no Google Ads account that Madison can use. Try again with another login.' };
    // Not a "no" of the person: they may not connect accounts in the profile at Zernio, or may only read there.
    case 'access_denied':
    case 'google_ads_access_denied':
      return { text: NO_RIGHT, page: rightsPage() };
    case 'google_ads_quota_exhausted':
      return { text: 'Google takes no more requests from Zernio for now. Try again later.' };
    case 'account_already_connected':
      return {
        text: 'Your Zernio has this Google Ads login already, in another profile. Look there before you connect it again.',
        page: 'profiles',
      };
    // One code for each thing that is missing in the login of Meta: the reason names it.
    case 'invalid_field_value':
      if (loginReason === 'ad_accounts_not_granted')
        return { text: 'Meta gave no access to an ad account. Try again, and choose your ad accounts on Meta’s page.' };
      if (loginReason === 'no_pages_granted')
        return {
          text: 'Meta needs a Facebook Page for this login: make one if you have none. Then try again, choose “Edit previous settings” and tick the Page.',
        };
  }
  return null;
}
