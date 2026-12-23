import type { CheckKey, DetectedFinding, FindingEvidence, Severity } from '../types';

/** One weekly signal per campaign: keyed by the check and the campaign, so a recurring condition updates one finding and one alert. */
export function campaignFinding({
  checkKey,
  campaignId,
  campaignName,
  severity,
  title,
  evidence,
}: {
  checkKey: CheckKey;
  campaignId: string | null;
  campaignName: string | null;
  severity: Severity;
  title: string;
  evidence: FindingEvidence;
}): DetectedFinding {
  return {
    key: `${checkKey}:campaign:${campaignId ?? 'none'}`,
    checkKey,
    lifecycle: 'condition',
    strength: 'open',
    severity,
    title,
    scope: { campaignId: campaignId ?? undefined, campaignName },
    evidence,
    baseline: null,
  };
}

export const round2 = (value: number) => Math.round(value * 100) / 100;

export const sum = <T>(items: T[], of: (item: T) => number) => items.reduce((total, item) => total + of(item), 0);

export const plural = (count: number, noun: string, nouns = `${noun}s`) => `${count} ${count === 1 ? noun : nouns}`;
