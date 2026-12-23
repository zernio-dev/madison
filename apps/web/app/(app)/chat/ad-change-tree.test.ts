import { describe, expect, it } from 'vitest';
import { batchOrder, buildAdChangeTree, countByLevel, groupByPlatform, type StagedAdChange } from './ad-change-tree';
import { DEMO_AD_CHANGE_LIST } from './demo-ad-changes';

const brand = { id: '100', name: 'Search - Brand', status: 'active' };
const bikeBags = { id: '110', name: 'Bike bags', status: 'active' };
const rsa = { id: '111', name: 'RSA 1', status: 'active' };
const change = (overrides: Partial<StagedAdChange>): StagedAdChange => ({
  id: 'x',
  type: 'campaign_update',
  platform: 'google',
  adAccountId: '1234567890',
  adAccountName: 'Acme',
  adAccountCurrency: 'EUR',
  targetBudgetType: null,
  targetId: brand.id,
  targetName: brand.name,
  creates: false,
  createdAt: '2026-11-24T20:00:00.000Z',
  diff: [],
  level: 'campaign',
  campaign: brand,
  adGroup: null,
  ad: null,
  ...overrides,
});

const budget = change({ id: 'budget', createdAt: '2026-11-24T20:03:00.000Z' });
const groupPause = change({
  id: 'group',
  type: 'ad_set_status',
  level: 'ad_group',
  targetId: bikeBags.id,
  targetName: bikeBags.name,
  adGroup: bikeBags,
  createdAt: '2026-11-24T20:01:00.000Z',
});
const adEdit = change({
  id: 'ad',
  type: 'ad_update',
  level: 'ad',
  targetId: rsa.id,
  targetName: rsa.name,
  adGroup: bikeBags,
  ad: rsa,
  createdAt: '2026-11-24T20:00:00.000Z',
});
const adPause = change({ ...adEdit, id: 'ad-pause', type: 'ad_status' });
const newGroup = change({
  id: 'new',
  type: 'ad_set_create',
  level: 'ad_group',
  creates: true,
  targetId: null,
  targetName: 'Helmets',
  adGroup: { id: null, name: 'Helmets', status: null },
});
const request = change({ id: 'op', type: 'operation', level: 'other', campaign: null, targetId: null, targetName: null });
const meta = change({
  id: 'meta',
  platform: 'meta',
  adAccountId: 'act_1',
  adAccountName: 'Acme Meta',
  campaign: { id: '900', name: 'Leads FR', status: 'paused' },
  targetId: '900',
});

const ids = (changes: StagedAdChange[]) => changes.map(({ id }) => id);

describe('buildAdChangeTree', () => {
  it('nests changes by ad account, campaign, ad group and ad, and a request write apart', () => {
    const accounts = buildAdChangeTree({ changes: [adEdit, budget, groupPause, newGroup, adPause, request, meta], filter: 'all' });

    expect(accounts.map(({ platform, name }) => ({ platform, name }))).toEqual([
      { platform: 'google', name: 'Acme' },
      { platform: 'meta', name: 'Acme Meta' },
    ]);
    const [google] = accounts;
    expect(google.campaigns).toHaveLength(1);
    const [campaign] = google.campaigns;
    expect(ids(campaign.changes)).toEqual(['budget']);
    expect(
      campaign.adGroups.map((group) => ({
        name: group.parent?.name,
        changes: ids(group.changes),
        ads: group.ads.map((ad) => ({ name: ad.parent?.name, changes: ids(ad.changes) })),
      })),
    ).toEqual([
      { name: 'Bike bags', changes: ['group'], ads: [{ name: 'RSA 1', changes: ['ad', 'ad-pause'] }] },
      { name: 'Helmets', changes: ['new'], ads: [] },
    ]);
    expect(ids(google.other)).toEqual(['op']);
  });

  it('keeps two new ads that each make a campaign of the same name apart, as the summary counts them', () => {
    const made = { id: null, name: 'Quotes', status: 'new' };
    const ad = (id: string) =>
      change({
        id,
        type: 'ad_create',
        level: 'ad',
        creates: true,
        campaign: made,
        adGroup: made,
        ad: { id: null, name: id, status: null },
      });
    const staged = change({ id: 'staged', type: 'campaign_create', creates: true, campaign: { id: null, name: 'Quotes', status: null } });
    const [account] = buildAdChangeTree({ changes: [ad('a'), ad('b'), staged], filter: 'all' });
    expect(account.campaigns.map((node) => [node.parent?.name, ids(node.changes), node.adGroups.length])).toEqual([
      ['Quotes', [], 1],
      ['Quotes', [], 1],
      ['Quotes', ['staged'], 0],
    ]);
  });

  it('puts a write at no level under the deepest object it names, and leaves it apart when its campaign is not known', () => {
    const campaign = { id: '1', name: 'Generic', status: 'active' };
    const adGroup = { id: '2', name: 'Invoices', status: 'active' };
    const write = (id: string, parents: Partial<StagedAdChange>) =>
      change({ id, type: 'operation', level: 'other', campaign: null, adGroup: null, ad: null, ...parents });
    const [account] = buildAdChangeTree({
      changes: [write('negatives', { campaign }), write('keywords', { campaign, adGroup }), write('lost', { adGroup })],
      filter: 'other',
    });

    expect(account.campaigns.map((node) => [node.parent?.name, ids(node.changes)])).toEqual([['Generic', ['negatives']]]);
    expect(account.campaigns[0].adGroups.map((node) => [node.parent?.name, ids(node.changes)])).toEqual([['Invoices', ['keywords']]]);
    expect(ids(account.other)).toEqual(['lost']);
  });

  it('keeps one level only when filtered, still under its campaign and ad group', () => {
    const [account] = buildAdChangeTree({ changes: [adEdit, budget, groupPause], filter: 'ad' });

    expect(account.campaigns[0].changes).toEqual([]);
    expect(account.campaigns[0].adGroups[0].changes).toEqual([]);
    expect(account.campaigns[0].adGroups[0].ads.map((ad) => ids(ad.changes))).toEqual([['ad']]);
  });

  it('counts the changes of each level, a change without a level as other', () => {
    expect(
      countByLevel([adEdit, budget, groupPause, change({ id: 'old', level: undefined as unknown as StagedAdChange['level'] })]),
    ).toEqual({ campaign: 1, ad_group: 1, ad: 1, other: 1 });
  });
});

describe('batchOrder', () => {
  it('decides campaigns, then ad groups, then ads, oldest first within a level', () => {
    const later = change({ id: 'later', createdAt: '2026-11-24T20:05:00.000Z' });
    expect(ids(batchOrder([adEdit, later, groupPause, budget]))).toEqual(['budget', 'later', 'group', 'ad']);
  });
});

describe('batchOrder of staged deletes', () => {
  const del = (operation: string, level: StagedAdChange['level'], createdAt: string) =>
    change({ id: operation, type: 'operation', level, createdAt, request: { operation, method: 'DELETE', path: '/v1/ads/x' } });

  it('decides deletes after every other change, an ad before its ad group before its campaign', () => {
    const order = batchOrder([
      del('deleteAdCampaign', 'campaign', '2026-11-24T19:00:00.000Z'),
      del('deleteAdSet', 'ad_group', '2026-11-24T19:01:00.000Z'),
      del('deleteAd', 'ad', '2026-11-24T19:02:00.000Z'),
      del('removeAdKeyword', 'other', '2026-11-24T19:03:00.000Z'),
      adEdit,
      request,
      budget,
    ]);
    expect(ids(order)).toEqual(['budget', 'ad', 'removeAdKeyword', 'op', 'deleteAd', 'deleteAdSet', 'deleteAdCampaign']);
  });
});

describe('groupByPlatform', () => {
  it('puts each network once, with its ad accounts and its count of changes', () => {
    const google = DEMO_AD_CHANGE_LIST.filter(({ platform }) => platform === 'google');
    const meta = DEMO_AD_CHANGE_LIST.filter(({ platform }) => platform === 'facebook');
    const second = { ...meta[0], id: 'other-account', adAccountId: 'act_9', adAccountName: 'Acme EU' };
    const groups = groupByPlatform(buildAdChangeTree({ changes: [google[0], meta[0], second, ...google.slice(1)], filter: 'all' }));
    expect(groups.map(({ platform, total, accounts }) => [platform, total, accounts.map(({ name }) => name)])).toEqual([
      ['google', google.length, ['Acme Search']],
      ['facebook', 2, ['Acme Social', 'Acme EU']],
    ]);
  });
});
