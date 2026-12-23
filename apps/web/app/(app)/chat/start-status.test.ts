import { describe, expect, it } from 'vitest';
import type { StagedAdChange } from './ad-change-tree';
import { changeSummaryLine } from './ChangeLine';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { startStatusOf } from './start-status';

const start = (change: Partial<StagedAdChange>) => {
  const field = startStatusOf({ ...DEMO_AD_CHANGES.searchAd, diff: [], ...change });
  return field?.kind === 'value' ? field.after : null;
};
const set = (field: string, after: unknown) => ({ field, before: null, after, beforeAvailable: false });
const request = (operation: string) =>
  ({ type: 'operation', level: 'other', request: { operation, method: 'POST', path: '' } }) satisfies Partial<StagedAdChange>;

// The names of the networks as Zernio writes them, on a change and on a connection.
const LIVE =
  'facebook instagram meta metaads google googleads tiktok tiktokads linkedin linkedinads pinterest pinterestads twitter x xads openai openaiads reddit redditads microsoft microsoftads snapchat snapchatads amazon amazonads applovin applovinads'.split(
    ' ',
  );

describe('startStatusOf', () => {
  it.each(LIVE)('a new ad, a boost and a message ad on %s start active; a campaign and an ad set start paused', (platform) => {
    expect(start({ platform })).toBe('Active');
    for (const operation of ['boostPost', 'createAdAccountBoost', 'createMessagingAd', 'createCtwaAd', 'createCallAd'])
      expect(start({ platform, ...request(operation) }), operation).toBe('Active');
    expect(start({ platform, type: 'campaign_create', level: 'campaign' })).toBe('Paused');
    expect(start({ platform, type: 'ad_set_create', level: 'ad_group' })).toBe('Paused');
  });

  it('an ad that its network always makes paused', () => {
    expect(start({ platform: 'tradedesk' })).toBe('Paused');
    for (const diff of [
      [set('campaignType', 'pmax')],
      [set('campaignType', 'demand_gen')],
      [set('adSetId', '1'), set('demandGen.headlines', ['A'])],
      [set('assetGroup.name', 'A')],
    ])
      expect(start({ platform: 'google', diff })).toBe('Paused');
    expect(start({ platform: 'google', diff: [set('campaignType', 'search')] })).toBe('Active');
  });

  it('never says paused of a network that is not known', () => {
    expect(start({ platform: 'taboola' })).toBe('Not set, it can go live');
  });

  it('a copy and an asset group start paused', () => {
    for (const operation of ['duplicateAd', 'createAdSetCopy', 'createCampaignCopy', 'createGoogleAssetGroup'])
      expect(start(request(operation)), operation).toBe('Paused');
  });

  it('says nothing for a change that names the status, that was not read, or that makes nothing that runs', () => {
    expect(start({ diff: [set('status', 'PAUSED')] })).toBeNull();
    expect(start({ diff: [set('adStatus', 'PAUSED')] })).toBeNull();
    expect(start({ ...request('duplicateAdSet'), diff: [set('statusOption', 'ACTIVE')] })).toBeNull();
    expect(start({ unread: true })).toBeNull();
    expect(start(request('createAdAccountLabel'))).toBeNull();
    expect(startStatusOf(DEMO_AD_CHANGES.budget)).toBeNull();
    // The status of its campaign is not the one of the ad.
    expect(start({ diff: [set('campaignStatus', 'PAUSED')] })).toBe('Active');
  });

  it('is in the line of the confirm dialog, also when the change has more values', () => {
    expect(changeSummaryLine(DEMO_AD_CHANGES.searchAd)).toContain('Status: Active');
    expect(changeSummaryLine(DEMO_AD_CHANGES.adSetCreate)).toContain('Status: Paused');
    const boost = {
      ...DEMO_AD_CHANGES.searchAd,
      targetName: null,
      ...request('boostPost'),
      diff: [set('postId', '1'), set('goal', 'traffic')],
    };
    expect(changeSummaryLine(boost)).toContain('Status: Active');
    expect(
      changeSummaryLine({ ...boost, ...request('duplicateAd'), diff: [set('goal', 'traffic'), set('statusOption', 'ACTIVE')] }),
    ).toMatch(/Active/);
  });
});
