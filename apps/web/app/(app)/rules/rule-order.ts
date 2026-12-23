/** The order of ad platforms inside one number: Google, then Meta, then any other, by name. */
const PLATFORM_RANK: Record<string, number> = { google: 0, meta: 1 };

/** The leading number of a name that Zernio's list puts in front: `11 - (Google) Cost per click` is 11. Null when there is none. */
const numberOf = (name: string): number | null => {
  const [, digits] = /^\s*(\d+)\s+[-–]\s+/.exec(name) ?? [];
  return digits === undefined ? null : Number(digits);
};

/** The platform of a name written as `(Google)`, in lower case; null when the name has none. */
const platformOf = (name: string): string | null => {
  const [, tag] = /^\s*(?:\d+\s+[-–]\s+)?\(\s*([A-Za-z ]+?)\s*\)/.exec(name) ?? [];
  return tag === undefined ? null : tag.toLowerCase();
};

const rankOf = (platform: string | null): [number, string] => (platform === null ? [3, ''] : [PLATFORM_RANK[platform] ?? 2, platform]);

/**
 * Rules and checks in their natural order: by the leading number, then by platform. `1 Google, 1 Meta, 2 Google, 2 Meta, … 11 Google`,
 * never `1, 11, 12, 2`. A name with no number comes after the numbered ones, and items that tie keep the order they came in.
 * `platform` is used when the item has its own field for it; else the `(Google)` of the name is.
 */
export function sortRules<T>(items: readonly T[], read: (item: T) => { name: string; platform?: string | null }): T[] {
  const keyed = items.map((item, index) => {
    const { name, platform } = read(item);
    return { item, index, number: numberOf(name), platform: rankOf((platform ?? platformOf(name))?.toLowerCase() ?? null) };
  });
  keyed.sort((a, b) => {
    if (a.number !== b.number) return a.number === null ? 1 : b.number === null ? -1 : a.number - b.number;
    return a.platform[0] - b.platform[0] || a.platform[1].localeCompare(b.platform[1]) || a.index - b.index;
  });
  return keyed.map(({ item }) => item);
}
