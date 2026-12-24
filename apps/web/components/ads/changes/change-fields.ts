import { getHierarchyLabel } from '@/libs/ads/config';
import { describeChangeValue, humanizeKey } from '@/components/ads/changes/change-values';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';

/** What the values of one change are read with: the network's words, the ad account's currency, and whether it makes a new object. */
export interface FieldContext {
  platform: string;
  /** ISO 4217; null when unknown, and amounts then show as bare numbers. */
  currency: string | null;
  creates: boolean;
  /** The type of the object's budget now, for an edit that leaves it out because it keeps it. */
  budgetType?: 'daily' | 'lifetime' | null;
  /** Which keywords the write's lists hold, when it is a write of keywords. */
  keywordWrite?: 'keyword' | 'negative_keyword' | null;
  /** The write staged as its request. */
  operation?: string | null;
  /** That request's path: it names the values that say where the write goes ("{campaignId}"). */
  path?: string | null;
}

export type ItemStatus = 'kept' | 'added' | 'removed';
export type MatchType = 'exact' | 'phrase' | 'broad';

export interface ListItem {
  text: string;
  /** A second line: a sitelink's page and descriptions. */
  detail?: string;
  status: ItemStatus;
}

export interface KeywordItem {
  text: string;
  match: MatchType;
  status: ItemStatus;
}

interface FieldBase {
  key: string;
  label: string;
}

/** One value as it reads. `before` is null when there is nothing to compare with; `beforeUnknown` says an edit could not read it. */
export interface ValueField extends FieldBase {
  kind: 'value';
  before: string | null;
  after: string;
  beforeUnknown: boolean;
  /** How far an amount moves: "−50%". */
  move?: string;
  /** What the value does not say, under it. */
  note?: string;
}

export interface ListField extends FieldBase {
  kind: 'list';
  items: ListItem[];
  beforeUnknown: boolean;
  /** What publishing the list takes away that the change does not show. */
  warning?: string;
}

export interface KeywordsField extends FieldBase {
  kind: 'keywords';
  negative: boolean;
  items: KeywordItem[];
  /** What publishing the list takes away that the change does not show. */
  warning?: string;
}

export type ChangeField = ValueField | ListField | KeywordsField;

export interface ChangeFields {
  fields: ChangeField[];
  /** The ids that say where the write goes, for a small line under the values. */
  ids: { label: string; value: string }[];
}

/** The old side of a value that was empty: nothing to strike through. */
export const NOT_SET = 'Not set';

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isGoogle = (platform: string) => platform.toLowerCase().startsWith('google');
const lastKey = (field: string) => field.split('.').pop() ?? field;
const isEmpty = (value: unknown) => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

/** Enough for the smallest bid: two values that differ never read the same. */
const MAX_DECIMALS = 6;

/** "€1,250.50" in the currency's own sign; a bare number when the currency is unknown or not a code the browser knows. */
export function formatMoney(amount: number, currency: string | null): string {
  if (currency) {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: MAX_DECIMALS }).format(amount);
    } catch {
      return `${amount.toLocaleString('en', { maximumFractionDigits: MAX_DECIMALS })} ${currency}`;
    }
  }
  return amount.toLocaleString('en', { maximumFractionDigits: MAX_DECIMALS });
}

const decimal = (value: number) => value.toLocaleString('en', { maximumFractionDigits: MAX_DECIMALS });

const ACRONYMS: Record<string, string> = {
  roas: 'ROAS', cpa: 'CPA', cpc: 'CPC', cpm: 'CPM', cta: 'CTA', id: 'ID', ids: 'IDs', url: 'URL', urls: 'URLs', utm: 'UTM', os: 'OS', ai: 'AI', api: 'API', dsa: 'DSA', sms: 'SMS', pmax: 'Performance Max',
};

const withAcronyms = (words: string) => words.split(' ').map((word) => ACRONYMS[word.toLowerCase()] ?? word).join(' ');

/** "MAXIMIZE_CONVERSION_VALUE" and "conversionValue" read "Maximize conversion value" and "Conversion value". */
const words = (key: string) => withAcronyms(humanizeKey(key));

// Zernio takes Meta's names for a bid strategy on every network; on Google they map to these.
const GOOGLE_STRATEGIES: Record<string, string> = {
  LOWEST_COST_WITHOUT_CAP: 'Maximize conversions',
  COST_CAP: 'Maximize conversions with a target CPA',
  LOWEST_COST_WITH_MIN_ROAS: 'Maximize conversion value',
  LOWEST_COST_WITH_BID_CAP: 'Maximize clicks',
};
const META_STRATEGIES: Record<string, string> = {
  LOWEST_COST_WITHOUT_CAP: 'Highest volume or value',
  COST_CAP: 'Cost per result goal',
  LOWEST_COST_WITH_MIN_ROAS: 'ROAS goal',
  LOWEST_COST_WITH_BID_CAP: 'Bid cap',
};
const GOOGLE_AMOUNT_LABELS: Record<string, string> = { COST_CAP: 'Target CPA', LOWEST_COST_WITH_BID_CAP: 'Max CPC limit' };
const META_AMOUNT_LABELS: Record<string, string> = { COST_CAP: 'Cost per result goal', LOWEST_COST_WITH_BID_CAP: 'Bid cap' };

const MONEY_KEYS = new Set(['bidAmount', 'cpcBid', 'maxCpc', 'budgetAmount', 'amount', 'defaultBid', 'targetCpa', 'spendCap', 'lifetimeBudgetCap', 'dailyMinSpendTarget', 'lifetimeMinSpendTarget', 'dailyBudget', 'minBudget', 'maxBudget', 'spendingLimit', 'bid', 'unitCost', 'costPerOrder', 'dailyRaiseLimit']);
/** True for a field that sets an amount of money: a budget, a bid or a cap. */
export const isMoneyField = (field: string): boolean => MONEY_KEYS.has(field.split('.').at(-1)!);
const STATUS_WORDS: Record<string, string> = { active: 'Active', enabled: 'Active', paused: 'Paused', removed: 'Removed', deleted: 'Deleted', archived: 'Archived' };
const COUNTRY_KEYS = new Set(['countries', 'locations', 'excludedLocations', 'specialAdCategoryCountry']);
/** Settings that read as a switch, not as an answer. */
const SWITCH_KEYS = new Set(['searchPartners', 'displayNetwork', 'targetSearchNetwork', 'targetContentNetwork', 'targetGoogleSearch', 'advantageAudience', 'campaignBudgetOptimization']);
/** Values a person wrote, or that must reach the network as they are: never read as a code. */
const FREE_TEXT = /(?:name|text|texts|url|urls|suffix|template|description\d?|descriptions|headlines?|body|bodies|caption|tags?|title|titles|value|values|callouts|header|key|phone\w*|str|labels?|codes?|token|params|ids?|prefix|beneficiary|payor|skills|interests|hints)$/i;

/** Values picked from a fixed list, some of them in lower case ("demand_gen"): they read as words. */
const CHOICE_KEYS = new Set(['campaignType', 'goal', 'devices', 'gender', 'genders', 'budgetLevel', 'locationTargetingType', 'optimizationGoal', 'biddingStrategy', 'location']);

function codeName(type: 'region' | 'language', code: string): string | null {
  try {
    const name = new Intl.DisplayNames(['en'], { type }).of(code);
    return name && name !== code ? name : null;
  } catch {
    return null;
  }
}

const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const dayText = (at: Date) => at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/**
 * A date as staff read it. A time with an offset shows in UTC; one without shows as it was written, since the ad account's
 * time zone decides what it means and the reader's browser must not.
 */
function dateText(value: string): string | null {
  const [, day, time, offset] = DATE.exec(value) ?? [];
  const at = day ? new Date(offset ? value.replace(' ', 'T') : `${day}T00:00:00Z`) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  if (!time) return dayText(at);
  return offset ? `${dayText(at)}, ${at.toISOString().slice(11, 16)} UTC` : `${dayText(at)}, ${time}`;
}

function numberText({ key, value, context }: { key: string; value: number; context: FieldContext }): string {
  if (/FractionMicros$/.test(key)) return `${decimal(value / 10_000)}%`;
  if (/Micros$/.test(key)) return formatMoney(value / 1_000_000, context.currency);
  if (MONEY_KEYS.has(key)) return formatMoney(value, context.currency);
  if (key === 'percent') return `${decimal(value)}%`;
  // Meta's high demand periods: Unix seconds.
  if ((key === 'timeStart' || key === 'timeEnd') && value > 1e9) return dateText(new Date(value * 1000).toISOString()) ?? String(value);
  if (key === 'roasAverageFloor' || key === 'targetRoas') return isGoogle(context.platform) ? `${decimal(value * 100)}%` : `${decimal(value)}×`;
  if (key === 'bidModifier') return value === 0 ? 'Off' : value === 1 ? 'No adjustment' : `${value > 1 ? '+' : '−'}${decimal(Math.abs(value - 1) * 100)}%`;
  return String(value);
}

function textValue({ key, value, context }: { key: string; value: string; context: FieldContext }): string {
  if (/Micros$/.test(key) && /^\d+$/.test(value)) return numberText({ key, value: Number(value), context });
  if (key === 'bidStrategy') return (isGoogle(context.platform) ? GOOGLE_STRATEGIES : META_STRATEGIES)[value] ?? words(value);
  if (/status$/i.test(key)) return STATUS_WORDS[value.toLowerCase()] ?? words(value);
  if (/(?:date|time)$/i.test(key)) return dateText(value) ?? value;
  if (COUNTRY_KEYS.has(key) && /^[A-Z]{2}$/.test(value)) return codeName('region', value) ?? value;
  if (key === 'languages' && /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/.test(value)) return codeName('language', value) ?? value;
  if (CHOICE_KEYS.has(key) && /^[A-Za-z_]+$/.test(value)) return words(value);
  if (FREE_TEXT.test(key)) return value;
  const view = describeChangeValue(value);
  return view.kind === 'text' ? withAcronyms(view.text) : value;
}

/** One text value of a change in words: `COST_CAP` reads "Cost per result goal" on Meta. A name or a text that a person wrote stays as it is. */
export const valueWords = ({ key, value, platform }: { key: string; value: string; platform: string }): string =>
  textValue({ key, value, context: { platform, currency: null, creates: false } });

/** A plain value as text; null when it is a list or an object. */
function plainText({ key, value, context }: { key: string; value: unknown; context: FieldContext }): string | null {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return SWITCH_KEYS.has(key) ? (value ? 'On' : 'Off') : value ? 'Yes' : 'No';
  if (typeof value === 'number') return numberText({ key, value, context });
  if (typeof value === 'string') return textValue({ key, value, context });
  return null;
}

const DISTANCE_UNITS: Record<string, string> = { kilometer: 'km', kilometers: 'km', km: 'km', mile: 'mi', miles: 'mi', mi: 'mi' };

/** Any value on one line: an object as "Label: value, ...", nested ones in brackets. Nothing shows as JSON. */
function inlineText({ key, value, context }: { key: string; value: unknown; context: FieldContext }): string {
  const plain = plainText({ key, value, context });
  if (plain !== null) return plain;
  if (isRecord(value) && typeof value.radius === 'number' && typeof value.distanceUnit === 'string' && Object.hasOwn(DISTANCE_UNITS, value.distanceUnit.toLowerCase())) {
    const { radius, distanceUnit, ...others } = value;
    const around = `Radius: ${decimal(radius)} ${DISTANCE_UNITS[distanceUnit.toLowerCase()]}`;
    return Object.values(others).some((other) => other !== undefined) ? `${around}, ${inlineText({ key, value: others, context })}` : around;
  }
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.map((item) => entryText(itemOf({ key, item, context }))).join(', ');
  return Object.entries(value as Json)
    .filter(([, inner]) => inner !== undefined)
    .map(([innerKey, inner]) => `${words(innerKey)}: ${isRecord(inner) ? `(${inlineText({ key: innerKey, value: inner, context })})` : inlineText({ key: innerKey, value: inner, context })}`)
    .join(', ') || 'None';
}

const pageOf = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '');
const clock = (hour: unknown, minute: unknown) => `${String(hour ?? 0).padStart(2, '0')}:${String(minute ?? 0).padStart(2, '0')}`;

/** An entry on one line, for a line that holds more than one. */
const entryText = ({ text, detail }: { text: string; detail?: string }) => (detail ? `${text} (${detail})` : text);

const isIdValue = (value: unknown): value is string | number => (typeof value === 'string' && value !== '') || typeof value === 'number';

/**
 * One entry of a list: a place, an audience, a sitelink, a snippet, a schedule window, or any other record in words. A name stands with
 * its id or key: the request sends both, and the id says which one it is. Every value that is not in `text` is in `detail`.
 */
function itemOf({ key, item, context }: { key: string; item: unknown; context: FieldContext }): { text: string; detail?: string } {
  if (!isRecord(item)) return { text: inlineText({ key, value: item, context }) };
  const { text, linkUrl, header, values, name, id, dayOfWeek, startHour, startMinute, endHour, endMinute } = item;
  const without = (used: string[]) => {
    const others = Object.entries(item).filter(([one, value]) => value !== undefined && !used.includes(one));
    return others.length > 0 ? inlineText({ key, value: Object.fromEntries(others), context }) : undefined;
  };
  if (typeof text === 'string') {
    const lines = ['linkUrl', 'description1', 'description2'].filter((one) => typeof item[one] === 'string');
    const said = lines.map((one) => (one === 'linkUrl' ? pageOf(String(linkUrl)) : String(item[one])));
    return { text, detail: [...said, without(['text', ...lines])].filter(Boolean).join(' · ') || undefined };
  }
  if (typeof header === 'string' && Array.isArray(values) && values.every((value) => typeof value === 'string')) return { text: `${header}: ${values.join(', ')}`, detail: without(['header', 'values']) };
  if (typeof dayOfWeek === 'string') {
    return { text: `${words(dayOfWeek)} ${clock(startHour, startMinute)} to ${clock(endHour, endMinute)}`, detail: without(['dayOfWeek', 'startHour', 'startMinute', 'endHour', 'endMinute']) };
  }
  if (typeof item.key === 'string' && typeof item.value === 'string') return { text: `${item.key}=${item.value}`, detail: without(['key', 'value']) };
  if (typeof name === 'string' && name !== '') {
    if (isIdValue(id)) return { text: `${name} (ID ${id})`, detail: without(['name', 'id']) };
    if (isIdValue(item.key)) return { text: `${name} (key ${item.key})`, detail: without(['name', 'key']) };
    return { text: name, detail: without(['name']) };
  }
  if (isIdValue(id)) return { text: `ID ${id}`, detail: without(['id']) };
  return { text: inlineText({ key, value: item, context }) };
}

const KEYWORD_LISTS: Record<string, { label: string; negative: boolean }> = {
  keywords: { label: 'Keywords', negative: false },
  negativeKeywords: { label: 'Negative keywords', negative: true },
  campaignNegativeKeywords: { label: 'Campaign negative keywords', negative: true },
};

/** Null for a type that Madison does not know. */
const matchOf = (value: unknown): MatchType | null => {
  if (value === undefined || value === null) return 'broad';
  const key = typeof value === 'string' ? value.toLowerCase() : '';
  return key === 'exact' || key === 'phrase' || key === 'broad' ? key : null;
};

/** The keywords of a list, or null when it holds something else. A bare text is a broad match, as Zernio reads it. */
function keywordsOf(value: unknown): Omit<KeywordItem, 'status'>[] | null {
  if (!Array.isArray(value)) return null;
  const items = value.map((item) => {
    if (typeof item === 'string') return { text: item, match: 'broad' as const };
    if (!isRecord(item) || typeof item.text !== 'string' || !Object.keys(item).every((key) => key === 'text' || key === 'matchType')) return null;
    const match = matchOf(item.matchType);
    return match && { text: item.text, match };
  });
  return items.every((item) => item !== null) ? items : null;
}

/** A keyword in Google's own syntax: [exact], "phrase", broad. */
export const keywordSyntax = ({ text, match }: Pick<KeywordItem, 'text' | 'match'>) => (match === 'exact' ? `[${text}]` : match === 'phrase' ? `"${text}"` : text);

/** What is new, kept and gone between two lists, by what identifies an entry; the kept and new ones in the new order. */
function compared<Item>({ before, after, same }: { before: Item[]; after: Item[]; same: (item: Item) => string }): (Item & { status: ItemStatus })[] {
  const old = new Set(before.map(same));
  const now = new Set(after.map(same));
  return [
    ...after.map((item) => ({ ...item, status: old.has(same(item)) ? 'kept' as const : 'added' as const })),
    ...before.filter((item) => !now.has(same(item))).map((item) => ({ ...item, status: 'removed' as const })),
  ];
}

const KEYWORDS_GO = 'Keywords not in this list are removed.';
/** An edit that sends the whole list of keywords. */
const replacesKeywords = (context: FieldContext) => !context.creates && (!context.keywordWrite || /^replace/.test(context.operation ?? ''));

function keywordsField({ entry, context }: { entry: AdChangeDiffEntry; context: FieldContext }): KeywordsField | null {
  const key = lastKey(entry.field);
  const isKeywordWrite = Boolean(context.keywordWrite);
  const edit = isKeywordWrite && (key === 'add' || key === 'remove');
  const list = KEYWORD_LISTS[key];
  if (!edit && !list) return null;
  const after = keywordsOf(entry.after);
  if (!after) return null;
  const isNegative = (list?.negative ?? false) || context.keywordWrite === 'negative_keyword';
  const noun = isNegative && !list?.negative ? 'Negative keywords' : list?.label ?? 'Keywords';
  const base = { kind: 'keywords' as const, key: entry.field, negative: isNegative };
  if (edit) return { ...base, label: `${noun} ${key === 'add' ? 'added' : 'removed'}`, items: after.map((item) => ({ ...item, status: key === 'add' ? 'added' : 'removed' })) };
  const before = !context.creates && entry.beforeAvailable ? keywordsOf(entry.before ?? []) : null;
  // An ad edit sets the keywords of the whole ad group, though it shows on the one ad.
  const ofAdGroup = `the ${isNegative ? 'negative keywords' : 'keywords'} of the whole ad group`;
  if (before) return { ...base, ...(isKeywordWrite ? {} : { warning: `Changes ${ofAdGroup}, not only of this ad.` }), label: noun, items: compared({ before, after, same: keywordSyntax }) };
  // Keywords of a new object are simply its own, and a keyword write adds to the list in use. Any other edit sends the
  // whole list: Zernio removes the live keywords that are not in it.
  const replaces = replacesKeywords(context);
  const owner = isKeywordWrite ? 'the list in use' : ofAdGroup;
  return { ...base, ...(replaces ? { warning: `Replaces ${owner}, not known here. ${KEYWORDS_GO}` } : {}), label: replaces ? `${noun}, the whole new list` : noun, items: after.map((item) => ({ ...item, status: isKeywordWrite && !replaces ? 'added' : 'kept' })) };
}

const FIELD_LABELS: Record<string, string> = {
  linkUrl: 'Landing page', finalUrl: 'Landing page', finalUrls: 'Landing page', finalUrlSuffix: 'Final URL suffix', trackingUrlTemplate: 'Tracking template',
  bidStrategy: 'Bid strategy', cpcBid: 'Max CPC', maxCpc: 'Max CPC', targetSearchNetwork: 'Search partners', audienceInclude: 'Audiences included', audienceExclude: 'Audiences excluded',
  locationTargetingType: 'Location match', portfolioBidStrategyId: 'Portfolio bid strategy ID', imageUrl: 'Image', videoUrl: 'Video', adStatus: 'Ad status', adName: 'Ad name', structuredSnippets: 'Structured snippets',
  'targetImpressionShare.percent': 'Target impression share', 'targetImpressionShare.location': 'Impression share, where', 'targetImpressionShare.maxCpc': 'Impression share, max CPC',
};
/** Prefixes that only say where Zernio's body keeps a value. */
const SILENT_PREFIXES = new Set(['targeting', 'creative', 'platformSpecificData', 'networkSettings']);

/** What the amount beside a bid strategy is: a target CPA, a limit per click, a bid cap. */
const amountLabel = ({ strategy, context }: { strategy: string | null; context: FieldContext }) =>
  (isGoogle(context.platform) ? GOOGLE_AMOUNT_LABELS : META_AMOUNT_LABELS)[strategy ?? ''] ?? 'Bid amount';

function labelOf({ field, context, strategy }: { field: string; context: FieldContext; strategy: string | null }): string {
  const key = lastKey(field);
  const google = isGoogle(context.platform);
  // A status change of several campaigns names each one in its field: `campaigns.google:111.status`.
  const bulk = /^campaigns\.[^.:]+:([^.]+)\.(.+)$/.exec(field);
  if (bulk) return `Campaign ${bulk[1]}, ${words(bulk[2]).toLowerCase()}`;
  if (key === 'bidAmount') return amountLabel({ strategy, context });
  if (isCopy(context) && PARENT_IDS.has(field)) return `Copy goes into ${locatorLabel(field, context.platform).replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}`;
  // A list of shared negative lists, not of keywords: each entry is the id of a list.
  if (/NegativeKeywordLists$/.test(context.operation ?? '') && (key === 'add' || key === 'remove')) return `Negative keyword list IDs ${key === 'add' ? 'added' : 'removed'}`;
  if (key === 'roasAverageFloor') return google ? 'Target ROAS' : 'ROAS goal';
  const own = /^(campaign|adSet)(Name|Status)$/.exec(field);
  if (own) return `${words(getHierarchyLabel(context.platform, own[1] === 'campaign' ? 1 : 2))} ${own[2].toLowerCase()}`;
  const known = FIELD_LABELS[field] ?? FIELD_LABELS[key];
  const path = field.split('.');
  const shown = SILENT_PREFIXES.has(path[0]) && path.length > 1 ? path.slice(1) : path;
  if (known) return shown.length > 1 && path[0] !== 'targetImpressionShare' && !FIELD_LABELS[field] ? `${words(shown[0])}, ${known}` : known;
  // Micros are an amount by the time they show.
  const [first, ...rest] = shown.map((part) => words(part.replace(/(?:Fraction)?Micros$/, '')));
  return [first, ...rest.map((word) => word.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase()))].join(', ');
}

/** How an id that says where a write goes is named. */
const LOCATORS: Record<string, string> = {
  campaignId: 'Campaign ID', existingCampaignId: 'Campaign ID', platformCampaignId: 'Campaign ID', adSetId: 'Ad set ID', adGroupId: 'Ad group ID', platformAdSetId: 'Ad set ID', adId: 'Ad ID',
  keywordId: 'Keyword ID', listId: 'List ID', assetGroupId: 'Asset group ID', creativeId: 'Creative ID', audienceId: 'Audience ID', labelId: 'Label ID', platform: 'Platform',
};

/** These always say where a write goes; any other id does only when the request's path names it, and is a value otherwise (the audience of a new ad). */
const PARENT_IDS = new Set(['campaignId', 'existingCampaignId', 'platformCampaignId', 'adSetId', 'adGroupId', 'platformAdSetId', 'adId', 'platform']);
const isInPath = ({ field, context }: { field: string; context: FieldContext }) => (context.path ?? '').includes(`{${field}}`);
// A copy's body names where the copy goes, which staff must see; its path names what it copies.
const isCopy = (context: FieldContext) => /Copy$|^duplicate/.test(context.operation ?? '');
const isLocator = ({ field, context }: { field: string; context: FieldContext }) => isInPath({ field, context }) || (PARENT_IDS.has(field) && !(isCopy(context) && field !== 'platform'));

function locatorLabel(field: string, platform: string): string {
  const label = LOCATORS[field] ?? words(field);
  return label === 'Ad set ID' ? `${words(getHierarchyLabel(platform, 2))} ID` : label;
}

type BudgetType = 'daily' | 'lifetime';
const budgetTypeOf = (value: unknown): BudgetType | null => {
  const key = typeof value === 'string' ? value.toLowerCase() : null;
  return key === 'daily' || key === 'lifetime' ? key : null;
};
const PERIOD: Record<BudgetType, string> = { daily: ' a day', lifetime: ' for its lifetime' };

/**
 * The budget as one line: the amount with its currency and period, and how far it moves. An edit that keeps the type
 * leaves it out of the diff or sends it with no value before; the object's own type then says the period.
 */
function budgetField({ diff, context }: { diff: AdChangeDiffEntry[]; context: FieldContext }): { field: ValueField; used: Set<string> } | null {
  const amount = diff.find(({ field }) => field === 'budget.amount' || field === 'budgetAmount');
  if (!amount || typeof amount.after !== 'number') return null;
  const typeEntry = diff.find(({ field }) => field === 'budget.type' || field === 'budgetType');
  const isOdd = (value: unknown) => value !== null && value !== undefined && budgetTypeOf(value) === null;
  /** A type that Madison does not know, the new or the old one, shows as a value of its own. */
  const newOdd = isOdd(typeEntry?.after);
  const odd = newOdd || (typeEntry?.beforeAvailable === true && isOdd(typeEntry.before));
  const type = newOdd ? null : budgetTypeOf(typeEntry?.after) ?? (context.creates ? 'daily' : context.budgetType ?? null);
  const comparable = !context.creates && amount.beforeAvailable;
  const typeBefore = typeEntry?.beforeAvailable ? budgetTypeOf(typeEntry.before) : type;
  const read = (value: number, period: BudgetType | null) => `${formatMoney(value, context.currency)}${period ? PERIOD[period] : ''}`;
  const before = comparable && typeof amount.before === 'number' ? amount.before : null;
  const change = before && typeBefore === type && !odd ? Math.round(((amount.after - before) / before) * 100) : 0;
  return {
    used: new Set([amount.field, ...(typeEntry && !odd ? [typeEntry.field] : [])]),
    field: {
      kind: 'value', key: amount.field, label: 'Budget',
      before: before !== null ? read(before, typeBefore) : comparable ? NOT_SET : null,
      after: read(amount.after, type),
      beforeUnknown: !context.creates && !amount.beforeAvailable,
      ...(change === 0 ? {} : { move: `${change > 0 ? '+' : '−'}${Math.abs(change)}%` }),
    },
  };
}

/** What tells a list entry apart from another: all of it but the name of one that has an id, which a request can leave out. */
function identityOf(item: unknown): string {
  if (!isRecord(item)) return String(isEmpty(item) ? '' : typeof item === 'object' ? JSON.stringify(item) : item);
  const { name, ...rest } = item;
  const id = item.key ?? item.id;
  if (id === undefined) return JSON.stringify(sorted(item));
  return Object.keys(rest).length === 1 ? String(id) : JSON.stringify(sorted(rest));
}

/** The same value with its keys in one order, so two records compare by content. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  return isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;
}

/** Zernio's write of the shared negative lists of a campaign: `listIds` is the whole set, `add` and `remove` edit it. */
const replacesNegativeLists = ({ key, context }: { key: string; context: FieldContext }) => key === 'listIds' && /NegativeKeywordLists$/.test(context.operation ?? '');

const idOf = (item: unknown): string | null => (isRecord(item) ? String(item.key ?? item.id ?? '') || null : typeof item === 'string' ? item : null);

function listField({ entry, label, context }: { entry: AdChangeDiffEntry; label: string; context: FieldContext }): ListField {
  const key = lastKey(entry.field);
  const entriesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isEmpty(value) ? [] : [value]);
  const comparable = !context.creates && entry.beforeAvailable;
  const [before, after] = [comparable ? entriesOf(entry.before) : [], entriesOf(entry.after)];
  // One side can name an entry that the other sends by its id alone. The name from before wins: the ad network gave that one.
  const names = new Map([...after, ...before].flatMap((item) => (isRecord(item) && typeof item.name === 'string' && idOf(item) ? [[idOf(item), { name: item.name, by: isEmpty(item.key) ? 'id' : 'key' }] as const] : [])));
  const read = (item: unknown) => {
    const known = names.get(idOf(item));
    const named = known === undefined ? item : isRecord(item) ? { ...item, name: known.name } : { [known.by]: item, name: known.name };
    const other = known !== undefined && isRecord(item) && typeof item.name === 'string' && item.name !== known.name ? `Name in the request: ${item.name}` : null;
    const { text, detail } = itemOf({ key, item: named, context });
    return { text, detail: [detail, other].filter(Boolean).join(' · ') || undefined, identity: identityOf(item) };
  };
  // `add` and `remove` of a write say by their name what each entry is.
  const own: ItemStatus = context.creates ? 'kept' : key === 'add' ? 'added' : key === 'remove' ? 'removed' : 'kept';
  const items = comparable ? compared({ before: before.map(read), after: after.map(read), same: ({ identity }) => identity }) : after.map((item) => ({ ...read(item), status: own }));
  const edits = own !== 'kept';
  if (replacesNegativeLists({ key, context })) {
    return { kind: 'list', key: entry.field, label: 'Negative keyword list IDs, the whole new set', items: items.map(({ identity: _identity, ...item }) => item), beforeUnknown: false, warning: 'Replaces every negative list of the campaign, not known here. Lists not in this set are detached.' };
  }
  return { kind: 'list', key: entry.field, label, items: items.map(({ identity: _identity, ...item }) => item), beforeUnknown: !context.creates && !entry.beforeAvailable && !edits, ...(key in KEYWORD_LISTS && replacesKeywords(context) ? { warning: KEYWORDS_GO } : {}) };
}

function valueField({ entry, label, context }: { entry: AdChangeDiffEntry; label: string; context: FieldContext }): ValueField {
  const key = lastKey(entry.field);
  const comparable = !context.creates && entry.beforeAvailable;
  const gone = comparable && isEmpty(entry.after) && !isEmpty(entry.before);
  return {
    kind: 'value', key: entry.field, label,
    before: !comparable ? null : isEmpty(entry.before) ? NOT_SET : inlineText({ key, value: entry.before, context }),
    after: gone ? 'Removed' : inlineText({ key, value: entry.after, context }),
    beforeUnknown: !context.creates && !entry.beforeAvailable,
  };
}

/** What staff check first on a new object; every other value follows in the order the request gives it. */
const CREATE_ORDER = ['budgetAmount', 'bidStrategy', 'bidAmount', 'roasAverageFloor', 'status', 'campaignStatus', 'adSetStatus', 'adStatus', 'campaignType', 'goal', 'linkUrl', 'countries', 'keywords', 'negativeKeywords', 'campaignNegativeKeywords'];
const createRank = (key: string) => (CREATE_ORDER.includes(key) ? CREATE_ORDER.indexOf(key) : CREATE_ORDER.length);

/**
 * Every value of a change in words: the budget as one line, keywords with their match type, lists entry by entry with
 * what is added and removed, anything else as before and after. No value is left out: the ids that only say where the
 * write goes come apart, in `ids`.
 */
export function changeFields({ diff, context }: { diff: AdChangeDiffEntry[]; context: FieldContext }): ChangeFields {
  const budget = budgetField({ diff, context });
  const strategyEntry = diff.find(({ field }) => field === 'bidStrategy');
  const strategyText = (value: unknown) => (typeof value === 'string' ? value : null);
  const strategyBefore = strategyEntry?.beforeAvailable ? strategyText(strategyEntry.before) : null;
  const strategy = strategyText(strategyEntry?.after) ?? strategyBefore;
  const ids: ChangeFields['ids'] = [];
  const fields: ChangeField[] = [];
  let sawKeywords = false;
  for (const entry of diff) {
    if (budget?.used.has(entry.field)) {
      if (entry.field === budget.field.key) fields.push(budget.field);
      continue;
    }
    if (isLocator({ field: entry.field, context }) && typeof entry.after === 'string' && !entry.beforeAvailable) {
      ids.push({ label: locatorLabel(entry.field, context.platform), value: entry.after });
      continue;
    }
    if (entry.field === 'budgetValue' && typeof entry.after === 'number' && diff.some(({ field, after }) => field === 'budgetValueType' && after === 'ABSOLUTE')) {
      fields.push({ kind: 'value', key: entry.field, label: 'Budget value', before: null, after: formatMoney(entry.after, context.currency), beforeUnknown: !context.creates });
      continue;
    }
    const keywords = keywordsField({ entry, context });
    if (keywords) {
      sawKeywords = true;
      fields.push(keywords);
      continue;
    }
    // Only when the old strategy is known to be another one: an edit that keeps it can send it with no value before.
    const old = entry.field === 'bidAmount' && !context.creates && strategyBefore !== null && entry.beforeAvailable && !isEmpty(entry.before) ? amountLabel({ strategy: strategyBefore, context }) : null;
    const label = labelOf({ field: entry.field, context, strategy });
    if (old && old !== label) {
      // The amount of the old strategy is not the same thing as the new one's: a target CPA does not become a click limit.
      fields.push(valueField({ entry: { ...entry, after: null }, label: old, context }));
      if (!isEmpty(entry.after)) fields.push({ ...valueField({ entry: { ...entry, before: null }, label, context }), key: `${entry.field}:new` });
      continue;
    }
    const isList = Array.isArray(entry.after) || Array.isArray(entry.before);
    fields.push(isList ? listField({ entry, label, context }) : valueField({ entry, label, context }));
  }
  // `negative` says which kind of keyword the list adds, and the list's own label says it already.
  const shown = sawKeywords ? fields.filter(({ key }) => key !== 'negative') : fields;
  return { fields: context.creates ? [...shown].sort((a, b) => createRank(a.key) - createRank(b.key)) : shown, ids };
}

/** A list in a few words, for a change folded to one line: "2 added, 1 removed", or its entries when they are few. */
function itemsSummary(items: { status: ItemStatus; text: string; detail?: string }[]): string {
  const count = (status: ItemStatus) => items.filter((item) => item.status === status).length;
  if (items.length === 0) return 'None';
  if (items.length <= 2 && count('removed') === 0) return items.map(entryText).join(', ');
  const parts = [count('added') > 0 && `${count('added')} added`, count('removed') > 0 && `${count('removed')} removed`].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : String(items.length);
}

/** One field on one line, for a folded change. */
export function fieldSummary(field: ChangeField): string {
  if (field.kind === 'value') return `${field.label}: ${field.before !== null ? `${field.before} → ` : ''}${field.after}`;
  const items = field.kind === 'keywords' ? field.items.map((item) => ({ status: item.status, text: keywordSyntax(item) })) : field.items;
  const unknown = field.kind === 'list' && field.beforeUnknown && items.length === 0 ? ', before: unknown' : '';
  return `${field.label}: ${itemsSummary(items)}${unknown}`;
}
