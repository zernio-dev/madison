import { classifyChange, META_ACTOR } from './classify-change';
import type { ChangeEvent, MadisonConfig } from './types';

/** One row of Meta's `/act_X/activities`, as the Zernio API returns it. */
export interface MetaActivityRow {
  event_type: string;
  event_time: string;
  translated_event_type?: string | null;
  actor_id?: string | null;
  actor_name?: string | null;
  application_id?: string | null;
  application_name?: string | null;
  object_id?: string | null;
  object_name?: string | null;
  object_type?: string | null;
  extra_data?: string;
}

/** Where stored campaigns, ad sets and ads place a change whose own row does not say. */
export interface MetaObjects {
  adSetOfAd: Map<string, string>;
  campaignOfAdSet: Map<string, string>;
  adSetNames: Map<string, string>;
  campaignNames: Map<string, string>;
}

type Extra = Record<string, unknown>;

/** Zernio's own Meta app: Meta names it "Social Media Connector" on what the product does in the account. */
const ZERNIO_APP_ID = '712341431446535';
/** Test campaigns are named `zz-...` or carry `QA`: `zz-test-1 cbo`, `Campaign B [QA test 2]`. */
const QA_NAME = /^zz[-_]|\bqa\b/i;
/** Meta's legacy object names: a campaign group is a campaign, a "campaign" an ad set, an "ad group" an ad. */
const RESOURCE_TYPES: Record<string, string> = { CAMPAIGN_GROUP: 'CAMPAIGN', CAMPAIGN: 'AD_SET', ADGROUP: 'AD', ACCOUNT: 'ACCOUNT' };
/**
 * Billing is the account paying for what it spent, not a change to how it spends.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export const IGNORED_META_EVENTS = /^ad_account_billing/;
/** Meta's field names where its own read badly. A field that moves spend keeps a name that says so: the spend and budget rules read these. */
const FIELD_NAMES: Record<string, string> = {
  run_status: 'status',
  targets_spec: 'targeting',
  target_spec: 'targeting',
  campaign_schedule: 'schedule',
  bid_type: 'bidStrategy',
  optimization_goal: 'optimizationGoal',
  delivery_type: 'deliveryType',
  delivery_event: 'delivery',
  spend_scheduling: 'spendScheduling',
  ad_creative: 'creative',
  payment_amount: 'spendCap',
};
/** An audience keeps Meta's label for a row filed under `CAMPAIGN`, which would otherwise read as an ad set. */
const isAudienceEvent = (eventType: string) => /_audience$/.test(eventType);

/**
 * Meta stamps `2026-03-02T10:00:00+0000`.
 * @lintignore Read by apps/scheduler/, which knip does not scan.
 */
export function metaInstant(eventTime: string): Date {
  return new Date(eventTime.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
}

function readExtra(text: string | undefined): Extra {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Extra) : {};
  } catch {
    return {};
  }
}

const resourceTypeOf = ({ event_type, object_type }: MetaActivityRow) =>
  isAudienceEvent(event_type) ? 'AUDIENCE' : (RESOURCE_TYPES[object_type ?? ''] ?? object_type ?? null);
const operationOf = (eventType: string) =>
  /^(create|add)_/.test(eventType) ? 'CREATE' : /^(delete|remove)_/.test(eventType) ? 'REMOVE' : 'UPDATE';
const isPayment = (value: unknown): value is Extra =>
  typeof value === 'object' && value !== null && (value as Extra).type === 'payment_amount';

/** Meta states money in the currency's minor unit: `{ old_value: 200, currency: 'EUR', additional_value: 'Per day' }` is 2 EUR a day. */
function money(value: Extra): string | null {
  const amount = value.new_value ?? value.old_value;
  if (typeof amount !== 'number') return null;
  const text =
    typeof value.currency === 'string'
      ? new Intl.NumberFormat('en-GB', { style: 'currency', currency: value.currency }).format(amount / 100)
      : (amount / 100).toFixed(2);
  return typeof value.additional_value === 'string' && value.additional_value ? `${text} ${value.additional_value.toLowerCase()}` : text;
}

const isTargetingLine = (item: unknown): item is { content: string; children?: unknown[] } =>
  typeof item === 'object' && item !== null && typeof (item as Extra).content === 'string';

/** `[{ content: 'Location:', children: ['France'] }]` becomes `{ Location: 'France' }`; the CDN links of a creative, which expire, are left out of what it reads. */
function readable(value: unknown): unknown {
  if (isPayment(value)) return money(value);
  if (!Array.isArray(value)) return value;
  if (value.length === 0) return null;
  if (value.every(isTargetingLine))
    return Object.fromEntries(value.map(({ content, children }) => [content.replace(/:$/, ''), (children ?? []).join(', ')]));
  const kept = value.filter((item) => !(typeof item === 'string' && item.startsWith('http')));
  return kept.length > 0 ? kept.join('; ') : null;
}

function fieldOf({ eventType, extra }: { eventType: string; extra: Extra }): string {
  if (isAudienceEvent(eventType)) return 'audience';
  // Whether a campaign schedules its budget, not what it spends: named so the spend and budget rules pass over it.
  if (extra.type === 'update_budget_schedule_state') return 'spend_scheduling';
  if (/_budget$/.test(eventType) || isPayment(extra.new_value) || isPayment(extra.old_value)) return 'budget';
  if (typeof extra.type === 'string' && extra.type !== 'composite_data') return extra.type;
  return eventType.replace(/^(update|create|add|delete|remove)_/, '');
}

function valuesOf({ field, extra }: { field: string; extra: Extra }): { old?: Record<string, unknown>; new?: Record<string, unknown> } {
  const name = FIELD_NAMES[field] ?? field;
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  // A spending limit states its amount at the top of the row, not in a payment of its own.
  const isAmount = extra.type === 'payment_amount';
  const oldValue =
    isAmount && typeof extra.old_value === 'number'
      ? money({ currency: extra.currency, old_value: extra.old_value })
      : readable(extra.old_value);
  const newValue =
    isAmount && typeof extra.new_value === 'number'
      ? money({ currency: extra.currency, new_value: extra.new_value })
      : readable(extra.new_value);
  if (oldValue !== undefined && oldValue !== null) before[name] = oldValue;
  if (newValue !== undefined && newValue !== null) after[name] = newValue;
  if (typeof extra.received_users === 'number') after.usersReceived = extra.received_users;
  if (isPayment(extra.additional_value)) {
    const { old_value: oldBid, new_value: newBid, ...unit } = extra.additional_value;
    if (typeof oldBid === 'number') before.bidAmount = money({ ...unit, old_value: oldBid });
    if (typeof newBid === 'number') after.bidAmount = money({ ...unit, new_value: newBid });
  }
  return { ...(Object.keys(before).length > 0 ? { old: before } : {}), ...(Object.keys(after).length > 0 ? { new: after } : {}) };
}

/**
 * The id of the row's ad set, read off the raw text: Meta writes it as a JSON number past 2^53, which `JSON.parse` rounds. An ad's row
 * calls it `campaign_id`, and a `create_ad` nests it as `{ mutation_input, new }`.
 */
function adSetOfAdRow(text: string | undefined): string | null {
  return text?.match(/"campaign_id"\s*:\s*(?:\{[^}]*?"new"\s*:\s*)?"?(\d+)/)?.[1] ?? null;
}

/** What a row needs looked up: the ads whose ad set it does not name, and every ad set it does. */
export function metaObjectsNamedBy(rows: MetaActivityRow[]): { adIds: string[]; adSetIds: string[] } {
  const adIds = new Set<string>();
  const adSetIds = new Set<string>();
  for (const row of rows) {
    const resourceType = resourceTypeOf(row);
    if (resourceType === 'AD_SET' && row.object_id) adSetIds.add(row.object_id);
    if (resourceType === 'AD') {
      const adSetId = adSetOfAdRow(row.extra_data);
      if (adSetId) adSetIds.add(adSetId);
      else if (row.object_id) adIds.add(row.object_id);
    }
  }
  return { adIds: [...adIds], adSetIds: [...adSetIds] };
}

/**
 * Not a decision someone made about the ads: the audience syncs Zernio and Meta run on their own, and whatever the test campaigns do.
 * These stay stored but out of the Changes list unless asked for, and out of what Madison reviews.
 */
function isAutomated({ row, names }: { row: MetaActivityRow; names: Array<string | null> }): boolean {
  if (isAudienceEvent(row.event_type) && (row.application_id === ZERNIO_APP_ID || row.actor_id === '0')) return true;
  return names.some((name) => name !== null && QA_NAME.test(name));
}

const EXTRA_KEPT_CHARS = 20_000;

/** One activity row as an account change. `eventTime` is the row's instant in account time, as the sweep's cursor compares it. */
export function metaChangeEvent({
  row,
  eventTime,
  objects,
  config,
}: {
  row: MetaActivityRow;
  eventTime: string;
  objects: MetaObjects;
  config: MadisonConfig;
}): ChangeEvent {
  const extra = readExtra(row.extra_data);
  const resourceType = resourceTypeOf(row);
  const objectId = row.object_id ?? null;
  const adSetId =
    resourceType === 'AD_SET'
      ? objectId
      : resourceType === 'AD'
        ? (adSetOfAdRow(row.extra_data) ?? (objectId && objects.adSetOfAd.get(objectId)) ?? null)
        : null;
  const campaignId = resourceType === 'CAMPAIGN' ? objectId : adSetId ? (objects.campaignOfAdSet.get(adSetId) ?? null) : null;
  const campaignName =
    resourceType === 'CAMPAIGN' ? (row.object_name ?? null) : campaignId ? (objects.campaignNames.get(campaignId) ?? null) : null;
  const adSetName = resourceType === 'AD_SET' ? (row.object_name ?? null) : adSetId ? (objects.adSetNames.get(adSetId) ?? null) : null;
  const field = fieldOf({ eventType: row.event_type, extra });
  return {
    eventTime,
    at: metaInstant(row.event_time),
    actor: row.actor_id === '0' ? META_ACTOR : (row.actor_name ?? null),
    campaignId,
    adGroupId: adSetId,
    changedFields: [field],
    severity: classifyChange({ resourceType, changedFields: [field], config }),
    change: {
      operation: operationOf(row.event_type),
      resourceType,
      resourceName: objectId ? `${row.object_type ?? 'OBJECT'}/${objectId}` : null,
      client: row.application_name ?? null,
      ...valuesOf({ field, extra }),
      activity: {
        eventType: row.event_type,
        label: row.translated_event_type ?? null,
        objectName: row.object_name ?? null,
        campaignName,
        adSetName,
        automated: isAutomated({ row, names: [row.object_name ?? null, campaignName, adSetName] }),
        extra: row.extra_data?.slice(0, EXTRA_KEPT_CHARS) ?? null,
      },
    },
  };
}
