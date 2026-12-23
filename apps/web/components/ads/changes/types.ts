export type AdChangeType =
  | 'campaign_status' | 'ad_set_status' | 'ad_status'
  | 'campaign_update' | 'ad_set_update' | 'ad_update' | 'campaign_targeting'
  | 'ad_create' | 'campaign_create' | 'ad_set_create'
  | 'operation';

export type AdChangeListStatus = 'staged' | 'failed';

export interface StagedChangeSummary {
  id: string;
  type: AdChangeType;
  /** Only with type "operation": the write that was staged as its request. */
  request?: { operation: string; method: string; path: string; params?: Record<string, unknown>; query?: Record<string, unknown> };
  /** Absent on a summary built before the list carried it; such a change is staged. */
  status?: 'staged' | 'confirming' | 'confirmed' | 'failed';
  /** True while the object was edited on the ad network after staging. */
  stale?: boolean;
  /** Why a failed change failed. */
  error?: { code: string; message: string | null };
  platform: string;
  accountId: string;
  adAccountId: string;
  targetId: string | null;
  targetName: string | null;
  creates: boolean;
  createdBy: string;
  createdAt: string;
}

/** One object a failed change made on the ad network and did not remove. */
export interface LeftBehindObject {
  type?: string;
  id?: string;
}

export interface AdChangeDiffEntry {
  field: string;
  before: unknown;
  after: unknown;
  beforeAvailable: boolean;
  /** Lists of plain values only: what `after` holds that `before` does not. */
  added?: unknown[];
  /** Lists of plain values only: what `before` holds that `after` does not. */
  removed?: unknown[];
}

export interface AdChangeDetail {
  id: string;
  status: 'staged' | 'confirming' | 'confirmed' | 'failed';
  diff: AdChangeDiffEntry[];
  /** The stored request body. An edit sends it back whole, with the edited values in place. */
  body: Record<string, unknown>;
  /** True while a staged change is refused because its object was edited on the ad network after staging. */
  stale?: boolean;
  confirmedBy?: string | null;
  /** Only with type "operation": the stored request, with the path and query values it will be sent with. */
  request?: StagedChangeSummary['request'];
  /** Why a failed change failed. `details` holds what the ad network or the route reported, for example the items of a write that was applied in part. */
  error?: { code: string; message: string | null; details?: unknown };
  /** What the failed change left on the ad network, when its failure recorded any. */
  leftBehind?: LeftBehindObject[];
  /** True when a new change was already staged from this failed one. */
  restaged?: boolean;
}
