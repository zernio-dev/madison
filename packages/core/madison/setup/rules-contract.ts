import type { MadisonPlatform } from '../config';

/**
 * Madison's own rules on a chosen ad account, as the set-up page shows them (`GET /api/setup/rules`). The server makes them when a
 * person chooses the ad account, and the scheduler tries again after a failure. `making`: a run makes them now. `ready`: they are
 * there. `failed`: the last try failed, and the scheduler tries again at `nextTryAt`, if there is one. An ad account that was chosen before this record
 * existed has no entry until the scheduler looks at it.
 */
export interface RulesStatus {
  platform: MadisonPlatform;
  customerId: string;
  state: 'making' | 'ready' | 'failed';
  /** ISO time of the next try; null unless `failed`, and null when the scheduler does not try again (some rules are made: `sync-rules` does the rest). */
  nextTryAt: string | null;
  /** Why the last try failed, for a person; null unless `failed`. */
  problem: string | null;
}
