import { describe, expect, it, vi } from 'vitest';
import type { AdObject } from '../../zernio-api/ad-objects';
import { adChangeLevelOf, placeAdChangesWith, type PlacedObjectReads } from '../place-ad-changes';
import type { PlaceableAdChange } from '../zernio-reads';

const object = (
  id: string,
  name: string | null,
  status: string | null,
  extra: Partial<Omit<AdObject, 'id' | 'name' | 'status'>> = {},
): AdObject => ({ id, name, status, adSetId: null, campaignId: null, ...extra });

/** Zernio's synced objects of ad account 1234567890, as its three v1 lists answer them by id. */
const SYNCED = {
  ads: [
    object('900', 'Brand RSA', 'active', { adSetId: '300', campaignId: '100', adSetName: 'Bike bags', campaignName: 'Search - Brand' }),
    object('902', 'Old RSA', 'paused', { adSetId: '310', campaignId: '110', adSetName: 'Old ad group', campaignName: 'Old campaign' }),
  ],
  adSets: [object('300', 'Bike bags', 'active', { campaignId: '100' }), object('301', 'Helmets', 'paused', { campaignId: '100' })],
  campaigns: [
    object('100', 'Search - Brand', 'active', { adAccountName: 'Acme' }),
    object('200', 'Search - Generic', 'paused', { adAccountName: 'Acme' }),
  ],
};

function readsOf(synced = SYNCED) {
  const pick = (objects: AdObject[]) =>
    vi.fn(async (_adAccountId: string, ids: string[]) => objects.filter((candidate) => ids.includes(candidate.id)));
  return { readAds: pick(synced.ads), readAdSets: pick(synced.adSets), readCampaigns: pick(synced.campaigns) } satisfies PlacedObjectReads;
}

const change = (fields: Partial<PlaceableAdChange> & Pick<PlaceableAdChange, 'id' | 'type'>): PlaceableAdChange => ({
  adAccountId: '1234567890',
  targetId: null,
  targetName: null,
  creates: false,
  ...fields,
});

const tree = (placed: Awaited<ReturnType<typeof placeAdChangesWith>>) =>
  placed.map(({ level, adAccountName, campaign, adGroup, ad }) => ({ level, adAccountName, campaign, adGroup, ad }));

describe('placeAdChangesWith', () => {
  it('puts each change at its level under the campaign and ad group the synced objects name', async () => {
    const placed = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({ id: 'c', type: 'campaign_update', targetId: '100', targetName: 'Search - Brand' }),
        change({ id: 'g', type: 'ad_set_status', targetId: '301', targetName: 'Helmets' }),
        change({ id: 'a', type: 'ad_update', targetId: '900', targetName: 'Brand RSA' }),
      ],
    });
    expect(tree(placed)).toEqual([
      {
        level: 'campaign',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: null,
        ad: null,
      },
      {
        level: 'ad_group',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: { id: '301', name: 'Helmets', status: 'paused' },
        ad: null,
      },
      {
        level: 'ad',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: { id: '300', name: 'Bike bags', status: 'active' },
        ad: { id: '900', name: 'Brand RSA', status: 'active' },
      },
    ]);
  });

  it('places a create under the parent its request names, under the name it will have', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'new',
          type: 'ad_set_create',
          creates: true,
          diff: [
            { field: 'campaignId', after: '200' },
            { field: 'name', after: ' Generic FR ' },
            { field: 'budget.amount', after: 5 },
          ],
        }),
      ],
    });
    expect(placed).toMatchObject({
      level: 'ad_group',
      targetName: 'Generic FR',
      campaign: { id: '200', name: 'Search - Generic', status: 'paused' },
      adGroup: { id: null, name: 'Generic FR', status: null },
    });
  });

  it('places a new ad under the ad set its request names, and that ad set under its campaign', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'new',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'adSetId', after: '301' },
            { field: 'name', after: 'Video B' },
          ],
        }),
      ],
    });
    expect(tree([placed])).toEqual([
      {
        level: 'ad',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: { id: '301', name: 'Helmets', status: 'paused' },
        ad: { id: null, name: 'Video B', status: null },
      },
    ]);
  });

  it('names a parent the lists do not hold by the name the ad synced with, without a status', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [change({ id: 'a', type: 'ad_status', targetId: '902', targetName: 'Old RSA' })],
    });
    expect(tree([placed])).toEqual([
      {
        level: 'ad',
        adAccountName: null,
        campaign: { id: '110', name: 'Old campaign', status: null },
        adGroup: { id: '310', name: 'Old ad group', status: null },
        ad: { id: '902', name: 'Old RSA', status: 'paused' },
      },
    ]);
  });

  it('shows a write under the campaign that its ad group is in, also when the request names another one', async () => {
    const diff = [
      { field: 'campaignId', after: '200' },
      { field: 'adSetId', after: '300' },
    ];
    const [placed] = await placeAdChangesWith({
      changes: [change({ id: '1', type: 'operation', request: { operation: 'addAdKeywords' }, diff } as never)],
      reads: readsOf(),
    });
    expect(placed).toMatchObject({ level: 'other', campaign: { id: '100' }, adGroup: { id: '300' } });
  });

  it('gives a new object no place when its request names two different parents', async () => {
    const parentOf = async (...fields: [string, string][]) => {
      const diff = fields.map(([field, after]) => ({ field, after }));
      const [placed] = await placeAdChangesWith({
        changes: [change({ id: '1', type: 'ad_set_create', creates: true, diff } as never)],
        reads: readsOf(),
      });
      return placed!.campaign?.id ?? null;
    };
    expect(await parentOf(['campaignId', '100'], ['platformCampaignId', '100'])).toBe('100');
    expect(await parentOf(['campaignId', '100'], ['platformCampaignId', '200'])).toBeNull();
  });

  it('places a new ad that makes its own ad set under the campaign it names as existingCampaignId', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'new',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'existingCampaignId', after: '200' },
            { field: 'name', after: 'Video C' },
          ],
        }),
      ],
    });
    expect(placed).toMatchObject({
      campaign: { id: '200', name: 'Search - Generic', status: 'paused' },
      adGroup: null,
      ad: { id: null, name: 'Video C', status: null },
    });
  });

  it('shows a write at no level inside the campaign or ad group its request names, and keeps it at no level', async () => {
    const placed = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'negatives',
          type: 'operation',
          request: { operation: 'editCampaignNegativeKeywords' },
          diff: [
            { field: 'add', after: ['jobs'] },
            { field: 'campaignId', after: '200' },
          ],
        }),
        change({
          id: 'keywords',
          type: 'operation',
          creates: true,
          request: { operation: 'addAdKeywords' },
          diff: [{ field: 'adSetId', after: '301' }],
        }),
        change({
          id: 'keyword',
          type: 'operation',
          targetId: 'k1',
          targetName: 'bike bell',
          request: { operation: 'updateAdKeyword' },
          diff: [{ field: 'keywordId', after: 'k1' }],
        }),
      ],
    });
    expect(tree(placed)).toEqual([
      {
        level: 'other',
        adAccountName: 'Acme',
        campaign: { id: '200', name: 'Search - Generic', status: 'paused' },
        adGroup: null,
        ad: null,
      },
      {
        level: 'other',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: { id: '301', name: 'Helmets', status: 'paused' },
        ad: null,
      },
      { level: 'other', adAccountName: 'Acme', campaign: null, adGroup: null, ad: null },
    ]);
  });

  it('takes the ad group that the ad is in, also when the request names another one', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'labels',
          type: 'operation',
          request: { operation: 'updateAdLabels' },
          diff: [
            { field: 'adId', after: '900' },
            { field: 'adSetId', after: '310' },
          ],
        }),
      ],
    });
    expect([placed!.ad?.id, placed!.adGroup?.id]).toEqual(['900', '300']);
  });

  it('gives a copy no place: its source and its destination can be in two campaigns', async () => {
    const copy = (operation: string, diff: { field: string; after: unknown }[]) =>
      change({ id: operation, type: 'operation', creates: true, request: { operation }, diff });
    const placed = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        copy('createAdCopy', [
          { field: 'adId', after: '900' },
          { field: 'adSetId', after: '310' },
        ]),
        copy('createAdSetCopy', [
          { field: 'adSetId', after: '300' },
          { field: 'campaignId', after: '200' },
        ]),
        copy('duplicateAdSet', [
          { field: 'adSetId', after: '300' },
          { field: 'campaignId', after: '200' },
        ]),
      ],
    });
    expect(placed.map(({ level, campaign, adGroup, ad }) => [level, campaign, adGroup, ad])).toEqual(
      Array.from({ length: 3 }, () => ['other', null, null, null]),
    );
  });

  it('reads nothing for a write that names no ad account', async () => {
    const reads = readsOf();
    const [placed] = await placeAdChangesWith({
      reads,
      changes: [
        change({
          id: 'k',
          type: 'operation',
          adAccountId: '',
          request: { operation: 'addAdKeywords' },
          diff: [{ field: 'adSetId', after: '301' }],
        }),
      ],
    });
    expect(placed).toMatchObject({ level: 'other', campaign: null, adGroup: { id: '301', name: null, status: null } });
    expect([reads.readAds, reads.readAdSets, reads.readCampaigns].some((read) => read.mock.calls.length > 0)).toBe(false);
  });

  it('names the campaign and ad group a new ad makes with itself', async () => {
    const [both, group, existing] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'both',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'name', after: 'A' },
            { field: 'campaignName', after: 'Quotes' },
            { field: 'adSetName', after: 'Quotes ES' },
          ],
        }),
        change({
          id: 'group',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'name', after: 'B' },
            { field: 'existingCampaignId', after: '200' },
            { field: 'adSetName', after: 'Receipts' },
          ],
        }),
        change({
          id: 'existing',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'name', after: 'C' },
            { field: 'adSetId', after: '301' },
            { field: 'adSetName', after: 'Ignored' },
          ],
        }),
      ],
    });
    expect(both).toMatchObject({
      campaign: { id: null, name: 'Quotes', status: 'new' },
      adGroup: { id: null, name: 'Quotes ES', status: 'new' },
    });
    expect(group).toMatchObject({
      campaign: { id: '200', name: 'Search - Generic' },
      adGroup: { id: null, name: 'Receipts', status: 'new' },
    });
    expect(existing).toMatchObject({ campaign: { id: '100' }, adGroup: { id: '301', name: 'Helmets' } });
  });

  it.each([
    ['campaigns and ad groups', ['100', '200']],
    ['ad groups only', [undefined, undefined]],
  ])('says no new campaign or ad group for an ad that names two of them by id: %s', async (_, [one, two]) => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({
          id: 'two',
          type: 'ad_create',
          creates: true,
          diff: [
            { field: 'campaignId', after: one },
            { field: 'platformCampaignId', after: two },
            { field: 'campaignName', after: 'Ignored' },
            { field: 'adSetId', after: '300' },
            { field: 'adGroupId', after: '301' },
            { field: 'adSetName', after: 'Ignored' },
          ],
        }),
      ],
    });
    expect(placed).toMatchObject({ campaign: null, adGroup: null });
  });

  it('places a staged delete under the parents of what it deletes', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [change({ id: 'del', type: 'operation', targetId: '900', targetName: null, request: { operation: 'deleteAd' } })],
    });
    expect(tree([placed])).toEqual([
      {
        level: 'ad',
        adAccountName: 'Acme',
        campaign: { id: '100', name: 'Search - Brand', status: 'active' },
        adGroup: { id: '300', name: 'Bike bags', status: 'active' },
        ad: { id: '900', name: 'Brand RSA', status: 'active' },
      },
    ]);
  });

  it('reads the currency apart only for an ad account whose campaign rows gave none and whose changes set a budget', async () => {
    const reads = { ...readsOf(), readCurrency: vi.fn(async () => 'GBP') };
    const placed = await placeAdChangesWith({
      reads,
      changes: [
        change({ id: 'a', type: 'campaign_update', targetId: '100', diff: [{ field: 'budget.amount', after: 30 }] }),
        change({ id: 'b', type: 'campaign_create', adAccountId: 'act_2', creates: true, diff: [{ field: 'name', after: 'New' }] }),
      ],
    });
    expect(placed.map(({ adAccountCurrency }) => adAccountCurrency)).toEqual(['GBP', null]);
    expect(reads.readCurrency.mock.calls).toEqual([['1234567890']]);
  });

  it('reads the currency for a bid or a shared budget too, and never for a write that names no ad account', async () => {
    const reads = { ...readsOf(), readCurrency: vi.fn(async () => 'GBP') };
    const placed = await placeAdChangesWith({
      reads,
      changes: [
        change({ id: 'shared', type: 'operation', adAccountId: 'a1', diff: [{ field: 'amount', after: 30 }] }),
        change({ id: 'bid', type: 'operation', adAccountId: 'a2', diff: [{ field: 'targetCpa', after: 30 }] }),
        change({ id: 'nowhere', type: 'operation', adAccountId: '', diff: [{ field: 'cpcBid', after: 1 }] }),
      ],
    });
    expect(placed.map(({ adAccountCurrency }) => adAccountCurrency)).toEqual(['GBP', 'GBP', null]);
    expect(reads.readCurrency.mock.calls).toEqual([['a1'], ['a2']]);
  });

  it('leaves the currency unknown when its own read fails', async () => {
    const reads = {
      ...readsOf(),
      readCurrency: vi.fn(async () => {
        throw new Error('503');
      }),
    };
    const [placed] = await placeAdChangesWith({
      reads,
      changes: [change({ id: 'a', type: 'campaign_create', creates: true, diff: [{ field: 'budgetAmount', after: 5 }] })],
    });
    expect(placed.adAccountCurrency).toBeNull();
  });

  it('names the ad account from any campaign row that holds the name', async () => {
    const reads = readsOf({
      ...SYNCED,
      campaigns: [object('100', 'Search - Brand', 'active'), object('200', 'Search - Generic', 'paused', { adAccountName: 'Acme' })],
    });
    const placed = await placeAdChangesWith({
      reads,
      changes: [
        change({ id: 'a', type: 'campaign_update', targetId: '100' }),
        change({ id: 'b', type: 'campaign_update', targetId: '200' }),
      ],
    });
    expect(placed.map(({ adAccountName }) => adAccountName)).toEqual(['Acme', 'Acme']);
  });

  it("gives every change the ad account's currency from the campaign rows it already read, and none when it read no campaign", async () => {
    const reads = readsOf({
      ...SYNCED,
      campaigns: [object('100', 'Search - Brand', 'active'), object('200', 'Search - Generic', 'paused', { currency: 'EUR' })],
    });
    const placed = await placeAdChangesWith({
      reads,
      changes: [
        change({ id: 'a', type: 'campaign_update', targetId: '100' }),
        change({ id: 'b', type: 'ad_set_status', targetId: '300', adAccountId: '1234567890' }),
        change({ id: 'c', type: 'campaign_update', targetId: '100' }),
        change({ id: 'd', type: 'campaign_update', targetId: '200' }),
        change({ id: 'meta', type: 'campaign_create', adAccountId: 'act_1', creates: true, diff: [{ field: 'name', after: 'Leads' }] }),
      ],
    });
    expect(placed.map(({ adAccountCurrency }) => adAccountCurrency)).toEqual(['EUR', 'EUR', 'EUR', 'EUR', null]);
    expect(reads.readCampaigns).toHaveBeenCalledTimes(1);
  });

  it('reads no parents from the diff of a change that creates nothing', async () => {
    const [placed] = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({ id: 'g', type: 'ad_set_update', targetId: '999', targetName: 'Gone', diff: [{ field: 'campaignId', after: '200' }] }),
      ],
    });
    expect(placed.campaign).toBeNull();
  });

  it('keeps an object the sync has not seen by its id, with no name, and a request write at no level', async () => {
    const placed = await placeAdChangesWith({
      reads: readsOf(),
      changes: [
        change({ id: 'a', type: 'ad_status', targetId: '901', targetName: 'Unsynced ad' }),
        change({ id: 'g', type: 'ad_set_update', targetId: '302', targetName: null }),
        change({ id: 'x', type: 'operation', targetId: null, targetName: null }),
      ],
    });
    expect(tree(placed)).toEqual([
      { level: 'ad', adAccountName: null, campaign: null, adGroup: null, ad: { id: '901', name: 'Unsynced ad', status: null } },
      { level: 'ad_group', adAccountName: null, campaign: null, adGroup: { id: '302', name: null, status: null }, ad: null },
      { level: 'other', adAccountName: null, campaign: null, adGroup: null, ad: null },
    ]);
  });

  it('reads each ad account once per level, only the ids it needs, and keeps the order of the changes', async () => {
    const reads = readsOf();
    const placed = await placeAdChangesWith({
      reads,
      changes: [
        change({ id: 'm', type: 'campaign_status', adAccountId: 'act_1', targetId: 'c1' }),
        change({ id: 'g1', type: 'campaign_update', targetId: '100' }),
        change({ id: 'g2', type: 'campaign_status', targetId: '200' }),
      ],
    });
    expect(placed.map(({ id }) => id)).toEqual(['m', 'g1', 'g2']);
    expect(reads.readAds).not.toHaveBeenCalled();
    expect(reads.readAdSets).not.toHaveBeenCalled();
    expect(reads.readCampaigns.mock.calls).toEqual([
      ['act_1', ['c1']],
      ['1234567890', ['100', '200']],
    ]);
  });

  it('throws when a read fails, so the caller shows the changes by their own fields', async () => {
    const reads = {
      ...readsOf(),
      readCampaigns: vi.fn(async () => {
        throw new Error('GET /api/v1/ads/campaigns: 503');
      }),
    };
    await expect(placeAdChangesWith({ reads, changes: [change({ id: 'c', type: 'campaign_update', targetId: '100' })] })).rejects.toThrow(
      '503',
    );
  });

  it('reads nothing for no changes', async () => {
    const reads = readsOf();
    expect(await placeAdChangesWith({ reads, changes: [] })).toEqual([]);
    expect(reads.readCampaigns).not.toHaveBeenCalled();
  });
});

describe('adChangeLevelOf', () => {
  it('names the level of each typed change, and other for the rest', () => {
    expect(['campaign_targeting', 'ad_set_create', 'ad_status', 'operation'].map((type) => adChangeLevelOf(type))).toEqual([
      'campaign',
      'ad_group',
      'ad',
      'other',
    ]);
  });

  it('puts a staged delete at the level of what it deletes, and any other request write at no level', () => {
    const request = (operation: string) => ({ operation });
    expect(
      ['deleteAdCampaign', 'deleteAdSet', 'deleteAd', 'addAdKeywords'].map((operation) => adChangeLevelOf('operation', request(operation))),
    ).toEqual(['campaign', 'ad_group', 'ad', 'other']);
    expect(adChangeLevelOf('operation', null)).toBe('other');
  });
});
