import { getDb } from '@madison/core/db';
import { countAuditItems, listAuditItems } from '../repositories/keyword-audits.repository';
import { describeSearchIntent } from '../describe-search-intent';
import type { MadisonKeywordItemsQuery } from '../schemas';
import type { KeywordAuditItem, KeywordAuditItemRow, KeywordItemsPage } from '../types';

const round2 = (value: number) => Math.round(value * 100) / 100;

export function toKeywordAuditItem(row: KeywordAuditItemRow): KeywordAuditItem {
  const spend = round2(row.costMicros / 1_000_000);
  return {
    id: row.id,
    kind: row.kind,
    campaignId: row.campaignId,
    campaignName: row.campaignName,
    adGroupId: row.adGroupId,
    adGroupName: row.adGroupName,
    text: row.text,
    matchType: row.matchType,
    matchSource: row.matchSource,
    criterionId: row.criterionId,
    qualityScore: row.qualityScore,
    keywordStatus: row.keywordStatus,
    termStatus: row.termStatus,
    impressions: row.impressions,
    clicks: row.clicks,
    spend,
    cpc: row.clicks > 0 ? round2(spend / row.clicks) : null,
    conversions: round2(row.conversions),
    signals: row.signals,
    negated: row.negated,
    headlines: row.headlines ?? [],
    landingPage: row.landingPage,
    verdict: row.verdict,
    verdictSource: row.verdictSource,
    reason: row.reason,
    lostAmount: row.lostAmount,
    action: row.action,
    intent: describeSearchIntent(row),
  };
}

/** One page of an audit's keywords or search terms, biggest spenders first. */
export async function listKeywordItems({
  limit,
  skip,
  ...filter
}: MadisonKeywordItemsQuery & { workspaceId: string }): Promise<KeywordItemsPage> {
  const db = getDb();
  const [rows, total] = await Promise.all([listAuditItems(db, { ...filter, limit, offset: skip }), countAuditItems(db, filter)]);
  return { items: rows.map(toKeywordAuditItem), total };
}
