import type { KeywordRow } from './types';

/**
 * The brands the account's competitor ad groups bid on, plus `known`, each once. An ad group is a competitor's when its name
 * matches `adGroupPattern` (a regular expression with one group around the brand, case ignored); with no pattern only `known` count.
 */
export function findCompetitors({
  keywords,
  known,
  adGroupPattern,
}: {
  keywords: KeywordRow[];
  known: readonly string[];
  adGroupPattern: string | null;
}): string[] {
  const pattern = adGroupPattern ? new RegExp(adGroupPattern, 'i') : null;
  const fromAdGroups = pattern ? keywords.flatMap((keyword) => keyword.adGroupName?.match(pattern)?.[1]?.trim() || []) : [];
  const byLowerName = new Map([...fromAdGroups, ...known].map((name) => [name.toLowerCase(), name]));
  return [...byLowerName.values()];
}
