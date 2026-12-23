import type { AdChangeDiffEntry } from '@/components/ads/changes/types';

/** The two ad networks whose copy Madison writes and stages. */
export type CopyPlatform = 'google' | 'meta';

/** One kind of text asset, named as the network names it. */
export type CopyKind =
  | 'headline'
  | 'description'
  | 'path'
  | 'longHeadline'
  | 'businessName'
  | 'primaryText'
  | 'metaHeadline'
  | 'metaDescription'
  | 'cta';

/** Where a line stands in an edit: the same on both sides, new, or gone. A line outside an edit is `kept`. */
export type LineStatus = 'kept' | 'added' | 'removed';

export interface CopyLine {
  text: string;
  /** Google's pinned position (HEADLINE_1 is 1), or null when the line is not pinned. */
  pin: number | null;
  status: LineStatus;
  /** Only on a kept line whose pin moved: the position before the edit. */
  pinBefore?: number | null;
  /** A name for a line whose place says what it is ("Path 1"). */
  label?: string;
  /** What the line is for, as Madison writes it in a chat (the job, the technique). */
  note?: string;
}

export interface CopyGroup {
  kind: CopyKind;
  label: string;
  /** Characters the network allows or shows; null when it sets none (a call to action is picked from a list). */
  limit: number | null;
  /** Google refuses a longer line. Meta takes it and cuts it with "See more", so its limits are soft. */
  hard: boolean;
  lines: CopyLine[];
  /** An edit that could not read the old lines: these are the new ones, and what they replace is not known. */
  beforeUnknown?: boolean;
}

/** The ad layout the preview draws: Google's search ad, Meta's feed ad, or none (an edit, Performance Max, Demand Gen). */
export type CopyPreview = 'search' | 'feed' | null;

export interface AdCopyModel {
  platform: CopyPlatform;
  groups: CopyGroup[];
  /** Null when the copy is not a whole ad of a layout the preview knows: an edit names only the fields it changes. */
  preview: CopyPreview;
  /** The landing page, for the search ad preview's display URL, when the source names one. */
  finalUrl: string | null;
  /** True for an edit: the preview holds only the values the edit sends, and the ad keeps the rest. */
  partial?: boolean;
  /** What a search ad can show under its descriptions. */
  sitelinks?: string[];
  callouts?: string[];
  /** The picture of a feed ad, or that it is a video. */
  media?: AdMedia | null;
}

export type AdMedia = { kind: 'image'; url: string } | { kind: 'video' };

interface KindSpec {
  label: string;
  limit: number | null;
  hard: boolean;
}

// The ad networks' published limits, and for Google Zernio's create schema (headline 30, description 90, path 15,
// long headline 90, business name 25). Meta's are display lengths: primary text 125 (feed), headline 40,
// description 30; longer text is accepted and cut.
const KINDS: Record<CopyKind, KindSpec> = {
  headline: { label: 'Headlines', limit: 30, hard: true },
  description: { label: 'Descriptions', limit: 90, hard: true },
  path: { label: 'Display path', limit: 15, hard: true },
  longHeadline: { label: 'Long headlines', limit: 90, hard: true },
  businessName: { label: 'Business name', limit: 25, hard: true },
  primaryText: { label: 'Primary text', limit: 125, hard: false },
  metaHeadline: { label: 'Headline', limit: 40, hard: false },
  metaDescription: { label: 'Description', limit: 30, hard: false },
  cta: { label: 'Call to action', limit: null, hard: false },
};

/** The order each network shows its assets in. */
export const KIND_ORDER: Record<CopyPlatform, CopyKind[]> = {
  google: ['headline', 'longHeadline', 'description', 'path', 'businessName'],
  meta: ['primaryText', 'metaHeadline', 'metaDescription', 'cta'],
};

export const kindSpec = (kind: CopyKind): KindSpec => KINDS[kind];

const META_PLATFORMS = new Set(['meta', 'metaads', 'facebook', 'instagram']);
const GOOGLE_PLATFORMS = new Set(['google', 'googleads']);

/** The copy network of a platform value, or null for a network this view does not know the limits of. */
export function copyPlatformOf(platform: string): CopyPlatform | null {
  const key = platform.trim().toLowerCase();
  if (GOOGLE_PLATFORMS.has(key)) return 'google';
  if (META_PLATFORMS.has(key)) return 'meta';
  return null;
}

// Google measures ad text after its dynamic tags are resolved. Same rules as Zernio's measureGoogleAdText, which checks the text before it is staged: keyword, location and
// customizer tags count their default text, an IF function its longer branch, a countdown 8 characters.
const COUNTDOWN_RENDERED_LENGTH = 8;
const COUNTDOWN_TAG = /\{(?:GLOBAL_)?COUNTDOWN\([^)}]*\)\}/gi;
const IF_FUNCTION_TAG = /\{=IF\([^,)}]*,([^)}]*)\)(?::([^}]*))?\}/gi;
const DEFAULT_TEXT_TAG = /\{(?:KEYWORD|LOCATION\([^)}]*\)|CUSTOMIZER\.[^:}]+)(?::([^}]*))?\}/gi;

/** How many characters the network counts: Google after its dynamic tags resolve, Meta the text as written. */
export function countedLength({ text, platform }: { text: string; platform: CopyPlatform }): number {
  if (platform !== 'google') return text.length;
  return text
    .replace(COUNTDOWN_TAG, 'x'.repeat(COUNTDOWN_RENDERED_LENGTH))
    .replace(IF_FUNCTION_TAG, (_tag, branch: string, fallback = '') => 'x'.repeat(Math.max(branch.length, fallback.length)))
    .replace(DEFAULT_TEXT_TAG, (_tag, fallback = '') => fallback).length;
}

export type LengthTone = 'ok' | 'over' | 'long';

/** Over a hard limit the network refuses the line (`over`); over a soft one it cuts it (`long`). */
export function lengthTone({ length, group }: { length: number; group: Pick<CopyGroup, 'limit' | 'hard'> }): LengthTone {
  if (group.limit === null || length <= group.limit) return 'ok';
  return group.hard ? 'over' : 'long';
}

const PIN = /^(HEADLINE|DESCRIPTION)_(\d)$/;

function pinOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value !== 'string') return null;
  const match = PIN.exec(value.toUpperCase());
  return match ? Number(match[2]) : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

type RawLine = { text: string; pin: number | null };

const LINE_KEYS = new Set(['text', 'pinnedField', 'pin']);

/**
 * A text asset as Zernio stores it: a string, a list of strings, or a list of `{ text, pinnedField }`. Null when it is not text, and with
 * `strict` also when a line holds a value that a copy line does not show.
 */
export function rawLinesOf(value: unknown, { strict = false }: { strict?: boolean } = {}): RawLine[] | null {
  if (typeof value === 'string') return value.trim() === '' ? [] : [{ text: value, pin: null }];
  if (!Array.isArray(value)) return null;
  const lines: RawLine[] = [];
  for (const item of value) {
    if (typeof item === 'string') lines.push({ text: item, pin: null });
    else if (isRecord(item) && typeof item.text === 'string') {
      const said = item.pinnedField ?? item.pin ?? null;
      const pin = pinOf(said);
      const two = Boolean(item.pinnedField) && Boolean(item.pin);
      if (strict && (two || (said !== null && pin === null) || Object.keys(item).some((key) => !LINE_KEYS.has(key)))) return null;
      lines.push({ text: item.text, pin });
    } else return null;
  }
  return lines;
}

/**
 * The lines of an edit, compared by their text: a line on both sides is kept (with its old pin when the pin moved),
 * a line only after the edit is added, one only before is removed. Kept and added lines keep the new order; removed
 * ones follow them.
 */
export function compareLines({ before, after }: { before: RawLine[]; after: RawLine[] }): CopyLine[] {
  const old = new Map(before.map((line) => [line.text, line]));
  const now = new Set(after.map((line) => line.text));
  const lines: CopyLine[] = after.map((line) => {
    const was = old.get(line.text);
    if (!was) return { ...line, status: 'added' };
    return was.pin === line.pin ? { ...line, status: 'kept' } : { ...line, status: 'kept', pinBefore: was.pin };
  });
  for (const line of before) if (!now.has(line.text)) lines.push({ ...line, status: 'removed' });
  return lines;
}

/** "SIGN_UP" reads "Sign up", as Meta's button says it. */
export function ctaLabel(value: string): string {
  if (!/^[A-Z0-9_]+$/.test(value)) return value;
  const words = value.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// The last key of a diff field, by network. Meta keys sit under `creative.` on an update, under `dynamicCreative.`
// for Advantage+ creative, and at the top on a create; Google's Performance Max and Demand Gen ones under
// `assetGroup.` or `demandGen.`. A Google ad create sends `headline`, `longHeadline`, `body` and the
// `additional...` lists (Zernio's createAdBodySchema), an ad update and an asset group `headlines` and `descriptions`.
const GOOGLE_KEYS: Record<string, CopyKind> = {
  headlines: 'headline',
  headline: 'headline',
  additionalHeadlines: 'headline',
  descriptions: 'description',
  body: 'description',
  additionalDescriptions: 'description',
  path1: 'path',
  path2: 'path',
  longHeadline: 'longHeadline',
  longHeadlines: 'longHeadline',
  businessName: 'businessName',
};
const META_KEYS: Record<string, CopyKind> = {
  body: 'primaryText',
  bodies: 'primaryText',
  headline: 'metaHeadline',
  headlines: 'metaHeadline',
  titles: 'metaHeadline',
  description: 'metaDescription',
  descriptions: 'metaDescription',
  callToAction: 'cta',
};
// A Google create's lines in the order Zernio builds the ad from them: the headline, then the long headline (a
// headline on a search ad), then the extra ones; the body, then the extra descriptions.
const KEY_RANK: Record<string, number> = { headline: 0, body: 0, longHeadline: 1, additionalHeadlines: 2, additionalDescriptions: 1 };
const PATH_LABELS: Record<string, string> = { path1: 'Path 1', path2: 'Path 2' };

// Ad types whose limits differ from the search ad's, by the first key of the diff field (Zernio's create and update
// schemas): a Demand Gen headline takes 40 characters. Performance Max (`assetGroup.`) has the search ad's limits.
const PREFIX_LIMITS: Record<string, Partial<Record<CopyKind, number>>> = { demandGen: { headline: 40 } };

/**
 * The copy kind a diff field holds, or null when the field is not ad copy (a name, a budget, a URL). On a Google
 * search ad create, Zernio makes the long headline one of the 30-character headlines.
 */
function copyKindOfField({
  field,
  platform,
  searchCreate = false,
}: {
  field: string;
  platform: CopyPlatform;
  searchCreate?: boolean;
}): CopyKind | null {
  const key = field.split('.').pop() ?? field;
  if (platform === 'google' && searchCreate && field === 'longHeadline') return 'headline';
  const kind = (platform === 'google' ? GOOGLE_KEYS : META_KEYS)[key];
  return kind ?? null;
}

function emptyGroup(kind: CopyKind, limit?: number): CopyGroup {
  return { kind, ...KINDS[kind], ...(limit ? { limit } : {}), lines: [] };
}

function ordered({ platform, groups }: { platform: CopyPlatform; groups: Map<CopyKind, CopyGroup> }): CopyGroup[] {
  return KIND_ORDER[platform]
    .map((kind) => groups.get(kind))
    .filter((group): group is CopyGroup => group !== undefined && group.lines.length > 0);
}

function firstUrl(value: unknown): string | null {
  if (typeof value === 'string' && /^https?:\/\//.test(value)) return value;
  if (Array.isArray(value)) return value.find((item): item is string => typeof item === 'string' && /^https?:\/\//.test(item)) ?? null;
  return null;
}

// Staged changes whose fields are ad copy: an ad, or a write staged as its request that makes an ad (Meta's messaging,
// click-to-WhatsApp and call ads) or makes or edits a creative or an asset group. Other changes reuse the same keys
// for something else (an audience has a `description`).
const COPY_CHANGE_TYPES = new Set(['ad_create', 'ad_update']);
const COPY_OPERATIONS = new Set([
  'createAdCreative',
  'updateAdCreative',
  'createGoogleAssetGroup',
  'updateGoogleAssetGroup',
  'createMessagingAd',
  'createCtwaAd',
  'createCallAd',
]);

/** Whether a staged change's fields can hold ad copy. */
export function holdsAdCopy({ type, request }: { type: string; request?: { operation: string } | null }): boolean {
  return COPY_CHANGE_TYPES.has(type) || (type === 'operation' && !!request && COPY_OPERATIONS.has(request.operation));
}

// What only a search ad has on a Google create (Zernio's createAdBodySchema): keywords, or a pinned line. Extra
// headlines alone prove nothing: a display ad takes them too.
const KEYWORD_LISTS = ['keywords', 'negativeKeywords'];
const EXTRA_LINES = ['additionalHeadlines', 'additionalDescriptions'];
const hasPin = (value: unknown) => (rawLinesOf(value) ?? []).some(({ pin }) => pin !== null);

/**
 * Whether a Google create makes a search ad. It names its campaign type only when it makes the campaign; an ad for a
 * campaign or ad group that exists is known by what only a search ad has.
 */
function isSearchCreate(valueOf: (field: string) => unknown): boolean {
  const campaignType = valueOf('campaignType');
  if (campaignType) return campaignType === 'search';
  const joins = Boolean(valueOf('existingCampaignId') ?? valueOf('adSetId'));
  return joins && (KEYWORD_LISTS.some((field) => Array.isArray(valueOf(field))) || EXTRA_LINES.some((field) => hasPin(valueOf(field))));
}

const textsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) => (typeof item === 'string' ? [item] : isRecord(item) && typeof item.text === 'string' ? [item.text] : []))
    : [];

const listHolds = (value: unknown) => Array.isArray(value) && value.length > 0;

/** The picture or video a create or an edit names, at the top, under `creative.` or as the first of several (a carousel, Advantage+ creative). */
function mediaOf(valueOf: (field: string) => unknown): AdMedia | null {
  for (const prefix of ['', 'creative.']) {
    if (['video', 'video.url', 'video.id', 'videoUrl', 'videoId'].some((field) => valueOf(`${prefix}${field}`))) return { kind: 'video' };
    const url = firstUrl(valueOf(`${prefix}imageUrl`));
    if (url) return { kind: 'image', url };
  }
  const cards = valueOf('carouselCards');
  const card = Array.isArray(cards) && isRecord(cards[0]) ? cards[0] : {};
  if (card.video || listHolds(valueOf('dynamicCreative.videoUrls'))) return { kind: 'video' };
  const url =
    firstUrl(valueOf('dynamicCreative.imageUrls')) ?? firstUrl(valueOf('placementAssets.defaultImageUrl')) ?? firstUrl(card.imageUrl);
  return url ? { kind: 'image', url } : null;
}

/** The most headlines a Google responsive display ad takes. */
const DISPLAY_HEADLINES = 5;

/** An edit previews as the ad it edits when it sends copy of one: a search ad's headlines or descriptions, a feed ad's text or headline. */
function editPreview({
  platform,
  groups,
  fields,
}: {
  platform: CopyPlatform;
  groups: Map<CopyKind, CopyGroup>;
  fields: Set<string>;
}): CopyPreview {
  if (platform === 'meta') return groups.has('primaryText') || groups.has('metaHeadline') ? 'feed' : null;
  // Performance Max and Demand Gen keep their copy under a prefix or send kinds a search ad has not.
  if ([...fields].some((field) => field.includes('.')) || groups.has('longHeadline') || groups.has('businessName')) return null;
  // A display ad takes `headlines` too, and the change does not say which of the two it edits. Only a search ad has a
  // display path, a pin, or more than five headlines.
  const headlines = groups.get('headline')?.lines ?? [];
  const isSearch =
    groups.has('path') ||
    [...groups.values()].some(({ lines }) => lines.some(({ pin, pinBefore }) => pin !== null || pinBefore != null)) ||
    headlines.filter(({ status }) => status !== 'removed').length > DISPLAY_HEADLINES;
  return isSearch && headlines.length > 0 ? 'search' : null;
}

/**
 * The ad copy inside a staged change's diff, grouped as the network shows it, and the fields it used, so the caller
 * shows the other fields as before. Null when the change holds no copy or its network is not Google or Meta.
 */
export function adCopyFromDiff({
  diff,
  platform: platformValue,
  creates,
  editsAd = false,
}: {
  diff: AdChangeDiffEntry[];
  platform: string;
  creates: boolean;
  /** An edit of one ad, which can be previewed; an edit of an asset group or a creative library entry can not. */
  editsAd?: boolean;
}): { model: AdCopyModel; fields: Set<string> } | null {
  const platform = copyPlatformOf(platformValue);
  if (!platform) return null;
  const groups = new Map<CopyKind, CopyGroup>();
  const fields = new Set<string>();
  let finalUrl: string | null = null;
  const valueOf = (field: string) => diff.find((entry) => entry.field === field)?.after;
  const searchCreate = platform === 'google' && creates && isSearchCreate(valueOf);
  const rank = (entry: AdChangeDiffEntry) => KEY_RANK[entry.field] ?? 3;
  for (const entry of [...diff].sort((a, b) => rank(a) - rank(b))) {
    const prefix = entry.field.includes('.') ? entry.field.split('.')[0] : null;
    const key = entry.field.split('.').pop() ?? entry.field;
    if (key === 'finalUrls' || key === 'finalUrl' || key === 'linkUrl') finalUrl = firstUrl(entry.after) ?? finalUrl;
    const kind = copyKindOfField({ field: entry.field, platform, searchCreate });
    if (!kind) continue;
    const after = rawLinesOf(kind === 'cta' && typeof entry.after === 'string' ? ctaLabel(entry.after) : entry.after, { strict: true });
    if (after === null) continue;
    const compared = !creates && entry.beforeAvailable;
    // A field the read found empty comes as null: nothing was there before.
    const before = !compared
      ? null
      : entry.before === null || entry.before === undefined
        ? []
        : rawLinesOf(kind === 'cta' && typeof entry.before === 'string' ? ctaLabel(entry.before) : entry.before);
    if (compared && before === null) continue;
    const lines = before ? compareLines({ before, after }) : after.map((line): CopyLine => ({ ...line, status: 'kept' }));
    const label = PATH_LABELS[key];
    if (lines.length === 0) continue;
    const group = groups.get(kind) ?? emptyGroup(kind, prefix ? PREFIX_LIMITS[prefix]?.[kind] : undefined);
    if (!creates && !compared) group.beforeUnknown = true;
    group.lines.push(...(label ? lines.map((line) => ({ ...line, label })) : lines));
    groups.set(kind, group);
    fields.add(entry.field);
  }
  // Path 1 before path 2, whatever order the diff listed them in.
  const paths = groups.get('path');
  if (paths) paths.lines.sort((a, b) => (a.label ?? '').localeCompare(b.label ?? ''));
  const result = ordered({ platform, groups });
  const preview: CopyPreview = !creates
    ? editsAd
      ? editPreview({ platform, groups, fields })
      : null
    : platform === 'meta'
      ? 'feed'
      : searchCreate && groups.has('headline')
        ? 'search'
        : null;
  if (result.length === 0) return null;
  const extras = {
    ...(creates ? {} : { partial: true }),
    ...(preview === 'search' ? { sitelinks: textsOf(valueOf('sitelinks')), callouts: textsOf(valueOf('callouts')) } : {}),
    ...(preview === 'feed' ? { media: mediaOf(valueOf) } : {}),
  };
  return { model: { platform, groups: result, finalUrl, preview, ...extras }, fields };
}

/** One ad of a Meta create that makes several at once (`creatives`): its copy, and its other values as a diff of their own. */
export interface CreativeCopy {
  name: string;
  model: AdCopyModel | null;
  rest: AdChangeDiffEntry[];
}

/** The ads a create makes from its `creatives` list, each read as an ad of its own; none when it makes one ad. */
export function creativesFromDiff({ diff, platform }: { diff: AdChangeDiffEntry[]; platform: string }): CreativeCopy[] {
  const list = diff.find((entry) => entry.field === 'creatives')?.after;
  if (!Array.isArray(list) || !list.every(isRecord)) return [];
  return list.map((creative, index) => {
    const own = Object.entries(creative)
      .filter(([, value]) => value !== undefined)
      .map(([field, after]): AdChangeDiffEntry => ({ field, after, before: null, beforeAvailable: false }));
    const copy = adCopyFromDiff({ diff: own.filter(({ after }) => after !== null), platform, creates: true });
    const named = typeof creative.name === 'string' && creative.name.trim() ? creative.name : null;
    const rest = own.filter(({ field, after }) => after === null || !(copy?.fields.has(field) || (field === 'name' && named !== null)));
    return { name: named ?? `Ad ${index + 1}`, model: copy?.model ?? null, rest };
  });
}

/** One line per change to a group of copy, for the one-line summary of a staged change: "Headlines: 2 added, 1 removed". */
export function copyChangeSummary(group: CopyGroup): string {
  const added = group.lines.filter((line) => line.status === 'added').length;
  const removed = group.lines.filter((line) => line.status === 'removed').length;
  const moved = group.lines.filter((line) => line.pinBefore !== undefined).length;
  const parts = [
    added > 0 && `${added} added`,
    removed > 0 && `${removed} removed`,
    moved > 0 && `${moved} pin${moved === 1 ? '' : 's'} moved`,
  ].filter(Boolean);
  if (parts.length > 0) return `${group.label}: ${parts.join(', ')}`;
  const shown = group.lines.filter((line) => line.status !== 'removed');
  return shown.length === 1 ? `${group.label}: ${shown[0].text}` : `${group.label}: ${shown.length}`;
}

/** The lines a network shows: what the edit keeps or adds. */
export const liveLines = (group: CopyGroup): CopyLine[] => group.lines.filter((line) => line.status !== 'removed');

/** Up to three headlines (or `count` lines) in Google's order: pinned ones at their position, the rest in the order given. */
export function searchAdHeadlines(group: CopyGroup | undefined, count = 3): string[] {
  if (!group) return [];
  const lines = liveLines(group);
  const slots: (string | undefined)[] = Array.from({ length: count }, () => undefined);
  for (const line of lines) if (line.pin && line.pin <= count && !slots[line.pin - 1]) slots[line.pin - 1] = line.text;
  // Lines pinned to a taken position rotate in that position; they never fill another one.
  const free = lines.filter((line) => !line.pin || line.pin > count).map((line) => line.text);
  return slots.map((slot) => slot ?? free.shift()).filter((text): text is string => text !== undefined);
}

/** The host of a landing page ("zernio.com"), for the search ad's display URL. */
export function displayHost(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}
