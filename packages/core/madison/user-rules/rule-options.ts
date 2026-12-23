import { z } from 'zod';
import type { MadisonPlatform } from '../config';
import {
  ALERT_ONLY_LEVELS,
  CHANGE_TYPES,
  isRankOperator,
  RULE_COMPARED_TO,
  RULE_COMPARISONS,
  RULE_FILTER_FIELDS,
  RULE_FILTER_OPS,
  RULE_OPERATORS,
  type RuleOptions,
} from './contract';

const offered = z.object({ type: z.string().optional(), metric: z.string().optional(), platforms: z.array(z.string()) });

export const catalogSchema = z.object({
  triggers: z.array(z.looseObject({ kind: z.string(), every: z.array(z.string()).optional() })),
  /** `compareTo`: a level that has its own list, such as a keyword, which compares only with its campaign. */
  subjects: z.array(
    z.object({
      each: z.string(),
      platforms: z.array(z.string()),
      metrics: z.array(offered),
      steps: z.array(offered),
      compareTo: z.array(z.string()).optional(),
    }),
  ),
  conditions: z.object({
    windows: z.array(z.string()),
    hourlyWindows: z.object({ windows: z.array(z.string()), each: z.array(z.string()), platforms: z.array(z.string()) }),
    compareTo: z.array(z.string()).default(() => []),
    /** A catalogue without it offers the four comparisons of a value. */
    operators: z.array(z.string()).optional(),
  }),
  /** A catalogue without it offers no filter. */
  filters: z
    .object({
      text: z.object({ fields: z.array(z.string()), operators: z.array(z.string()) }),
      byLevel: z.record(z.string(), z.array(z.string())),
    })
    .optional(),
});

/** How the catalogue names the ad platforms of Madison's accounts. */
const CATALOG_PLATFORMS: Record<MadisonPlatform, string> = { google: 'google', meta: 'facebook' };

/** `<from>_to_<to>_days_ago` and `result:<key>` stand for values a person writes: they are not in the lists of choices. */
const isChoice = (value: string) => !value.includes('<');

/** What the catalogue writes for days a person writes, and for a comparison with any window. */
const CUSTOM_WINDOWS = '<from>_to_<to>_days_ago';
const ANY_WINDOW = '<window>';

/** `campaign` divides a keyword or a search term by its campaign: a level without a list of its own does not have it. */
const CAMPAIGN_BASELINE = 'campaign';

/** The part of Zernio's catalogue a rule on this platform can use: only levels that can send an alert. */
export function ruleOptionsOf({ catalog, platform }: { catalog: z.infer<typeof catalogSchema>; platform: MadisonPlatform }): RuleOptions {
  const here = ({ platforms }: { platforms: string[] }) => platforms.includes(CATALOG_PLATFORMS[platform]);
  const { windows, hourlyWindows, compareTo, operators = [...RULE_COMPARISONS] } = catalog.conditions;
  const text = catalog.filters?.text;
  return {
    every: catalog.triggers.find(({ kind }) => kind === 'ad_rule')?.every ?? [],
    filterOps: RULE_FILTER_OPS.filter((op) => text?.operators.includes(op)),
    levels: catalog.subjects
      .filter((subject) => here(subject) && subject.steps.some((step) => step.type === 'notify.send' && here(step)))
      .map(({ each, metrics, steps, compareTo: own }) => ({
        level: each,
        metrics: metrics.flatMap((entry) => (entry.metric && isChoice(entry.metric) && here(entry) ? [entry.metric] : [])),
        windows: [...windows.filter(isChoice), ...(here(hourlyWindows) && hourlyWindows.each.includes(each) ? hourlyWindows.windows : [])],
        changes: ALERT_ONLY_LEVELS.has(each) ? [] : CHANGE_TYPES.filter((type) => steps.some((step) => step.type === type && here(step))),
        filterFields: RULE_FILTER_FIELDS.filter((field) => text?.fields.includes(field) && catalog.filters?.byLevel[each]?.includes(field)),
        compareTo: RULE_COMPARED_TO.filter((one) => (own ? own.includes(one) : one !== CAMPAIGN_BASELINE && compareTo.includes(one))),
        // Keywords and search terms are not ranked, and keep no days of their own to compare with: only their campaign.
        operators: RULE_OPERATORS.filter((op) => operators.includes(op) && !(ALERT_ONLY_LEVELS.has(each) && isRankOperator(op))),
        customWindows: windows.includes(CUSTOM_WINDOWS),
        compareWindows: !own && compareTo.includes(ANY_WINDOW),
      })),
  };
}
