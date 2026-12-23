import { isCalendarMetric, isResultMetric, windowDaysBack } from '@madison/core/ad-rules/schemas';
import type { Problem } from '@madison/core/madison';
import { NAMES_SHOWN } from '@madison/core/madison/detectors/detect-user-rules';
import { formatMoney, humanizeEnum } from '@madison/core/madison/format';
import { shiftDate } from '@madison/core/madison/schedule';

import {
  ADDS_UP,
  comparedToLabel,
  comparesWithWindow,
  inSentence,
  levelLabel,
  metricLabel,
  MONEY_METRICS,
  PLURAL_METRICS,
  windowPhrase,
} from './rules/rule-words';

export interface ProblemWords {
  /** What is wrong and on what: starts with the campaign where it is about one. */
  headline: string;
  /** One line with the numbers, for a row. */
  why: string;
  /** All that the check read, for the details. */
  detail: string;
}

interface Reading {
  metric: string;
  window: string;
  value: number;
  /** The reading is what is usual, not what is now. */
  usual: boolean;
  /** What the value is a multiple of; empty for a plain value, null for an alert saved before this was kept. */
  comparedTo: string | null;
  /** The condition held. */
  met: boolean;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
/** Two decimals, as they are saved: a return of 0.02 is not 0. */
const number = (value: number) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(value);
const capital = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/** The saved reading of a rule, `roas 8_to_2_days_ago 0.02; usual spend last_3d 120.46`, each one once; null when a part of it is in another form. */
function readingsOf(saved: string | null, { comparedTo, metReadings }: Problem['evidence']): Reading[] | null {
  const parts = saved?.split('; ').map((part) => /^(usual )?(\S+) (\S+) (-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/.exec(part)) ?? [];
  if (parts.some((part) => part === null)) return null;
  const compared = typeof comparedTo === 'string' ? comparedTo.split('; ') : null;
  const met = typeof metReadings === 'number' ? metReadings : 0;
  const readings = parts.flatMap((part, at) =>
    part
      ? [
          {
            usual: Boolean(part[1]),
            metric: part[2]!,
            window: part[3]!,
            value: Number(part[4]),
            comparedTo: compared && (compared[at] ?? ''),
            met: at < met,
          },
        ]
      : [],
  );
  // Two conditions can read the same number: at least 1 and at most 5.
  const same = (a: Reading, b: Reading) =>
    a.metric === b.metric && a.window === b.window && a.usual === b.usual && a.comparedTo === b.comparedTo && a.value === b.value;
  return readings.filter((reading, at) => readings.findIndex((other) => same(other, reading)) === at);
}

const day = (date: string, parts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat('en-GB', { ...parts, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/**
 * The time of a reading: `on 21 Dec`, `from 14 to 20 Dec`, `in December`. An alert can stay open for days with the reading that it has, so
 * `yesterday` would be another day then. An alert saved before the day was kept has the words of its rule.
 */
function timeWords(window: string, readOn: string | null): string {
  if (readOn === null) return windowPhrase(window);
  // The newest hour that Zernio has can be one of the day before.
  if (window === 'last_complete_hour') return 'in one hour';
  if (window === 'last_3h') return 'in 3 hours';
  if (window === 'today_so_far') return `on ${day(readOn)}`;
  if (window === 'this_month') return `in ${day(readOn, { month: 'long' })}`;
  if (window === 'last_month') return `in ${day(shiftDate(`${readOn.slice(0, 7)}-01`, -1), { month: 'long' })}`;
  const days = windowDaysBack(window);
  if (!days) return windowPhrase(window);
  const [from, to] = [shiftDate(readOn, -days.from), shiftDate(readOn, -days.to)];
  if (from === to) return `on ${day(to)}`;
  return `from ${from.slice(0, 7) === to.slice(0, 7) ? day(from, { day: 'numeric' }) : day(from)} to ${day(to)}`;
}

/**
 * `ROAS was 0.02 on 21 Dec`, `spend was €120.46`, `12 clicks`, `usual CTR was 1.2%`, `spend on 21 Dec was 2.15 × its usual`. `when`: its
 * time, or none.
 */
function valueWords({ metric, value, usual, comparedTo }: Reading, currency: string, readOn: string | null, when = ''): string {
  const isResult = isResultMetric(metric);
  const label = metricLabel(metric.replace(/^result:/, ''));
  const percent = label.endsWith(' %');
  const name = inSentence(percent ? label.slice(0, -2) : label);
  const verb = PLURAL_METRICS.has(metric) ? 'were' : 'was';
  if (comparedTo) {
    const otherTime = comparesWithWindow(comparedTo);
    const multiple = otherTime ? `× its value ${timeWords(comparedTo, readOn)}` : comparedToLabel(comparedTo);
    // Zernio compares what adds up as the average of a day when the other side is a time of its own: 3 days against 7.
    const perDay = otherTime && ADDS_UP.has(metric) ? ' per day' : '';
    return `${name}${perDay}${when} ${isResult ? '' : `${verb} `}${number(value)} ${multiple}`;
  }
  // Zernio does not say what a result of the customer counts in, and an old alert not whether its number is a multiple: the number alone.
  if (comparedTo === null || isResult) return `${usual ? 'usual ' : ''}${name} ${number(value)}${when}`;
  if (PLURAL_METRICS.has(metric) && !usual) return `${number(value)} ${value === 1 ? metric.slice(0, -1) : metric}${when}`;
  const amount = MONEY_METRICS.has(metric) ? formatMoney({ value, currency }) : `${number(value)}${percent ? '%' : ''}`;
  return `${usual ? 'usual ' : ''}${name} ${verb} ${amount}${when}`;
}

/** The alert of a rule that a person made. The rule's own name says what the person looks for; the reading says what it saw. */
function userRuleWords({ scope, evidence, currency }: Problem): ProblemWords {
  const rule = text(evidence.ruleName);
  const objects = typeof evidence.objects === 'number' ? evidence.objects : 1;
  const names = text(evidence.names);
  const campaign = scope.campaignName ?? (scope.campaignId ? `Campaign ${scope.campaignId}` : null);
  const saved = text(evidence.readings);
  const readings = readingsOf(saved, evidence);
  const readOn = text(evidence.readOn);
  const said = (reading: Reading) => valueWords(reading, currency, readOn, ` ${timeWords(reading.window, readOn)}`);

  const onCampaign = evidence.level === 'campaign';
  const inCampaign = !onCampaign && evidence.allInCampaign === true ? campaign : null;
  const things = objects === 1 ? names : `${objects} ${levelLabel(text(evidence.level) ?? '').toLowerCase() || 'objects'}`;
  const ruleName = rule ? `the rule "${rule}"` : 'a rule';

  // The value that is wrong now comes before what is usual, and before a condition on the day of the month.
  const rank = ({ metric, usual, met }: Reading) => Number(usual) + 2 * Number(isCalendarMetric(metric)) + 4 * Number(!met);
  const [first, ...others] = (readings ?? []).toSorted((a, b) => rank(a) - rank(b));
  const shownNames =
    objects > 1 && names ? `${names.replaceAll('; ', ', ')}${objects > NAMES_SHOWN ? ` and ${objects - NAMES_SHOWN} more` : ''}` : null;
  const numbers = others
    .filter(({ metric }) => !isCalendarMetric(metric))
    .map((reading) => capital(reading.window === first?.window ? valueWords(reading, currency, readOn) : said(reading)));
  const changes = text(evidence.changes);
  const headline = first
    ? [onCampaign ? (campaign ?? things) : inCampaign, onCampaign ? null : things, capital(said(first))]
    : onCampaign || !things
      ? [campaign ?? things, `Alert of ${ruleName}`]
      : [inCampaign, `${things} ${objects === 1 ? 'matches' : 'match'} ${ruleName}`];
  return {
    headline: headline.filter(Boolean).join(': '),
    why: [...numbers, first && rule ? `Rule: ${rule}` : null, shownNames].filter(Boolean).join(' · '),
    detail: [
      readings ? readings.map((reading) => `${capital(said(reading))}.`).join(' ') : saved && `Last reading: ${saved.replace(/_/g, ' ')}.`,
      rule && `Rule: ${rule}.`,
      changes &&
        `The rule can also change ads: ${changes
          .split(', ')
          .map((change) => humanizeEnum(change).toLowerCase())
          .join(', ')}.`,
      shownNames && `Matched: ${shownNames}.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/** A problem in the words of the page. The alert of a person's rule has other words for the model, which must know that it is no check of Madison. */
export const problemWords = (problem: Problem): ProblemWords =>
  problem.checkKey === 'user-rule' ? userRuleWords(problem) : { headline: problem.headline, why: problem.detail, detail: problem.detail };
