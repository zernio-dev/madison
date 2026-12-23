import { activeCompanyConfig } from './active-workspace';
import type { ChangeOrigin, MadisonConfig } from './types';

/** The `client` of a change that an older version of Madison imported from an export of Google Ads: the stored rows stay. The Changes list offers it under "Made anywhere". */
export const CHANGE_HISTORY_REPORT = 'CHANGE_HISTORY_REPORT';

/** Google Ads clients a person drives. */
export const STAFF_CLIENTS = ['GOOGLE_ADS_WEB_CLIENT', 'GOOGLE_ADS_API', 'GOOGLE_ADS_EDITOR', 'GOOGLE_ADS_MOBILE_APP'];
/** Clients Google drives on its own: auto-applied recommendations, rules, scripts and its internal tooling. */
export const GOOGLE_CLIENTS = ['GOOGLE_ADS_RECOMMENDATIONS', 'GOOGLE_ADS_AUTOMATED_RULE', 'GOOGLE_ADS_SCRIPTS', 'INTERNAL_TOOL', 'OTHER'];
/** How a Google Ads change-history export names Google itself in the user column. */
export const GOOGLE_REPORT_ACTORS = ['Google Ads', 'Recommendations Auto-Apply', 'Automated rule'];
/** The company's own email domains, such as `@example.com`: the `@domain` entries of the workspace's `allowedEmails`. */
export const staffEmailDomains = (): readonly string[] =>
  (activeCompanyConfig().allowedEmails ?? []).filter((entry) => entry.startsWith('@'));
/** The actor a Meta change made by Meta itself (actor id `0`) is stored under. */
export const META_ACTOR = 'Meta';

/** `warn` for a change that moves spend (budget or bidding), `info` for every other one. */
export function classifyChange({
  resourceType,
  changedFields,
  config,
}: {
  resourceType: string | null;
  changedFields: string[];
  config: MadisonConfig;
}): 'info' | 'warn' {
  const touched = [resourceType ?? '', ...changedFields].join(' ').replace(/_/g, '').toLowerCase();
  return config.spendMovingPatterns.some((pattern) => touched.includes(pattern)) ? 'warn' : 'info';
}

/** Actors that are the ad platform itself: Meta's activity log names Meta (actor id `0`) on a change it made on its own. */
export const PLATFORM_ACTORS = [META_ACTOR];

/**
 * Who made a change: a person on staff, or the platform (Google or Meta) on its own. Same rule as `changeOriginSql` in events.repository.ts.
 */
export function changeOrigin({
  actor,
  client,
  automated,
}: {
  actor: string | null;
  client: string | null;
  automated?: boolean;
}): ChangeOrigin {
  if (automated) return 'automation';
  if (client === CHANGE_HISTORY_REPORT) return actor !== null && GOOGLE_REPORT_ACTORS.includes(actor) ? 'platform' : 'staff';
  if (actor !== null && staffEmailDomains().some((domain) => actor.endsWith(domain))) return 'staff';
  if (client !== null && STAFF_CLIENTS.includes(client)) return 'staff';
  if (client !== null && GOOGLE_CLIENTS.includes(client)) return 'platform';
  if (actor !== null && PLATFORM_ACTORS.includes(actor)) return 'platform';
  return actor === null ? 'platform' : 'staff';
}
