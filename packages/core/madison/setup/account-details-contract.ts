import type { MadisonPlatform } from '../config';

/**
 * What Madison itself knows of an ad account of its settings, for the Ad accounts page (`GET /api/ad-accounts`). The name and the
 * state of its connection come from Zernio, with the set-up (`AdsConnection` of contract.ts).
 */
export interface AccountDetails {
  platform: MadisonPlatform;
  customerId: string;
  /** Off only where the settings turn the account off (`enabled: false`). */
  monitored: boolean;
  currency: string;
  timeZone: string;
  /** ISO time of the last check of any kind that ended well; null before the first one. */
  lastCheckAt: string | null;
  /** The spend of the last seven full days that a daily check read, with the days that it counts; null before the first one. */
  spend: { amount: number; from: string; to: string } | null;
}
