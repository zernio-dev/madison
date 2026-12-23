import type { AuditSourceEconomics, SearchTermRow } from '../types';
import { isAiMaxSource, spendOf } from './aggregate-search-terms';

export interface CampaignEconomicsBySource {
  campaignId: string;
  campaignName: string | null;
  keyword: AuditSourceEconomics;
  aiMax: AuditSourceEconomics;
  /** AI Max spend over the campaign's search-term spend; null when nothing was spent. */
  aiShare: number | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function emptyEconomics(): AuditSourceEconomics {
  return { items: 0, impressions: 0, clicks: 0, spend: 0, conversions: 0, cpa: null, cpc: null, zeroConversionSpend: 0 };
}

function add(economics: AuditSourceEconomics, row: SearchTermRow): void {
  const spend = spendOf(row);
  economics.items += 1;
  economics.impressions += row.impressions;
  economics.clicks += row.clicks;
  economics.spend += spend;
  economics.conversions += row.conversions;
  if (row.conversions === 0) economics.zeroConversionSpend += spend;
}

export function finishEconomics(economics: AuditSourceEconomics): AuditSourceEconomics {
  return {
    ...economics,
    spend: round2(economics.spend),
    conversions: round2(economics.conversions),
    zeroConversionSpend: round2(economics.zeroConversionSpend),
    cpa: economics.conversions > 0 ? round2(economics.spend / economics.conversions) : null,
    cpc: economics.clicks > 0 ? round2(economics.spend / economics.clicks) : null,
  };
}

/** Each campaign's search-term economics split between its own keywords and AI Max, from the raw (not aggregated) report rows. */
export function campaignEconomicsBySource(rows: SearchTermRow[]): CampaignEconomicsBySource[] {
  const byCampaign = new Map<string, { campaignName: string | null; keyword: AuditSourceEconomics; aiMax: AuditSourceEconomics }>();
  for (const row of rows) {
    if (!row.campaignId) continue;
    const entry = byCampaign.get(row.campaignId) ?? { campaignName: row.campaignName, keyword: emptyEconomics(), aiMax: emptyEconomics() };
    add(isAiMaxSource(row.matchSource) ? entry.aiMax : entry.keyword, row);
    byCampaign.set(row.campaignId, entry);
  }
  return [...byCampaign].map(([campaignId, entry]) => {
    const keyword = finishEconomics(entry.keyword);
    const aiMax = finishEconomics(entry.aiMax);
    const total = keyword.spend + aiMax.spend;
    return { campaignId, campaignName: entry.campaignName, keyword, aiMax, aiShare: total > 0 ? round2(aiMax.spend / total) : null };
  });
}
