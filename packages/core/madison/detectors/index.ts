import { RULE_CHECK_KEYS, RULE_CHECK_KIND, type MadisonConfig, type RuleCheckKey } from '../config';
import { readRuleFindings, type RuleFindings } from '../rules/read-rule-findings';
import type { CheckKey, Detector, DetectorContext, SourceData, SourceKey, SweepKind } from '../types';
import { detectOffBrand } from './detect-off-brand';
import { detectStatusFlip } from './detect-status-flip';
import { detectUserRules, USER_RULE_CHECK } from './detect-user-rules';

const DETECTORS: Detector[] = [detectStatusFlip, detectUserRules, detectOffBrand];

const checksOf = (kind: SweepKind) => [
  ...new Set([
    ...RULE_CHECK_KEYS.filter((key) => RULE_CHECK_KIND[key] === kind),
    ...DETECTORS.filter((d) => d.kind === kind).map((d) => d.key),
  ]),
];

export const CHECKS_BY_KIND: Record<SweepKind, CheckKey[]> = {
  hourly: checksOf('hourly'),
  daily: checksOf('daily'),
  weekly: checksOf('weekly'),
};

const RULE_CHECK_SOURCES: Record<RuleCheckKey, SourceKey[]> = {
  'cpc-drift': ['rule-checks'],
  'conversion-health': ['rule-checks'],
  frequency: ['rule-checks'],
  'zero-delivery': ['rule-checks'],
  'cpc-blowout': ['rule-checks'],
  'spend-pace': ['rule-checks'],
  'budget-limited': ['rule-checks'],
  'search-term-waste': ['rule-checks'],
  'keyword-waste': ['rule-checks'],
  'term-cpc-outlier': ['rule-checks'],
  'negative-conflict': ['rule-checks', 'negatives'],
};

/** What each check reads: a rule check its rules' alerts, a detector its sources. */
export const CHECK_SOURCES = Object.fromEntries(
  [...CHECKS_BY_KIND.hourly, ...CHECKS_BY_KIND.daily, ...CHECKS_BY_KIND.weekly].map((key) => [
    key,
    [...(RULE_CHECK_SOURCES[key as RuleCheckKey] ?? []), ...(DETECTORS.find((d) => d.key === key)?.needs ?? [])],
  ]),
) as Record<CheckKey, SourceKey[]>;

/** Whether the account runs this check at all. Its `enabledChecks` choose among Madison's own checks; a person's rule is turned off in Zernio. */
export function usesCheck({ check, config }: { check: CheckKey; config: Pick<MadisonConfig, 'ruleChecks' | 'enabledChecks'> }): boolean {
  if (check === USER_RULE_CHECK || config.ruleChecks.some((key) => key === check)) return true;
  return DETECTORS.some((d) => d.key === check) && (!config.enabledChecks || config.enabledChecks.includes(check));
}

/**
 * Runs the account's checks (all of them unless its `enabledChecks` names some) of the kind whose sources all arrived and that are ready at this moment; the rest are reported skipped and resolve nothing.
 */
export function runDetectors({
  kind,
  inputs,
  context,
}: {
  kind: SweepKind;
  inputs: Partial<SourceData>;
  context: DetectorContext;
}): RuleFindings {
  const { findings, ran, skipped, skipReasons } = readRuleFindings({ kind, inputs, context });
  const ruled = new Set<CheckKey>(context.config.ruleChecks);
  for (const detector of DETECTORS) {
    if (detector.kind !== kind || ruled.has(detector.key) || !usesCheck({ check: detector.key, config: context.config })) continue;
    if (detector.needs.some((source) => inputs[source] === undefined) || detector.ready?.(context) === false) {
      skipped.push(detector.key);
      continue;
    }
    findings.push(...detector.detect(inputs, context));
    ran.push(detector.key);
  }
  return { findings, ran, skipped, skipReasons };
}
