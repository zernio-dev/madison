import { describe, expect, it } from 'vitest';
import { madisonConfig } from '../config';
import { classifyKeywords, classifySearchTerms } from '../detectors/classify-audit-items';
import type { SearchIntents } from '../types';
import { keyword, searchTerm } from './keyword-fixtures';

const intents = (confidence: number, intent = 'off-intent'): SearchIntents => new Map([['city bike', { intent, confidence }]]);

describe('classify-audit-items with classifier answers', () => {
  it('trusts a classifier answer at exactly 0.7 confidence and flags the keyword off-brand on it', () => {
    const [classified] = classifyKeywords({ keywords: [keyword()], negatives: [], intents: intents(0.7), config: madisonConfig() });
    expect(classified.intent).toEqual({ intent: 'off-intent', confidence: 0.7 });
    expect(classified.signals).toContain('off-brand');
  });

  it('ignores a classifier answer below 0.7 confidence and falls back to the off-brand words', () => {
    const [classified] = classifyKeywords({ keywords: [keyword()], negatives: [], intents: intents(0.69), config: madisonConfig() });
    expect(classified.intent).toBeNull();
    expect(classified.signals).not.toContain('off-brand');
  });

  it('lets a confident classifier answer that is not off-intent clear a search term the off-brand words would flag', () => {
    const term = searchTerm({ searchTerm: 'free stickers', conversions: 0 });
    const confident: SearchIntents = new Map([['free stickers', { intent: 'competitor', confidence: 0.7 }]]);
    const unsure: SearchIntents = new Map([['free stickers', { intent: 'competitor', confidence: 0.69 }]]);
    const [trusted] = classifySearchTerms({ rows: [term], negatives: [], intents: confident, config: madisonConfig() });
    const [ignored] = classifySearchTerms({ rows: [term], negatives: [], intents: unsure, config: madisonConfig() });
    expect(trusted.intent).toEqual({ intent: 'competitor', confidence: 0.7 });
    expect(trusted.signals).not.toContain('off-brand');
    expect(ignored.intent).toBeNull();
    expect(ignored.signals).toContain('off-brand');
  });
});
