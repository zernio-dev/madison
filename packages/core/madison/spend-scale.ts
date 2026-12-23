/**
 * The money limits of the checks are shares of the account's usual daily spend, not fixed amounts. The defaults in config.ts are the
 * amounts for an account that spends `dailySpend` (100) a day; an account that says it spends more or less gets the same shares of
 * its own number. A limit that a company sets by name in its settings is used as written.
 */

/** Daily spend under which the limits stop shrinking: a tiny account must not alert on noise. Count floors (clicks, conversions) never scale. */
const MIN_DAILY_SPEND = 10;

/** The groups of an account's settings that hold money limits. */
const SCALED_GROUPS = ['checks', 'floors', 'keywordAudit'] as const;

/**
 * A money limit is a number whose key names spend (`minSpend`, `spendFloor`, `criticalSpend`, `minHourSpend`, `minTermSpend`, `spend`
 * of `floors`). Prices (`minCpc`), ratios, shares and counts are not spend: a click costs the same in a big account and a small one.
 */
const isSpendKey = (key: string) => /spend/i.test(key);

type Group = Record<string, unknown>;

const isGroup = (value: unknown): value is Group => typeof value === 'object' && value !== null && !Array.isArray(value);

const cents = (amount: number) => Math.round(amount * 100) / 100;

/** The spend limits of `group` times `factor`, and nothing else; null when it has none. */
function scaled(group: Group, factor: number): Group | null {
  const out: Group = {};
  for (const [key, value] of Object.entries(group)) {
    if (isGroup(value)) {
      const inner = scaled(value, factor);
      if (inner) out[key] = inner;
    } else if (typeof value === 'number' && isSpendKey(key)) out[key] = cents(value * factor);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * The money limits of `defaults` for an account that spends `dailySpend` a day, as a settings tree to put under the account's own
 * settings. `defaults` hold the limits for `defaultDailySpend`.
 */
export function spendLimitsFor({
  defaults,
  defaultDailySpend,
  dailySpend,
}: {
  defaults: Group;
  defaultDailySpend: number;
  dailySpend: number;
}): Group {
  const factor = Math.max(dailySpend, MIN_DAILY_SPEND) / defaultDailySpend;
  const limits: Group = {};
  for (const name of SCALED_GROUPS) {
    const group = defaults[name];
    const inner = isGroup(group) ? scaled(group, factor) : null;
    if (inner) limits[name] = inner;
  }
  return limits;
}
