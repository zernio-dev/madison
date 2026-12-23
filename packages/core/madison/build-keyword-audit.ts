import type { MadisonConfig } from './config';
import { isAiMaxSource, normalizeTerm, spendOf, termKey } from './detectors/aggregate-search-terms';
import { campaignEconomicsBySource, finishEconomics } from './detectors/campaign-economics-by-source';
import { classifyKeywords, classifySearchTerms, type ClassifiedKeyword, type ClassifiedSearchTerm } from './detectors/classify-audit-items';
import { judgeAuditItem } from './judge-audit-item';
import type {
  AiMaxCombinationRow,
  AiMaxSettings,
  AuditSourceEconomics,
  CheckKey,
  KeywordAuditCampaign,
  KeywordAuditInsert,
  KeywordAuditItemInsert,
  KeywordAuditTotals,
  KeywordRow,
  NegativeKeyword,
  SearchIntents,
  SearchTermRow,
} from './types';

/** An item takes its audit's workspace and id when `replaceAudit` stores it. */
type KeywordAuditItemDraft = Omit<KeywordAuditItemInsert, 'workspaceId' | 'auditId' | 'id' | 'signals'> & { signals: CheckKey[] };

export interface KeywordAuditDraft {
  audit: Omit<KeywordAuditInsert, 'id'>;
  items: KeywordAuditItemDraft[];
}

const LANDING_PAGES_PER_CAMPAIGN = 5;
const round2 = (value: number) => Math.round(value * 100) / 100;

/** The page AI Max sent the click to, without the tracking query: `go.example.com/cargo-bikes/` not `...?utm_source=...{ignore}`. */
export function landingPagePath(url: string | null): string | null {
  if (!url) return null;
  const cut = url.search(/[?{]/);
  return (cut === -1 ? url : url.slice(0, cut)).replace(/^https?:\/\//, '');
}

interface Shown {
  headlines: Map<string, number>;
  landingPages: Map<string, number>;
}

function shownByTerm(combinations: AiMaxCombinationRow[]): Map<string, Shown> {
  const byTerm = new Map<string, Shown>();
  for (const row of combinations) {
    const key = termKey({ campaignId: row.campaignId, searchTerm: row.searchTerm });
    const shown = byTerm.get(key) ?? { headlines: new Map(), landingPages: new Map() };
    if (row.headline) shown.headlines.set(row.headline, (shown.headlines.get(row.headline) ?? 0) + row.clicks);
    const page = landingPagePath(row.landingPage);
    if (page) shown.landingPages.set(page, (shown.landingPages.get(page) ?? 0) + row.clicks);
    byTerm.set(key, shown);
  }
  return byTerm;
}

function answerOn({ intents, text }: { intents: SearchIntents; text: string }): { intent: string | null; intentConfidence: number | null } {
  const answer = intents.get(normalizeTerm(text));
  return { intent: answer?.intent ?? null, intentConfidence: answer?.confidence ?? null };
}

const topByClicks = (counts: Map<string, number>, limit: number) =>
  [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value]) => value);

function keywordItem({ keyword, spend, signals, intent }: ClassifiedKeyword): KeywordAuditItemDraft {
  return {
    kind: 'keyword',
    campaignId: keyword.campaignId,
    campaignName: keyword.campaignName,
    adGroupId: keyword.adGroupId,
    adGroupName: keyword.adGroupName,
    text: keyword.text,
    matchType: keyword.matchType,
    matchSource: null,
    criterionId: keyword.criterionId,
    qualityScore: keyword.qualityScore,
    keywordStatus: keyword.status,
    termStatus: null,
    impressions: keyword.impressions,
    clicks: keyword.clicks,
    costMicros: keyword.costMicros,
    conversions: keyword.conversions,
    signals,
    negated: false,
    headlines: null,
    landingPage: null,
    ...judgeAuditItem({ intent, signals, spend }),
  };
}

function termItem({
  classified: { term, spend, signals, intent, negated },
  shown,
  maxHeadlines,
}: {
  classified: ClassifiedSearchTerm;
  shown: Shown | undefined;
  maxHeadlines: number;
}): KeywordAuditItemDraft {
  return {
    kind: 'search-term',
    campaignId: term.campaignId ?? 'none',
    campaignName: term.campaignName,
    adGroupId: term.adGroupId,
    adGroupName: term.adGroupName,
    text: term.searchTerm,
    matchType: term.matchType,
    matchSource: term.matchSource,
    criterionId: null,
    qualityScore: null,
    keywordStatus: null,
    termStatus: term.status,
    impressions: term.impressions,
    clicks: term.clicks,
    costMicros: term.costMicros,
    conversions: term.conversions,
    signals,
    negated,
    headlines: shown ? topByClicks(shown.headlines, maxHeadlines) : null,
    landingPage: shown ? (topByClicks(shown.landingPages, 1)[0] ?? null) : null,
    ...judgeAuditItem({ intent, signals, spend }),
  };
}

function sourceTotals(rows: SearchTermRow[]): KeywordAuditTotals['searchTerms']['bySource'] {
  const bySource: KeywordAuditTotals['searchTerms']['bySource'] = {};
  for (const row of rows) {
    const source =
      row.matchSource === 'ADVERTISER_PROVIDED_KEYWORD' || isAiMaxSource(row.matchSource)
        ? (row.matchSource as keyof typeof bySource)
        : 'OTHER';
    const totals = bySource[source] ?? { items: 0, impressions: 0, clicks: 0, spend: 0, conversions: 0 };
    totals.items += 1;
    totals.impressions += row.impressions;
    totals.clicks += row.clicks;
    totals.spend = round2(totals.spend + spendOf(row));
    totals.conversions = round2(totals.conversions + row.conversions);
    bySource[source] = totals;
  }
  return bySource;
}

function flaggedCounts(items: KeywordAuditItemDraft[]): KeywordAuditTotals['flagged'] {
  const flagged: KeywordAuditTotals['flagged'] = {};
  for (const item of items) {
    for (const signal of item.signals) flagged[signal] = (flagged[signal] ?? 0) + 1;
  }
  return flagged;
}

function campaignRows({
  searchTerms,
  keywordItems,
  settings,
  combinations,
}: {
  searchTerms: SearchTermRow[];
  keywordItems: KeywordAuditItemDraft[];
  settings: AiMaxSettings;
  combinations: AiMaxCombinationRow[];
}): KeywordAuditCampaign[] {
  const economics = new Map(campaignEconomicsBySource(searchTerms).map((campaign) => [campaign.campaignId, campaign]));
  const ids = new Set([
    ...economics.keys(),
    ...settings.campaigns.map((campaign) => campaign.campaignId),
    ...keywordItems.map((item) => item.campaignId),
  ]);
  const empty = (): AuditSourceEconomics =>
    finishEconomics({ items: 0, impressions: 0, clicks: 0, spend: 0, conversions: 0, cpa: null, cpc: null, zeroConversionSpend: 0 });
  return [...ids]
    .map((campaignId) => {
      const campaign = economics.get(campaignId);
      const setting = settings.campaigns.find((row) => row.campaignId === campaignId);
      const keywords = keywordItems.filter((item) => item.campaignId === campaignId);
      const pages = new Map<string, number>();
      for (const row of combinations) {
        const page = row.campaignId === campaignId ? landingPagePath(row.landingPage) : null;
        if (page) pages.set(page, (pages.get(page) ?? 0) + row.clicks);
      }
      return {
        campaignId,
        campaignName: campaign?.campaignName ?? setting?.campaignName ?? keywords[0]?.campaignName ?? null,
        aiMaxEnabled: setting?.aiMaxEnabled ?? null,
        textCustomization: setting?.textCustomization ?? null,
        finalUrlExpansion: setting?.finalUrlExpansion ?? null,
        stmDisabledAdGroups: settings.adGroups
          .filter((adGroup) => adGroup.campaignId === campaignId && adGroup.searchTermMatchingDisabled)
          .map((adGroup) => adGroup.adGroupName ?? adGroup.adGroupId),
        keywords: { count: keywords.length, flagged: keywords.filter((item) => item.signals.length > 0).length },
        keyword: campaign?.keyword ?? empty(),
        aiMax: campaign?.aiMax ?? empty(),
        aiShare: campaign?.aiShare ?? null,
        landingPages: topByClicks(pages, LANDING_PAGES_PER_CAMPAIGN),
      };
    })
    .sort((a, b) => b.keyword.spend + b.aiMax.spend - (a.keyword.spend + a.aiMax.spend));
}

/**
 * The scope of one weekly keyword audit: every enabled keyword, the search terms that got clicks and either spent enough or
 * tripped a check, each with the checks that flagged it and the classifier's verdict where it was sure of the intent, plus the campaign
 * economics Madison judges them against.
 */
export function buildKeywordAudit({
  customerId,
  sweepId,
  window,
  keywords,
  searchTerms,
  negatives,
  settings,
  combinations,
  intents,
  config,
}: {
  customerId: string;
  sweepId: string | null;
  window: { fromDate: string; toDate: string };
  keywords: KeywordRow[];
  searchTerms: SearchTermRow[];
  negatives: NegativeKeyword[];
  settings: AiMaxSettings;
  combinations: AiMaxCombinationRow[];
  intents: SearchIntents;
  config: MadisonConfig;
}): KeywordAuditDraft {
  const { minTermSpend, maxTerms, maxKeywords, maxHeadlinesPerTerm } = config.keywordAudit;
  const shown = shownByTerm(combinations);
  const bySpend = (a: { spend: number }, b: { spend: number }) => b.spend - a.spend;

  const keywordItems = classifyKeywords({ keywords, negatives, intents, config }).sort(bySpend).slice(0, maxKeywords).map(keywordItem);
  const candidates = classifySearchTerms({ rows: searchTerms, negatives, intents, config })
    .filter((item) => item.term.clicks > 0 && (item.spend >= minTermSpend || item.signals.length > 0))
    .sort(bySpend);
  const termItems = candidates
    .slice(0, maxTerms)
    .map((classified) => termItem({ classified, shown: shown.get(termKey(classified.term)), maxHeadlines: maxHeadlinesPerTerm }));
  const items = [...keywordItems, ...termItems].map((item) => ({ ...item, ...answerOn({ intents, text: item.text }) }));

  const totals: KeywordAuditTotals = {
    keywords: {
      enabled: keywords.length,
      withTraffic: keywords.filter((keyword) => keyword.impressions > 0).length,
      flagged: keywordItems.filter((item) => item.signals.length > 0).length,
      spend: round2(keywords.reduce((total, keyword) => total + spendOf(keyword), 0)),
      conversions: round2(keywords.reduce((total, keyword) => total + keyword.conversions, 0)),
    },
    searchTerms: { audited: termItems.length, truncated: candidates.length - termItems.length, bySource: sourceTotals(searchTerms) },
    flagged: flaggedCounts(items),
  };
  return {
    audit: {
      workspaceId: config.workspaceId,
      customerId,
      sweepId,
      weekEnding: window.toDate,
      fromDate: window.fromDate,
      toDate: window.toDate,
      totals,
      campaigns: campaignRows({ searchTerms, keywordItems, settings, combinations }),
    },
    items,
  };
}
