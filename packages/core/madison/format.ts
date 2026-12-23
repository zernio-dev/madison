export function formatMoney({ value, currency }: { value: number; currency: string }): string {
  const decimals = value >= 1000 || Number.isInteger(value) ? 0 : 2;
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/**
 * An amount of an ad account's money as Rules and its suggestions show it: `12.51 USD`, `1,180 USD`, `0.5 EUR` with up to two
 * decimals, and the account's currency code after it. One form on every line of those pages, whatever the currency.
 */
export function formatAmount({ value, currency }: { value: number; currency: string }): string {
  const number = new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
  return `${number} ${currency}`;
}

/** The same for a limit that a person sets (a rule's condition or bid cap): every decimal it has, `0.125 USD`, so nobody approves a rounded one. */
export function formatExactAmount({ value, currency }: { value: number; currency: string }): string {
  const number = new Intl.NumberFormat('en-GB', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 20 });
  return `${number.format(value)} ${currency}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 }).format(value);
}

/** `NOT_ELIGIBLE` -> `not eligible`, `CAMPAIGN_BUDGET` -> `campaign budget`. */
export function humanizeEnum(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ');
}

/** `SET_TARGET_CPA` -> `Set target CPA`, `AD_GROUP_CRITERION` -> `Ad group criterion`. */
export function sentenceEnum(value: string): string {
  const words = humanizeEnum(value).replace(/\b(api|cpa|roas|roi)\b/g, (acronym) => acronym.toUpperCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `maximizeConversions.targetCpaMicros` -> `maximize conversions target cpa`. */
export function humanizeFieldPath(path: string): string {
  return path
    .replace(/Micros$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\./g, ' ')
    .toLowerCase();
}

export function formatClock({ iso, timeZone }: { iso: string; timeZone: string }): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

/** `withYear` is for lists that reach back past the current year, where `Tue 2 Dec` alone does not say which one. */
export function formatDateTime({ iso, timeZone, withYear = false }: { iso: string; timeZone: string; withYear?: boolean }): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' as const } : {}),
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/**
 * A moment in the clock of the person who looks (`timeZone`), for a row that also has a text about an ad account: such a text says hours
 * and days of the account ("doubled at 09:12"). So the moment names its zone, `Wed 14 Oct, 05:00 GMT-4`, when the clock of one of
 * `accountTimeZones` said another time.
 */
export function formatMoment({
  iso,
  timeZone,
  accountTimeZones,
  withYear,
}: {
  iso: string;
  timeZone: string;
  accountTimeZones: readonly string[];
  withYear?: boolean;
}): string {
  const said = (zone: string) => formatDateTime({ iso, timeZone: zone, withYear: true });
  const here = said(timeZone);
  const moment = formatDateTime({ iso, timeZone, withYear });
  if (accountTimeZones.every((zone) => said(zone) === here)) return moment;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(new Date(iso));
  return `${moment} ${parts.find(({ type }) => type === 'timeZoneName')?.value ?? timeZone}`;
}

export function formatDate({ iso, timeZone }: { iso: string; timeZone: string }): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(iso));
}

/** A calendar day (`2026-10-06`) as `Mon 6 Oct`, with no time zone shift. */
export function formatDay(day: string): string {
  return formatDate({ iso: `${day}T00:00:00Z`, timeZone: 'UTC' });
}

const MATCH_SOURCE_LABELS: Record<string, string> = {
  ADVERTISER_PROVIDED_KEYWORD: 'your keywords',
  AI_MAX_BROAD_MATCH: 'AI Max broad match',
  AI_MAX_KEYWORDLESS: 'AI Max keywordless',
};

/** `AI_MAX_KEYWORDLESS` -> `AI Max keywordless`; an unknown source reads as its words. */
export function matchSourceLabel(matchSource: string): string {
  return MATCH_SOURCE_LABELS[matchSource] ?? humanizeEnum(matchSource);
}

/** A time zone that this runtime knows, as `America/New_York`. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
