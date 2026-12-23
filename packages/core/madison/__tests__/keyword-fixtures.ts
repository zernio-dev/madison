import type { AiMaxCombinationRow, AiMaxSettings, KeywordRow, SearchTermRow } from '../types';

export function searchTerm(overrides: Partial<SearchTermRow> = {}): SearchTermRow {
  return {
    searchTerm: 'city bike',
    status: 'NONE',
    matchType: 'BROAD',
    matchSource: 'ADVERTISER_PROVIDED_KEYWORD',
    campaignId: 'c1',
    campaignName: 'Generic',
    adGroupId: 'g1',
    adGroupName: 'City bikes',
    impressions: 100,
    clicks: 10,
    costMicros: 30_000_000,
    conversions: 1,
    ...overrides,
  };
}

export function keyword(overrides: Partial<KeywordRow> = {}): KeywordRow {
  return {
    criterionId: 'k1',
    text: 'city bike',
    matchType: 'PHRASE',
    status: 'ENABLED',
    qualityScore: 7,
    campaignId: 'c1',
    campaignName: 'Generic',
    adGroupId: 'g1',
    adGroupName: 'City bikes',
    impressions: 500,
    clicks: 40,
    costMicros: 120_000_000,
    conversions: 3,
    ...overrides,
  };
}

export function aiMaxSettings(overrides: Partial<AiMaxSettings> = {}): AiMaxSettings {
  return {
    campaigns: [{ campaignId: 'c1', campaignName: 'Generic', aiMaxEnabled: true, textCustomization: true, finalUrlExpansion: false }],
    adGroups: [{ adGroupId: 'g1', adGroupName: 'City bikes', campaignId: 'c1', searchTermMatchingDisabled: false }],
    ...overrides,
  };
}

export function combination(overrides: Partial<AiMaxCombinationRow> = {}): AiMaxCombinationRow {
  return {
    searchTerm: 'bike shop jobs',
    headline: 'Cargo Bikes, Free Delivery',
    landingPage: 'https://go.example.com/cargo-bikes/?utm_group=cargo{ignore}&utm_source=google',
    campaignId: 'c1',
    adGroupId: 'g1',
    impressions: 50,
    clicks: 8,
    conversions: 0,
    ...overrides,
  };
}
