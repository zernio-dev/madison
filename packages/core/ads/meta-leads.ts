/**
 * Leads in a Meta `actions` map (`{ link_click: 12, lead: 3, ... }`). Meta has no single "leads" column: it reports one
 * lead under several action types, by where it came from (an instant form on Facebook, a pixel on the site, the generic
 * event). So the keys come in tiers, most-aggregated first, and the first tier with a count is the count.
 */

/** The map Meta answers, with a count as a number or a string. */
export type ActionsMap = Readonly<Record<string, number | string>> | undefined | null;

/** Lead tiers, most-aggregated first. Each tier is summed, so it lists keys that do not count the same lead twice. */
export type LeadTiers = ReadonlyArray<ReadonlyArray<string>>;

/** Meta's standard lead keys, for an account whose settings name no `leadActions`. */
export const META_LEAD_TIERS: LeadTiers = [
  // Meta's own deduplicated "Leads" event: when present it already holds the on-Facebook and the site's leads.
  ['lead'],
  // The instant-form leads and the pixel's leads, summed only when `lead` is absent.
  ['onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'],
  // Older component keys, as a last resort.
  ['onsite_conversion.lead', 'leadgen.other', 'leadgen_grouped'],
];

/** A count from the map: 0 when it is absent or not a number. */
function read(actions: ActionsMap, key: string): number {
  const value = actions?.[key];
  const count = typeof value === 'string' ? Number(value) : value;
  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
}

/** The leads of `actions`: the sum of the first tier that has a positive sum, else 0. */
export function sumLeads(actions: ActionsMap, tiers: LeadTiers = META_LEAD_TIERS): number {
  for (const tier of tiers) {
    const total = tier.reduce((sum, key) => sum + read(actions, key), 0);
    if (total > 0) return total;
  }
  return 0;
}
