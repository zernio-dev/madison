import { plural } from '../detectors/campaign-finding';
import { formatDay, formatMoney, formatNumber, humanizeEnum, matchSourceLabel } from '../format';
import type { FeedFinding } from '../types';

type Described = { headline: string; detail: string };
type Input = Pick<FeedFinding, 'checkKey' | 'key' | 'title' | 'scope' | 'evidence' | 'baseline' | 'severity'>;

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const sentence = (parts: Array<string | null | false>) => parts.filter(Boolean).join(' ');

type Money = (value: number) => string;

const counted = ({ count, noun }: { count: number | null; noun: string }) => (count === null ? `several ${noun}s` : plural(count, noun));

/** The lists a search rule's finding stores carry bare amounts (`road bike (180.00)`, `road bike (40.00/click)`). */
const withMoney = ({ list, money }: { list: string; money: Money }) =>
  list.replace(
    /\((\d+(?:\.\d+)?)(\/click)?\)/g,
    (_, amount: string, perClick?: string) => `(${money(Number(amount))}${perClick ? ' a click' : ''})`,
  );

const BLOCKED_KEYWORD = /^(.*) <- (".*") \((\w+), (ad group|campaign|shared list)\)$/;

/** A blocked keyword is stored as `bike stand <- "stand" (broad, campaign)`, or as its text alone when no negative of the sweep explains it. */
function blockedKeyword(stored: string): string {
  const [, keyword, negative, matchType, level] = BLOCKED_KEYWORD.exec(stored) ?? [];
  return keyword ? `"${keyword}" is blocked by the ${level} negative ${negative} (${matchType})` : `"${stored}"`;
}

/** A rule records at most its first 200 matches: past that the finding counts only those. */
const isMinimum = (evidence: Record<string, unknown>) => evidence.truncated === true;
const MINIMUM_NOTE = 'The rule matched more than it recorded, so these totals are a minimum.';
const atLeast = (evidence: Record<string, unknown>) => (isMinimum(evidence) ? 'at least ' : '');

const LEVEL_NOUNS: Record<string, string> = {
  campaign: 'campaign',
  adset: 'ad set',
  ad: 'ad',
  keyword: 'keyword',
  search_term: 'search term',
};

function describeUserRule({ name, scope, evidence: e }: { name: string; scope: Input['scope']; evidence: Input['evidence'] }): Described {
  const objects = num(e.objects) ?? 1;
  const noun = LEVEL_NOUNS[text(e.level) ?? ''] ?? 'object';
  const where =
    e.level === 'campaign' ? name : `${plural(objects, noun)}${scope.campaignId && e.allInCampaign === true ? ` in ${name}` : ''}`;
  const names = text(e.names);
  return {
    headline: `User rule "${text(e.ruleName) ?? 'without a name'}": open alert on ${where}`,
    detail: sentence([
      "A person on your team made this rule. It is not one of Madison's checks.",
      text(e.changes)
        ? `It can also change ads (${text(e.changes)!
            .split(', ')
            .map((change) => humanizeEnum(change).toLowerCase())
            .join(', ')}).`
        : 'It only sends alerts.',
      e.level !== 'campaign' && names && `Matched: ${names}${objects > names.split('; ').length ? ' and more' : ''}.`,
      text(e.readings) && `Last reading: ${text(e.readings)}.`,
    ]),
  };
}

function campaignOf(finding: Input): string {
  return finding.scope.campaignName ?? (finding.scope.campaignId ? `Campaign ${finding.scope.campaignId}` : 'The account');
}

function describeSpendPace(f: Input, money: Money): Described {
  const e = f.evidence;
  const spent = num(e.spentSoFar);
  const usual = num(e.baselineSoFar);
  const ratio = num(e.ratio);
  const budget = num(e.dailyBudget);
  const byHour = `${String((num(e.hour) ?? 0) + 1).padStart(2, '0')}:00`;
  const slow = ratio !== null && ratio < 1;
  const headline =
    e.overBudget === true
      ? `${campaignOf(f)} has already spent twice its daily budget`
      : `${campaignOf(f)} is spending ${slow ? 'much slower' : 'much faster'} than usual`;
  const spentLine =
    spent === null
      ? null
      : usual === null
        ? `${money(spent)} spent by ${byHour}.`
        : `${money(spent)} spent by ${byHour}, while it usually spends ${money(usual)} by then${ratio === null ? '' : ` (${formatNumber(ratio)}x)`}.`;
  const clicks = num(e.clicksSoFar);
  const cpc = num(e.cpcSoFar);
  const usualCpc = num(e.usualCpc);
  const clicksLine =
    clicks !== null &&
    cpc !== null &&
    `That bought ${clicks} click${clicks === 1 ? '' : 's'} at ${money(cpc)} each${usualCpc === null ? '' : `, against ${money(usualCpc)} usually`}.`;
  return {
    headline,
    detail: sentence([spentLine, clicksLine, budget !== null && `Daily budget ${money(budget)}.`]),
  };
}

function describeCpc(f: Input, money: Money): Described {
  const e = f.evidence;
  const cpc = money(num(e.cpc) ?? 0);
  const usual = num(e.usualCpc);
  const hour = num(e.hour);
  const when =
    f.checkKey === 'cpc-blowout' && hour !== null
      ? `between ${hour}:00 and ${hour}:59`
      : text(e.date)
        ? `on ${formatDay(text(e.date)!)}`
        : 'yesterday';
  if (num(e.clicks) === 0) {
    return {
      headline: `${campaignOf(f)} spent ${money(num(e.spend) ?? 0)} without a click ${hour === null ? `in one hour ${when}` : when}`,
      detail: sentence([num(e.dailyBudget) !== null && `Daily budget ${money(num(e.dailyBudget)!)}.`]),
    };
  }
  return {
    headline: `${campaignOf(f)} paid ${cpc} a click ${when}, ${formatNumber(num(e.ratio) ?? 0)}x its usual`,
    detail: sentence([
      `${money(num(e.spend) ?? 0)} on ${num(e.clicks) ?? 0} click${num(e.clicks) === 1 ? '' : 's'}.`,
      usual !== null && `It usually pays ${money(usual)} a click (last ${f.baseline?.n ?? 28} days).`,
      num(e.dailyBudget) !== null && `Daily budget ${money(num(e.dailyBudget)!)}.`,
    ]),
  };
}

function describeBudgetLimited(f: Input): Described {
  const e = f.evidence;
  const byRank = f.key.endsWith(':rank');
  const budgetLost = num(e.lostToBudget);
  const rankLost = num(e.lostToRank);
  const shown = num(e.searchImpressionShare);
  return {
    headline: byRank
      ? `${campaignOf(f)} is losing impressions to ad rank`
      : e.pricedOut === true
        ? `${campaignOf(f)} runs out of budget on overpriced clicks`
        : `${campaignOf(f)} is losing impressions to its budget`,
    detail: sentence([
      byRank
        ? rankLost !== null && `It misses ${formatNumber(rankLost)}% of the searches it could show on because of ad rank.`
        : budgetLost !== null && `It misses ${formatNumber(budgetLost)}% of the searches it could show on because the budget runs out.`,
      shown !== null && `It shows on ${formatNumber(shown)}% of them (last 7 complete days).`,
      !byRank && e.pricedOut === true && 'Its clicks cost far more than usual, so more budget would buy the same few clicks.',
    ]),
  };
}

function describeStatusFlip({ name, evidence }: { name: string; evidence: Record<string, unknown> }): Described {
  const from = humanizeEnum(text(evidence.from) ?? 'none');
  const to = humanizeEnum(text(evidence.to) ?? 'none');
  const reasons = text(evidence.reasons);
  const previousReasons = text(evidence.previousReasons);
  if (from !== to)
    return { headline: `${name}: status changed from ${from} to ${to}`, detail: reasons ? `Reasons: ${humanizeEnum(reasons)}.` : '' };
  return {
    headline: `${name}: still ${to}, with different reasons`,
    detail: sentence([
      `Reasons now: ${reasons ? humanizeEnum(reasons) : 'none'}.`,
      `Before: ${previousReasons ? humanizeEnum(previousReasons) : 'none'}.`,
    ]),
  };
}

/** `window: 'yesterday'` is the rule's whole-day branch; findings from before it existed carry no window and read as hours. */
function describeZeroDelivery({ name, evidence }: { name: string; evidence: Record<string, unknown> }): Described {
  const expected = num(evidence.expectedImpressions);
  const status = text(evidence.primaryStatus) && `Google status: ${humanizeEnum(text(evidence.primaryStatus)!)}.`;
  if (evidence.window === 'yesterday') {
    return {
      headline: `${name} had no impressions all of yesterday`,
      detail: sentence([
        expected !== null && `It usually gets about ${formatNumber(expected)} impressions on that day of the week.`,
        status,
      ]),
    };
  }
  return {
    headline: `${name} has had no impressions for ${num(evidence.hoursWithoutImpressions) ?? 'several'} hours`,
    detail: sentence([
      expected !== null &&
        `It usually gets about ${formatNumber(expected)} impressions in ${(num(evidence.hoursWithoutImpressions) ?? 0) > 3 ? 'the last 3 hours alone' : 'that time'}.`,
      status,
    ]),
  };
}

/** Headline and detail of one finding, in plain words with account-currency amounts. */
export function describeFinding({ finding, currency }: { finding: Input; currency: string }): Described {
  const described = describeByCheck({ finding, currency });
  const goalChangedAt = text(finding.evidence.goalChangedAt);
  return goalChangedAt
    ? { ...described, detail: sentence([described.detail, `Its conversion goals changed on ${formatDay(goalChangedAt.slice(0, 10))}.`]) }
    : described;
}

function describeByCheck({ finding, currency }: { finding: Input; currency: string }): Described {
  const money = (value: number) => formatMoney({ value, currency });
  const e = finding.evidence;
  const name = campaignOf(finding);
  switch (finding.checkKey) {
    case 'spend-pace':
      return describeSpendPace(finding, money);
    case 'cpc-blowout':
    case 'cpc-drift':
      return describeCpc(finding, money);
    case 'budget-limited':
      return describeBudgetLimited(finding);
    case 'zero-delivery':
      return describeZeroDelivery({ name, evidence: e });
    case 'status-flip':
      return describeStatusFlip({ name, evidence: e });
    case 'conversion-health':
      return {
        headline: `${name} gets clicks but no conversions`,
        detail: sentence([
          `${num(e.clicks) ?? 0} clicks and no conversions${text(e.days) ? ` on ${text(e.days)!.split(', ').map(formatDay).join(' and ')}` : ''}.`,
          finding.baseline && `It usually converts about ${formatNumber(finding.baseline.median)} times a day.`,
        ]),
      };
    case 'frequency':
      return {
        headline: `${name} shows its ads ${formatNumber(num(e.averageFrequency) ?? 0)} times per person a week`,
        detail: sentence([
          num(e.cap) !== null && `More than ${formatNumber(num(e.cap)!)} a week is too often.`,
          num(e.impressions) !== null && `${formatNumber(num(e.impressions)!)} impressions in the last 7 complete days.`,
        ]),
      };
    case 'search-term-waste':
      if (text(e.topTerms)) {
        return {
          headline: `${name} spent ${atLeast(e)}${money(num(e.spend) ?? 0)} on ${counted({ count: num(e.terms), noun: 'search term' })} with no conversions in ${num(e.days) ?? 28} days`,
          detail: sentence([`Biggest: ${withMoney({ list: text(e.topTerms)!, money })}.`, isMinimum(e) && MINIMUM_NOTE]),
        };
      }
      return {
        headline: `"${finding.scope.term ?? 'A search term'}" spent ${money(num(e.spend) ?? 0)} with no conversions`,
        detail: sentence([
          `${num(e.clicks) ?? 0} clicks in the last ${num(e.days) ?? 28} days${finding.scope.campaignName ? ` in ${finding.scope.campaignName}` : ''}.`,
          text(e.matchSource) && `Matched by ${matchSourceLabel(text(e.matchSource)!)}.`,
        ]),
      };
    case 'keyword-waste':
      return {
        headline: `${name} spent ${atLeast(e)}${money(num(e.spend) ?? 0)} on ${counted({ count: num(e.keywords), noun: 'keyword' })} with no conversions in ${num(e.days) ?? 28} days`,
        detail: sentence([
          text(e.topKeywords) && `Biggest: ${withMoney({ list: text(e.topKeywords)!, money })}.`,
          isMinimum(e) && MINIMUM_NOTE,
        ]),
      };
    case 'negative-conflict':
      return {
        headline: `${isMinimum(e) ? 'At least ' : ''}${num(e.keywords) ?? 'Some'} keyword${num(e.keywords) === 1 ? '' : 's'} in ${name} ${num(e.keywords) === 1 ? 'is' : 'are'} blocked by our own negatives`,
        detail: sentence([
          text(e.topKeywords) && `${text(e.topKeywords)!.split('; ').map(blockedKeyword).join('; ')}.`,
          (num(e.conversions) ?? 0) > 0 &&
            `They converted ${formatNumber(num(e.conversions)!)} times in the last ${num(e.days) ?? 28} days, so the block costs real signups.`,
          isMinimum(e) && MINIMUM_NOTE,
        ]),
      };
    case 'off-brand':
      return {
        headline: `${name} ${
          [
            (num(e.keywords) ?? 0) > 0 && `bids on ${num(e.keywords)} off-brand keyword${num(e.keywords) === 1 ? '' : 's'}`,
            (num(e.terms) ?? 0) > 0 && `matched ${num(e.terms)} off-brand search${num(e.terms) === 1 ? '' : 'es'}`,
          ]
            .filter(Boolean)
            .join(' and ') || 'reads off-brand'
        }`,
        detail: sentence([
          text(e.topItems) && `${text(e.topItems)}.`,
          `${money(num(e.spend) ?? 0)} on ${num(e.clicks) ?? 0} clicks in the last ${num(e.days) ?? 28} days.`,
        ]),
      };
    case 'term-cpc-outlier':
      return {
        headline: `${isMinimum(e) ? 'At least ' : ''}${num(e.terms) ?? 'Some'} search term${num(e.terms) === 1 ? '' : 's'} in ${name} cost far more per click than the campaign`,
        detail: sentence([
          text(e.topTerms) && `${withMoney({ list: text(e.topTerms)!, money })}.`,
          num(e.campaignCpc) !== null && `The campaign pays ${money(num(e.campaignCpc)!)} a click.`,
          `${isMinimum(e) ? 'At least ' : ''}${money(num(e.spend) ?? 0)} in the last ${num(e.days) ?? 28} days.`,
          isMinimum(e) && MINIMUM_NOTE,
        ]),
      };
    case 'user-rule':
      return describeUserRule({ name, scope: finding.scope, evidence: e });
    default:
      return { headline: finding.title, detail: '' };
  }
}
