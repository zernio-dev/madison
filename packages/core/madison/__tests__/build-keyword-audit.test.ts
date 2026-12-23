import { describe, expect, it } from 'vitest';
import { buildKeywordAudit, landingPagePath } from '../build-keyword-audit';
import { madisonConfig, type MadisonConfig } from '../config';
import { aiMaxSettings, combination, keyword, searchTerm } from './keyword-fixtures';

const WINDOW = { fromDate: '2026-09-09', toDate: '2026-10-06' };

function build(overrides: Partial<Parameters<typeof buildKeywordAudit>[0]> = {}) {
  const inputs = {
    keywords: [
      keyword(),
      keyword({ criterionId: 'k2', text: 'bike repair manual', costMicros: 0, clicks: 0, impressions: 0, conversions: 0 }),
    ],
    'search-terms': [
      searchTerm(),
      searchTerm({ searchTerm: 'bike shop jobs', matchSource: 'AI_MAX_KEYWORDLESS', costMicros: 130_000_000, clicks: 43, conversions: 0 }),
      searchTerm({
        searchTerm: 'bike shop jobs',
        matchSource: 'ADVERTISER_PROVIDED_KEYWORD',
        adGroupId: 'g2',
        costMicros: 1_000_000,
        clicks: 1,
        conversions: 0,
      }),
      searchTerm({ searchTerm: 'tiny term', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 2_000_000, clicks: 1, conversions: 0 }),
      searchTerm({ searchTerm: 'no clicks', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 0, clicks: 0, conversions: 0 }),
    ],
    negatives: [{ text: 'tiny term', matchType: 'EXACT', campaignId: null, adGroupId: null }],
    'ai-max-settings': aiMaxSettings(),
    'ai-max-combinations': [combination(), combination({ headline: 'Test Ride This Week', clicks: 3 })],
  };
  return buildKeywordAudit({
    customerId: '9',
    sweepId: 's1',
    window,
    keywords: inputs.keywords,
    searchTerms: inputs['search-terms'],
    negatives: inputs.negatives,
    settings: inputs['ai-max-settings'],
    combinations: inputs['ai-max-combinations'],
    intents: new Map(),
    config: madisonConfig(),
    ...overrides,
  });
}
const window = WINDOW;

describe('landingPagePath', () => {
  it('drops the scheme, the tracking query and the {ignore} tail', () => {
    expect(landingPagePath('https://go.example.com/cargo-bikes/?utm_group=cargo{ignore}&utm_source=google')).toBe(
      'go.example.com/cargo-bikes/',
    );
    expect(landingPagePath('https://go.example.com/e-bikes/{ignore}?utm_source=google')).toBe('go.example.com/e-bikes/');
    expect(landingPagePath(null)).toBeNull();
  });
});

describe('buildKeywordAudit', () => {
  it('lists every keyword and the clicked terms over the floor or flagged, with their signals, merged over sources and what AI Max showed', () => {
    const { audit, items } = build();
    const keywords = items.filter((item) => item.kind === 'keyword');
    const terms = items.filter((item) => item.kind === 'search-term');
    expect(keywords.map((item) => [item.text, item.criterionId, item.signals])).toEqual([
      ['city bike', 'k1', []],
      ['bike repair manual', 'k2', ['off-brand']],
    ]);
    expect(terms.map((item) => [item.text, item.matchSource, item.costMicros, item.signals, item.negated])).toEqual([
      ['bike shop jobs', 'AI_MAX_KEYWORDLESS', 131_000_000, ['search-term-waste', 'off-brand'], false],
      ['city bike', 'ADVERTISER_PROVIDED_KEYWORD', 30_000_000, [], false],
    ]);
    expect(terms[0]).toMatchObject({
      clicks: 44,
      headlines: ['Cargo Bikes, Free Delivery', 'Test Ride This Week'],
      landingPage: 'go.example.com/cargo-bikes/',
      termStatus: 'NONE',
    });
    expect(audit).toMatchObject({ customerId: '9', sweepId: 's1', weekEnding: '2026-10-06', fromDate: '2026-09-09', toDate: '2026-10-06' });
  });
  it("leaves every verdict to Madison and flags off-brand by the words without the classifier's answers", () => {
    expect(build().items.every((item) => item.verdict === null && item.verdictSource === null)).toBe(true);
  });
  it("flags off-brand and judges each item from the classifier's sure answers, leaving flagged fitting items and unsure ones to Madison", () => {
    const intents = new Map([
      ['bike shop jobs', { intent: 'off-intent', confidence: 0.94 }],
      ['bike repair manual', { intent: 'competitor', confidence: 0.9 }],
      ['city bike', { intent: 'plan', confidence: 0.5 }],
    ]);
    const byText = new Map(build({ intents }).items.map((item) => [`${item.kind}:${item.text}`, item]));
    expect(byText.get('search-term:bike shop jobs')).toMatchObject({
      signals: ['search-term-waste', 'off-brand'],
      verdict: 'mistake',
      verdictSource: 'classifier',
      lostAmount: 131,
    });
    expect(byText.get('keyword:bike repair manual')).toMatchObject({
      signals: [],
      verdict: 'fine',
      verdictSource: 'classifier',
      lostAmount: null,
    });
    expect(byText.get('keyword:city bike')).toMatchObject({
      verdict: null,
      verdictSource: null,
      intent: 'plan',
      intentConfidence: 0.5,
    });
  });
  it('leaves a fitting item a check flagged to Madison', () => {
    const intents = new Map([['bike shop jobs', { intent: 'automations', confidence: 0.9 }]]);
    expect(build({ intents }).items.find((item) => item.text === 'bike shop jobs')).toMatchObject({
      signals: ['search-term-waste'],
      verdict: null,
      verdictSource: null,
    });
  });
  it('totals the keywords, the terms by source and the flags, and the campaigns with their AI Max settings and economics', () => {
    const { audit } = build();
    expect(audit.totals).toEqual({
      keywords: { enabled: 2, withTraffic: 1, flagged: 1, spend: 120, conversions: 3 },
      searchTerms: {
        audited: 2,
        truncated: 0,
        bySource: {
          ADVERTISER_PROVIDED_KEYWORD: { items: 2, impressions: 200, clicks: 11, spend: 31, conversions: 1 },
          AI_MAX_KEYWORDLESS: { items: 1, impressions: 100, clicks: 43, spend: 130, conversions: 0 },
          AI_MAX_BROAD_MATCH: { items: 2, impressions: 200, clicks: 1, spend: 2, conversions: 0 },
        },
      },
      flagged: { 'off-brand': 2, 'search-term-waste': 1 },
    });
    expect(audit.campaigns).toHaveLength(1);
    expect(audit.campaigns[0]).toMatchObject({
      campaignId: 'c1',
      campaignName: 'Generic',
      aiMaxEnabled: true,
      textCustomization: true,
      finalUrlExpansion: false,
      stmDisabledAdGroups: [],
      keywords: { count: 2, flagged: 1 },
      keyword: { spend: 31, conversions: 1, cpa: 31, clicks: 11 },
      aiMax: { spend: 132, conversions: 0, cpa: null, zeroConversionSpend: 132 },
      aiShare: 0.81,
      landingPages: ['go.example.com/cargo-bikes/'],
    });
  });
  it("flags an overpriced term against its whole campaign's cost per click, AI Max clicks included", () => {
    const searchTerms = [
      searchTerm({ searchTerm: 'road bike', costMicros: 10_000_000, clicks: 10, conversions: 1 }),
      searchTerm({ searchTerm: 'bulk match', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 2_000_000_000, clicks: 200, conversions: 1 }),
      searchTerm({ searchTerm: 'pricey', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 45_000_000, clicks: 1, conversions: 0 }),
      searchTerm({ searchTerm: 'priciest', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 60_000_000, clicks: 1, conversions: 0 }),
    ];
    const outliers = build({ searchTerms })
      .items.filter((item) => item.signals.includes('term-cpc-outlier'))
      .map((item) => item.text);
    expect(outliers).toEqual(['priciest']);
  });
  it('caps the terms by spend and counts the ones left out', () => {
    const many = Array.from({ length: 5 }, (_, index) => searchTerm({ searchTerm: `term ${index}`, costMicros: (index + 1) * 10_000_000 }));
    const { audit, items } = build({
      searchTerms: many,
      keywords: [],
      config: { ...madisonConfig(), keywordAudit: { ...madisonConfig().keywordAudit, maxTerms: 2 } } as unknown as MadisonConfig,
    });
    expect(items.map((item) => item.text)).toEqual(['term 4', 'term 3']);
    expect(audit.totals.searchTerms).toMatchObject({ audited: 2, truncated: 3 });
  });
});
