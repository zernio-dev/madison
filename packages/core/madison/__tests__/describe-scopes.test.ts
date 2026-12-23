import { describe, expect, it } from 'vitest';
import { describeScopes } from '../feed/describe-scopes';
import type { ScopeRow } from '../types';

const row = (overrides: Partial<ScopeRow>): ScopeRow => ({
  campaignId: '111',
  campaignName: 'Bike bags',
  adGroupId: null,
  adGroupName: null,
  ...overrides,
});
const run = (rows: ScopeRow[]) =>
  describeScopes({
    rows,
    campaignNames: new Map([['333', 'Generic']]),
    adSetNames: new Map([['g-synced', 'Rivals - Contoso']]),
  });

describe('describeScopes', () => {
  it('lists each campaign once by name, taking it from the watched campaigns when no finding stores it', () => {
    const { campaigns } = run([
      row({ campaignName: null }),
      row({}),
      row({ campaignId: '333', campaignName: null }),
      row({ campaignId: '999', campaignName: null }),
    ]);
    expect(campaigns).toEqual([
      { id: '111', name: 'Bike bags' },
      { id: '999', name: 'Campaign 999' },
      { id: '333', name: 'Generic' },
    ]);
  });
  it('names an ad group from the finding, then from the synced ad sets, and only then by its id', () => {
    const { adGroups } = run([
      row({ adGroupId: 'g-stored', adGroupName: 'Saddles' }),
      row({ adGroupId: 'g-synced' }),
      row({ campaignId: '333', adGroupId: 'g-unknown' }),
    ]);
    expect(adGroups).toEqual([
      { id: 'g-unknown', name: 'Ad group g-unknown', campaignId: '333' },
      { id: 'g-synced', name: 'Rivals - Contoso', campaignId: '111' },
      { id: 'g-stored', name: 'Saddles', campaignId: '111' },
    ]);
  });
});
