import type { MadisonPlatform } from '../config';

/** Ends the `problem` of a try that has a next one. A line that names the time of that try leaves it out. */
export const TRIES_AGAIN = 'Madison tries again by itself.';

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
  /** Why the last try failed, for a person, or what `asks` is about; null otherwise. */
  problem: string | null;
  /** Madison made nothing on this login and waits for a person; `problem` says why. `usual`: it can make the usual alerts on this connection. */
  asks?: { usual: string | null };
  /**
   * Some days after a person chose the login: the alerts that are not on here, by name. `off`: off here. `absent`: not here. `notMade`: off
   * or deleted on the login that the others came from. `notAll`: something that a person set stays on that login only. `onlyTell`: they did
   * more than tell there. `elsewhere`: some of Madison's alerts are on at another login too.
   */
  told?: { elsewhere: boolean; off: string[]; absent: string[]; notMade: string[]; notAll: string[]; onlyTell: string[] };
}
