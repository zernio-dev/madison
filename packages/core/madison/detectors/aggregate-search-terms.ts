import type { SearchTermRow } from '../types';

export const normalizeTerm = (text: string) => text.trim().toLowerCase();

export const isAiMaxSource = (matchSource: string | null) => matchSource?.startsWith('AI_MAX') ?? false;

export const isExcludedStatus = (status: string | null) => status === 'EXCLUDED' || status === 'ADDED_EXCLUDED';

export const spendOf = (row: { costMicros: number }) => row.costMicros / 1_000_000;

export const termKey = ({ campaignId, searchTerm }: { campaignId: string | null; searchTerm: string }) =>
  `${campaignId ?? 'none'}:${normalizeTerm(searchTerm)}`;

/**
 * One row per campaign and term, metrics summed over its ad groups and match sources. `matchSource` is the one that spent
 * the most on it, so a term AI Max and a keyword both matched reads as whichever paid for it.
 */
export function aggregateSearchTerms(rows: SearchTermRow[]): SearchTermRow[] {
  const groups = new Map<string, { row: SearchTermRow; costBySource: Map<string | null, number> }>();
  for (const row of rows) {
    const key = termKey(row);
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { row: { ...row }, costBySource: new Map([[row.matchSource, row.costMicros]]) });
      continue;
    }
    existing.row.impressions += row.impressions;
    existing.row.clicks += row.clicks;
    existing.row.costMicros += row.costMicros;
    existing.row.conversions += row.conversions;
    existing.costBySource.set(row.matchSource, (existing.costBySource.get(row.matchSource) ?? 0) + row.costMicros);
  }
  return [...groups.values()].map(({ row, costBySource }) => ({ ...row, matchSource: dominantSource(costBySource) }));
}

function dominantSource(costBySource: Map<string | null, number>): string | null {
  let best: { source: string | null; cost: number } | null = null;
  for (const [source, cost] of costBySource) {
    if (!best || cost > best.cost || (cost === best.cost && source !== null && best.source === null)) best = { source, cost };
  }
  return best?.source ?? null;
}
