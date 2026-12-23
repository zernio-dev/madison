import { describe, expect, it } from 'vitest';
import { offBrandWords } from '../detectors/classify-audit-items';
import { detectOffBrand } from '../detectors/detect-off-brand';
import { context } from './fixtures';
import { keyword, searchTerm } from './keyword-fixtures';

describe('offBrandWords', () => {
  it('matches whole words only, in config order', () => {
    expect(offBrandWords({ text: 'How to get free cat stickers', words: ['stickers', 'free', 'bot'] })).toEqual(['stickers', 'free']);
    expect(offBrandWords({ text: 'freewheel hub', words: ['free'] })).toEqual([]);
    expect(offBrandWords({ text: 'chat-bot help', words: ['bot'] })).toEqual(['bot']);
    // The settings can still have words with a curly apostrophe, or an accent as a sign of its own.
    expect(offBrandWords({ text: 'women’s jobs', words: ['women’s', "women's"] })).toHaveLength(2);
    for (const [text, word] of [
      ['cursos categori\u0301a', 'categor\u00eda'],
      ['cursos categor\u00eda', 'categori\u0301a'],
    ])
      expect(offBrandWords({ text: text!, words: [word!] })).toEqual([word]);
    expect(offBrandWords({ text: 'नौकरी', words: ['नौकर'] })).toEqual([]);
    // An accent is a letter, not the end of a word.
    expect(offBrandWords({ text: 'cafés gratis', words: ['caf', 'gratis'] })).toEqual(['gratis']);
    expect(offBrandWords({ text: 'empleo diseño', words: ['dise', 'diseño'] })).toEqual(['diseño']);
  });
});

describe('detectOffBrand', () => {
  it('opens one finding per campaign over its off-brand keywords and clicked search terms, warn with a keyword or a term over the waste floor', () => {
    const findings = detectOffBrand.detect(
      {
        keywords: [
          keyword({ text: 'bike repair manual', costMicros: 0, clicks: 0, conversions: 0 }),
          keyword({ criterionId: 'k2', text: 'city bike' }),
        ],
        'search-terms': [
          searchTerm({ searchTerm: 'bike shop jobs', matchSource: 'AI_MAX_KEYWORDLESS', costMicros: 5_000_000, conversions: 0 }),
          searchTerm({ searchTerm: 'bike repair manual free', matchSource: 'AI_MAX_BROAD_MATCH', costMicros: 25_000_000, conversions: 0 }),
          searchTerm({ searchTerm: 'city bike pricing' }),
          searchTerm({ searchTerm: 'free stickers', campaignId: 'c2', campaignName: 'Competitor', costMicros: 8_000_000, conversions: 0 }),
          // It converted: a buyer, whatever words the search has.
          searchTerm({ searchTerm: 'free city bike', campaignId: 'c3', costMicros: 90_000_000, conversions: 1 }),
        ],
        negatives: [],
      },
      context(),
    );
    expect(findings.map((finding) => [finding.key, finding.severity, finding.title])).toEqual([
      ['off-brand:campaign:c1', 'warn', 'Generic bids on 1 off-brand keyword and matched 2 off-brand searches'],
      ['off-brand:campaign:c2', 'info', 'Competitor matched 1 off-brand search'],
    ]);
    expect(findings[0].evidence).toEqual({
      keywords: 1,
      terms: 2,
      spend: 30,
      clicks: 20,
      conversions: 0,
      topItems:
        'bike repair manual free (search term: free, repair manual); bike shop jobs (search term: jobs); bike repair manual (keyword: repair manual)',
      days: 28,
    });
  });
  it('leaves out search terms without clicks, already excluded or already negatives', () => {
    const findings = detectOffBrand.detect(
      {
        keywords: [],
        'search-terms': [
          searchTerm({ searchTerm: 'bike shop jobs', clicks: 0 }),
          searchTerm({ searchTerm: 'ebike repair manual', status: 'EXCLUDED' }),
          searchTerm({ searchTerm: 'free stickers' }),
        ],
        negatives: [{ text: 'free', matchType: 'PHRASE', campaignId: null, adGroupId: null }],
      },
      context(),
    );
    expect(findings).toEqual([]);
  });
});
