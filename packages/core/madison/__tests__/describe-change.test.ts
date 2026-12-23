import { describe, expect, it } from 'vitest';
import { describeChange } from '../feed/describe-change';

describe('describeChange', () => {
  it('reads micros as whole units and spells out nested fields', () => {
    expect(
      describeChange({
        old: { maximizeConversions: { targetCpaMicros: '25000000' }, status: 'ENABLED' },
        new: { maximizeConversions: { targetCpaMicros: '30500000' }, status: 'PAUSED' },
      }),
    ).toEqual([
      { label: 'maximize conversions target cpa', from: '25', to: '30.5' },
      { label: 'status', from: 'ENABLED', to: 'PAUSED' },
    ]);
  });
  it('shows a created resource as values with nothing before, and a removed one as values with nothing after', () => {
    const fields = { keyword: { matchType: 'BROAD', text: 'tandem' }, negative: true };
    expect(describeChange({ new: fields })).toEqual([
      { label: 'keyword match type', from: null, to: 'BROAD' },
      { label: 'keyword text', from: null, to: 'tandem' },
      { label: 'negative', from: null, to: 'true' },
    ]);
    expect(describeChange({ old: fields }).map((row) => [row.from, row.to])).toEqual([
      ['BROAD', null],
      ['tandem', null],
      ['true', null],
    ]);
  });
  it('gives each list item its own row, so an item holding a comma stays one value', () => {
    expect(
      describeChange({
        old: { status: 'PAUSED', ad: {} },
        new: {
          status: 'PAUSED',
          ad: { responsiveSearchAd: { headlines: [{ text: 'Bikes, Parts and Repairs' }, { text: 'Free Delivery This Week' }] } },
          termExclusions: ['helmets', 'lights'],
        },
      }),
    ).toEqual([
      { label: 'ad responsive search ad headlines 1 text', from: null, to: 'Bikes, Parts and Repairs' },
      { label: 'ad responsive search ad headlines 2 text', from: null, to: 'Free Delivery This Week' },
      { label: 'term exclusions 1', from: null, to: 'helmets' },
      { label: 'term exclusions 2', from: null, to: 'lights' },
    ]);
  });
  it('shows only the list items that differ', () => {
    const headlines = (second: string) => ({
      ad: { responsiveSearchAd: { headlines: [{ text: 'Cargo Bikes in Stock' }, { text: second }] } },
    });
    expect(describeChange({ old: headlines('Test Rides Are Free'), new: headlines('Free Delivery This Week') })).toEqual([
      { label: 'ad responsive search ad headlines 2 text', from: 'Test Rides Are Free', to: 'Free Delivery This Week' },
    ]);
  });
});
