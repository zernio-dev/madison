import {
  copyPlatformOf,
  ctaLabel,
  kindSpec,
  KIND_ORDER,
  type AdCopyModel,
  type CopyGroup,
  type CopyKind,
  type CopyLine,
  type CopyPlatform,
  type CopyPreview,
} from './ad-copy';

/** The fence language Madison writes ad copy in: ```ad-copy with one JSON object (`parseAdCopyBlock`). */
export const AD_COPY_LANGUAGE = 'ad-copy';

/** A group name as Madison writes it, per network. Singular and plural read the same, so "headline" and "headlines" are one group. */
const GROUP_NAMES: Record<CopyPlatform, Record<string, CopyKind>> = {
  google: {
    headline: 'headline',
    headlines: 'headline',
    description: 'description',
    descriptions: 'description',
    path: 'path',
    paths: 'path',
    display_path: 'path',
    display_paths: 'path',
    long_headline: 'longHeadline',
    long_headlines: 'longHeadline',
    business_name: 'businessName',
  },
  meta: {
    primary_text: 'primaryText',
    primary_texts: 'primaryText',
    body: 'primaryText',
    bodies: 'primaryText',
    headline: 'metaHeadline',
    headlines: 'metaHeadline',
    description: 'metaDescription',
    descriptions: 'metaDescription',
    cta: 'cta',
    call_to_action: 'cta',
  },
};

interface FormatSpec {
  preview: CopyPreview;
  limits?: Partial<Record<CopyKind, number>>;
  /** Only a search ad has display paths and pins. */ search?: boolean;
}

/**
 * The ad types a block may name, per network, with the preview they get and the limits that differ from the search
 * ad's (Zernio's create schemas: a Demand Gen headline takes 40). Without a format, Google copy is a search ad and
 * Meta copy a feed ad.
 */
const FORMATS: Record<CopyPlatform, Record<string, FormatSpec>> = {
  google: {
    search: { preview: 'search', search: true },
    display: { preview: null },
    pmax: { preview: null },
    demand_gen: { preview: null, limits: { headline: 40 } },
  },
  // The ad networks' published limits: Instagram Reels shows 44 characters of primary text.
  meta: {
    feed: { preview: 'feed' },
    stories: { preview: null },
    reels: { preview: null, limits: { primaryText: 44 } },
  },
};
const DEFAULT_FORMAT: Record<CopyPlatform, string> = { google: 'search', meta: 'feed' };

/** The most positions Google pins a headline (1 to 3) or a description (1 to 2) to. */
const PIN_POSITIONS: Partial<Record<CopyKind, number>> = { headline: 3, description: 2 };

export type AdCopyBlockResult = { ok: true; model: AdCopyModel; title: string | null } | { ok: false; reason: string };

const keyOf = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
/** A table entry by name, never a built-in key of the object ("constructor", "__proto__"). */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readLine({
  raw,
  kind,
  platform,
  pins,
}: {
  raw: unknown;
  kind: CopyKind;
  platform: CopyPlatform;
  pins: boolean;
}): CopyLine | { error: string } {
  const item = typeof raw === 'string' ? { text: raw } : raw;
  if (!isRecord(item) || typeof item.text !== 'string') return { error: 'a line has no text' };
  if (!item.text.trim()) return { error: 'a line is empty' };
  // Google takes no line break in an asset; Meta primary text may have them.
  if (platform === 'google' && /[\r\n]/.test(item.text))
    return { error: `"${item.text.split(/[\r\n]/)[0]}" has a line break, which Google refuses` };
  return readFields(item as { text: string; pin?: unknown; note?: unknown }, kind, pins);
}

function readFields(raw: { text: string; pin?: unknown; note?: unknown }, kind: CopyKind, pins: boolean): CopyLine | { error: string } {
  const pin = raw.pin ?? null;
  const most = pins ? PIN_POSITIONS[kind] : undefined;
  if (pin !== null && !(most && typeof pin === 'number' && Number.isInteger(pin) && pin >= 1 && pin <= most)) {
    return { error: `the pin on "${raw.text}" is not a position this group takes` };
  }
  const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : undefined;
  return { text: kind === 'cta' ? ctaLabel(raw.text) : raw.text, pin: pin as number | null, status: 'kept', ...(note ? { note } : {}) };
}

/**
 * Reads a ```ad-copy block:
 * `{ "platform": "google" | "meta", "format"?: "search" | "display" | "pmax" | "demand_gen" | "feed" | "stories" | "reels",
 *    "title"?: string, "finalUrl"?: string,
 *    "groups": [{ "type": "headlines", "lines": ["text", { "text": "...", "pin": 1, "note": "the job" }] }] }`.
 * A block it cannot read whole is refused with the reason, so the chat shows the text as written instead of half an ad.
 */
export function parseAdCopyBlock(source: string): AdCopyBlockResult {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  if (!isRecord(data)) return { ok: false, reason: 'not a JSON object' };
  const platform = typeof data.platform === 'string' ? copyPlatformOf(data.platform) : null;
  if (!platform) return { ok: false, reason: 'no platform this view knows (google or meta)' };
  const formatName =
    data.format === undefined || data.format === null
      ? DEFAULT_FORMAT[platform]
      : typeof data.format === 'string'
        ? keyOf(data.format)
        : '';
  const format = own(FORMATS[platform], formatName);
  if (!format) return { ok: false, reason: `"${String(data.format)}" is not a ${platform} format` };
  if (!Array.isArray(data.groups) || data.groups.length === 0) return { ok: false, reason: 'no groups' };

  const byKind = new Map<CopyKind, CopyGroup>();
  for (const raw of data.groups) {
    if (!isRecord(raw)) return { ok: false, reason: 'a group is not an object' };
    const name = typeof raw.type === 'string' ? raw.type : '';
    const kind = own(GROUP_NAMES[platform], keyOf(name));
    if (!kind) return { ok: false, reason: `"${name}" is not a ${platform} group` };
    if (kind === 'path' && platform === 'google' && !format.search) return { ok: false, reason: `a ${formatName} ad has no display paths` };
    const rawLines = typeof raw.lines === 'string' ? [raw.lines] : raw.lines;
    if (!Array.isArray(rawLines) || rawLines.length === 0) return { ok: false, reason: `"${name}" has no lines` };
    const limit = format.limits?.[kind];
    const group = byKind.get(kind) ?? { kind, ...kindSpec(kind), ...(limit ? { limit } : {}), lines: [] };
    for (const item of rawLines) {
      const line = readLine({ raw: item, kind, platform, pins: platform === 'google' && !!format.search });
      if ('error' in line) return { ok: false, reason: line.error };
      group.lines.push(line);
    }
    byKind.set(kind, group);
  }
  byKind.get('path')?.lines.forEach((line, index) => {
    line.label = `Path ${index + 1}`;
  });

  const groups = KIND_ORDER[platform].flatMap((kind) => byKind.get(kind) ?? []);
  const finalUrl = typeof data.finalUrl === 'string' && /^https?:\/\//.test(data.finalUrl) ? data.finalUrl : null;
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null;
  return { ok: true, model: { platform, groups, finalUrl, preview: format.preview }, title };
}
