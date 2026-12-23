import { cloudMode } from '../madison/install-mode';
import type { MetaObjects } from '../madison/meta-activity';
import { zernioApiFromEnv, zernioApiKey } from '../zernio-api/client';
import { zernioApiReads } from './zernio-api-reads';

/**
 * Everything Madison reads of Zernio's own data: its ad objects (campaigns, ad sets and ads). Madison's
 * database has none of Zernio's tables, so these reads go through Zernio's public API:
 * `zernioApiReads` (ZERNIO-2764). A runtime can register its own with `setZernioReads` at startup; tests register fakes.
 */
export interface ZernioReads {
  /** The names of these ad sets (Google ad groups); an ad set the sync has not seen, or holds without a name, is absent. */
  listAdSetNames(query: { accountId: string; platformAdAccountId: string; platformAdSetIds: string[] }): Promise<Map<string, string>>;
  /** Where the ads sync places these Meta ads and ad sets, removed ones included: the live lists no longer name those. */
  findMetaObjects(query: { customerId: string; adIds: string[]; adSetIds: string[] }): Promise<MetaObjects>;
  /** Each staged ad change with its level and the campaign, ad group and ad it acts on or sits under, for the chat's account tree. */
  placeAdChanges<Change extends PlaceableAdChange>(changes: Change[]): Promise<PlacedAdChange<Change>[]>;
}

/** The level of the ad account a change acts on; `other` is a staged write of a request no level names. */
export type AdChangeLevel = 'campaign' | 'ad_group' | 'ad' | 'other';

/**
 * An object a change acts on or sits under; a null id is one the change itself creates, a null name or status one the
 * sync has not seen. The status `new` is a campaign or ad group a new ad makes together with itself.
 */
export interface AdChangeParent {
  id: string | null;
  name: string | null;
  status: string | null;
}

/** The fields of a staged change summary that place it (Zernio's `PlaceableChange`). */
export interface PlaceableAdChange {
  id: string;
  type: string;
  adAccountId: string;
  targetId: string | null;
  targetName: string | null;
  creates: boolean;
  /** The values the change writes; a create names its parents here (`campaignId`, `adSetId`) and its own `name`. */
  diff?: Array<{ field: string; after: unknown }>;
  /** A write staged as its request (type `operation`) names its operation; a delete of a campaign, ad set or ad acts on that level. */
  request?: { operation: string } | null;
}

export type PlacedAdChange<Change extends PlaceableAdChange> = Change & {
  level: AdChangeLevel;
  /** The ad account's name as the sync stored it. */
  adAccountName: string | null;
  /** The ad account's currency (ISO 4217) as the sync stored it on its campaigns; null when no campaign was read. */
  adAccountCurrency: string | null;
  /**
   * The type of the budget of the campaign or ad set the change acts on, as synced. An edit that keeps the type leaves
   * it out of its diff, so this says whether its new amount is per day or for the lifetime. Null when unknown.
   */
  targetBudgetType: 'daily' | 'lifetime' | null;
  /** On a change at level `other`, these three are the objects its request acts inside, null for those it does not name. */
  campaign: AdChangeParent | null;
  /** The ad group (Meta's ad set). */
  adGroup: AdChangeParent | null;
  /** The ad, on an ad-level change. */
  ad: AdChangeParent | null;
};

let registered: ZernioReads | undefined;
/** The reads built from `process.env` when none are registered; kept apart, so a later registration always wins. */
let fromEnv: { key: string; reads: ZernioReads } | undefined;

/** Registers how this runtime reads Zernio's data; undefined clears it (tests). */
export function setZernioReads(reads: ZernioReads | undefined): void {
  registered = reads;
  fromEnv = undefined;
}

const processEnv = (): Record<string, string | undefined> => (typeof process === 'undefined' ? {} : process.env);

/**
 * The registered reads, but not in a hosted Madison with many workspaces (MADISON_MODE=cloud): there each workspace reads
 * with its own key (zernio-api/client.ts › zernioApiKey), and registered reads hold one key for all.
 */
const registeredReads = (): ZernioReads | undefined => (cloudMode() ? undefined : registered);

/** False when nothing can be read: a self-hosted Madison, or a workspace, that has no Zernio key yet. */
export const hasZernioReads = (): boolean => registeredReads() !== undefined || Boolean(zernioApiKey(processEnv()));

/**
 * The registered reads. With none registered, Zernio's API with the key from `process.env` (the web app); a
 * runtime with no `process.env` registers `zernioApiReads(zernioApiFromEnv(env))` itself.
 */
export function zernioReads(): ZernioReads {
  const own = registeredReads();
  if (own) return own;
  const env = processEnv();
  const key = zernioApiKey(env);
  // A person can replace the stored key while the web app runs.
  if (!fromEnv || fromEnv.key !== key) {
    if (!key)
      throw new Error(
        cloudMode()
          ? 'No Zernio reads: this workspace has no Zernio key'
          : 'No Zernio reads: set ZERNIO_API_KEY (or ZERNIO_STAFF_API_KEY, its older name), or call setZernioReads at startup',
      );
    fromEnv = { key, reads: zernioApiReads(zernioApiFromEnv(env)) };
  }
  return fromEnv.reads;
}
