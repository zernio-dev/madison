import { describe, expect, it } from 'vitest';
import type { StagedAdChange } from './ad-change-tree';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { sharedScopeWarnings } from './shared-scope';

const warnings = ({ fields, ...change }: Partial<StagedAdChange> & { fields: string[] }) =>
  sharedScopeWarnings({
    ...DEMO_AD_CHANGES.adEdit,
    ...change,
    diff: fields.map((field) => ({ field, before: null, after: true, beforeAvailable: false })),
  });
const request = (operation: string) =>
  ({ type: 'operation', request: { method: 'POST', operation, path: '/v2' } }) as Partial<StagedAdChange>;
const urlTags = {
  type: 'operation',
  request: { method: 'PATCH', operation: 'updateAdUrlTags', path: '/v2/ads/{adId}/url-tags' },
} as Partial<StagedAdChange>;

describe('sharedScopeWarnings', () => {
  it.each([
    [
      'a Google ad budget',
      { fields: ['budget.amount', 'budget.type'] },
      ['Changes the budget of the whole campaign, not only of this ad.'],
    ],
    [
      'a Google ad audience',
      { fields: ['targeting.audienceExclude'] },
      ['Changes the targeting of the whole campaign, not only of this ad.'],
    ],
    [
      'Google ad locations',
      { fields: ['targeting.locations.countries'] },
      [
        'Changes the targeting of the whole campaign, not only of this ad.',
        'In a Demand Gen campaign, locations and languages can be those of the ad group.',
      ],
    ],
    [
      'a Demand Gen audience',
      { fields: ['demandGen.audienceId', 'demandGen.channels.gmail'] },
      ['Changes the audience and channels of the whole ad group, not only of this ad.'],
    ],
    [
      'a Meta ad budget',
      { platform: 'facebook', fields: ['budget.amount'] },
      ['Changes the budget of the whole ad set, not only of this ad.'],
    ],
    [
      'a Meta ad targeting',
      { platform: 'metaads', fields: ['targeting.interests'] },
      ['Changes the targeting of the whole ad set, not only of this ad.'],
    ],
    [
      'a LinkedIn ad targeting',
      { platform: 'linkedinads', fields: ['targeting.skills'] },
      ['Changes the targeting of the whole campaign or ad group, not only of this ad.'],
    ],
    [
      'a Google ad group budget',
      { type: 'ad_set_update', fields: ['budget.amount'] },
      ['Changes the budget of the whole campaign, not only of this ad group.'],
    ],
    [
      'Google URL tags',
      { ...urlTags, fields: ['trackingUrlTemplate'] },
      ['Changes the URL tracking of the whole campaign, not only of this ad.'],
    ],
    [
      'LinkedIn URL tags',
      { ...urlTags, platform: 'linkedinads', fields: ['customValueParameters'] },
      ['Changes the URL tracking of the whole campaign, not only of this ad.'],
    ],
    [
      'the URL tags of v1',
      { ...request('updateAdTrackingTags'), fields: ['finalUrlSuffix'] },
      ['Changes the URL tracking of the whole campaign, not only of this ad.'],
    ],
    [
      'a Microsoft ad group budget',
      { platform: 'microsoftads', type: 'ad_set_update', fields: ['budget.amount'] },
      ['Changes the budget of the whole campaign, not only of this ad group.'],
    ],
    [
      'the assets of one campaign',
      { ...request('updateCampaignAssets'), fields: ['campaignId', 'updates'] },
      ['Changes these assets in every campaign and ad group that uses them.'],
    ],
    [
      'the assets of one ad group',
      { ...request('updateAdSetAssets'), fields: ['adSetId', 'updates'] },
      ['Changes these assets in every campaign and ad group that uses them.'],
    ],
    [
      'a portfolio target',
      { ...request('updateAdAccountBidStrategy'), fields: ['targetCpa', 'strategyId'] },
      ['Changes the bids of every campaign that uses this portfolio strategy.'],
    ],
    [
      'a conversion goal',
      { ...request('updateTrackingGoals'), fields: ['goals'] },
      ['Can change what every campaign that counts these conversions optimizes for.'],
    ],
    [
      'a shared negative list',
      { ...request('editAdNegativeKeywordListKeywords'), fields: ['listId', 'remove'] },
      ['Changes the blocked searches of every campaign that uses this list.'],
    ],
    [
      'a deleted negative list',
      { ...request('deleteAdAccountNegativeKeywordList'), fields: ['listId'] },
      ['Changes the blocked searches of every campaign that uses this list.'],
    ],
    [
      'the rules of an audience',
      { ...request('updateAudience'), fields: ['audienceId', 'urlContains'] },
      ['Changes who sees the ads of everything that uses this audience.'],
    ],
    [
      'a deleted audience',
      { ...request('deleteAudience'), platform: 'facebook', fields: ['audienceId'] },
      ['Changes who sees the ads of everything that uses this audience.'],
    ],
    [
      'a conversion action',
      { ...request('updateTrackingConversionAction'), fields: ['actionId', 'primaryForGoal'] },
      ['Can change what every campaign that counts these conversions optimizes for.'],
    ],
    [
      'a search ad with sitelinks in a live ad group',
      { type: 'ad_create', creates: true, fields: ['adSetId', 'sitelinks'] },
      ['Adds its sitelinks and other assets to the whole campaign, not only to this ad.'],
    ],
    [
      'a deleted Meta ad',
      { ...request('deleteAd'), platform: 'facebook', fields: ['adId'] },
      ['Also deletes its ad set and campaign, if Zernio made them and nothing else is left in them.'],
    ],
    [
      'a deleted LinkedIn ad',
      { ...request('deleteAd'), platform: 'linkedin', fields: ['adId'] },
      ['Also deletes its campaign and campaign group, if Zernio made them and nothing else is left in them.'],
    ],
    [
      'a deleted X ad',
      { ...request('deleteAd'), platform: 'twitter', fields: ['adId'] },
      ['Also deletes its ad group and campaign, if Zernio made them and nothing else is left in them.'],
    ],
    [
      'a deleted OpenAI ad',
      { ...request('deleteAd'), platform: 'openai', fields: ['adId'] },
      ['Also tries to archive its ad group and campaign.'],
    ],
    [
      'a deleted Microsoft ad',
      { ...request('deleteAd'), platform: 'microsoft', fields: ['adId'] },
      ['Deletes its whole campaign, with every other ad in it, if Zernio made this ad.'],
    ],
    [
      'an X ad edit that pauses',
      { platform: 'twitter', type: 'ad_update', fields: ['status', 'name'] },
      ['Pauses or resumes the whole ad group, not only this ad.'],
    ],
    [
      'a paused X ad',
      { platform: 'xads', type: 'ad_status', fields: ['status'] },
      ['Pauses or resumes the whole ad group, not only this ad.'],
    ],
    [
      'a shared budget',
      { type: 'campaign_update', fields: ['budget.amount', 'allowSharedBudgetUpdate'] },
      ['Can change a shared budget, and so the spend of every campaign that uses it.'],
    ],
  ])('says what %s changes past its object', (_name, change, expected) => {
    expect(warnings(change as Parameters<typeof warnings>[0])).toEqual(expected);
  });

  it.each([
    ['ad copy', { fields: ['headlines', 'path1', 'demandGen.headlines'] }],
    ['the keywords of a Google ad, which warn beside their list', { fields: ['targeting.keywords', 'targeting.negativeKeywords'] }],
    ['a Meta ad set budget', { platform: 'facebook', type: 'ad_set_update', fields: ['budget.amount', 'targeting.interests'] }],
    ['Meta URL tags, which are on the ad', { ...urlTags, platform: 'facebook', fields: ['urlTags'] }],
    ['a renamed portfolio strategy', { ...request('updateAdAccountBidStrategy'), fields: ['strategyId', 'name', 'connectionId'] }],
    ['a renamed conversion action', { ...request('updateTrackingConversionAction'), fields: ['actionId', 'name'] }],
    ['a renamed audience', { ...request('updateAudience'), fields: ['audienceId', 'name', 'description'] }],
    ['a search ad with sitelinks and a campaign of its own', { type: 'ad_create', creates: true, fields: ['campaignName', 'sitelinks'] }],
    ['a deleted Google ad', { ...request('deleteAd'), fields: ['adId'] }],
    ['a campaign edit', { type: 'campaign_update', fields: ['budget.amount'] }],
    ['a new ad', { type: 'ad_create', creates: true, fields: ['budgetAmount', 'targeting.countries'] }],
  ])('says nothing for %s', (_name, change) => {
    expect(warnings(change as Parameters<typeof warnings>[0])).toEqual([]);
  });
});
