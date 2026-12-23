import type { CheckKey, DetectedFinding } from './types';

const PRICE_CHECKS = new Set<CheckKey>(['cpc-blowout', 'cpc-drift']);

/** The campaigns with an open CPC problem among `findings`: the live ones before a run, then those found earlier in it. */
export function pricedOutCampaignIds(
  findings: Array<Pick<DetectedFinding, 'checkKey' | 'scope'> & { strength?: DetectedFinding['strength'] }>,
): string[] {
  return [
    ...new Set(
      findings.flatMap((finding) =>
        PRICE_CHECKS.has(finding.checkKey) && finding.strength !== 'hold' && finding.scope.campaignId ? [finding.scope.campaignId] : [],
      ),
    ),
  ];
}
