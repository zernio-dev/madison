import { describe, expect, it } from 'vitest';
import { comparisonOf } from './comparison';

describe('comparisonOf', () => {
  it('holds a click price against its usual', () => {
    expect(comparisonOf({ currency: 'EUR', evidence: { cpc: 4.65, usualCpc: 1.5, clicks: 212 } })).toEqual({
      title: 'Cost per click',
      ratio: '3.1x',
      now: { label: 'Now', value: 4.65, text: '€4.65' },
      reference: { label: 'Usual', value: 1.5, text: '€1.50' },
    });
  });

  it('says the times that the check read, where the rounded amounts of a cheap click say another number', () => {
    expect(comparisonOf({ currency: 'EUR', evidence: { cpc: 0.18, usualCpc: 0.05, ratio: 3.6 } })?.ratio).toBe('3.6x');
    expect(comparisonOf({ currency: 'EUR', evidence: { cpc: 0.21, usualCpc: 0.05, ratio: 4.6 } })?.ratio).toBe('4.6x');
    expect(comparisonOf({ currency: 'EUR', evidence: { averageFrequency: 9, cap: 6, ratio: 3 } })?.ratio).toBe('1.5x');
  });

  it('reads the spend of a day before its click price', () => {
    const evidence = { spentSoFar: 412, baselineSoFar: 150, usualCpc: 1.6, cpcSoFar: 4.29 };
    expect(comparisonOf({ currency: 'EUR', evidence })?.title).toBe('Spend so far today');
  });

  it('says nothing of now or today for a problem that is over', () => {
    const spend = { currency: 'EUR', evidence: { spentSoFar: 412, baselineSoFar: 150 }, state: 'resolved' as const };
    const over = comparisonOf(spend);
    expect([over?.title, over?.now.label, over?.reference.label]).toEqual(['Spend that day', 'Then', 'Usual by then']);
    const price = comparisonOf({ currency: 'EUR', evidence: { cpc: 4.65, usualCpc: 1.5 }, state: 'resolved' });
    expect([price?.title, price?.now.label, price?.reference.label]).toEqual(['Cost per click', 'Then', 'Usual']);
    expect(comparisonOf({ ...spend, state: 'open' })?.now.label).toBe('Now');
  });

  it('draws nothing without a number to hold it against', () => {
    expect(comparisonOf({ currency: 'EUR', evidence: { spend: 318, keywords: 7 } })).toBeNull();
    expect(comparisonOf({ currency: 'EUR', evidence: { cpc: 4.65, usualCpc: null } })).toBeNull();
    expect(comparisonOf({ currency: 'EUR', evidence: { cpc: 4.65, usualCpc: 0 } })).toBeNull();
  });
});
