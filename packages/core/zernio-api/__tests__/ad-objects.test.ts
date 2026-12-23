import { describe, expect, it, vi } from 'vitest';
import { cachedCurrency, zernioApiReads, type CurrencyCache } from '../../ads/zernio-api-reads';
import { listAdObjects, readAdAccountCurrency } from '../ad-objects';
import { createZernioApi } from '../client';

/**
 * Answers in the shape Zernio's three lists give (ZERNIO-2761), trimmed to the fields Madison reads plus a few it ignores.
 * The field names and types are Zernio's; the values are made up.
 */
const CAMPAIGNS = {
  campaigns: [
    {
      platformCampaignId: 'c1',
      platform: 'facebook',
      campaignName: 'Leads - ES',
      status: 'active',
      platformCampaignStatus: 'ACTIVE',
      platformAdAccountId: 'act_1',
      platformAdAccountName: 'Acme Meta',
      adCount: 2,
    },
    {
      platformCampaignId: 'c2',
      platform: 'facebook',
      campaignName: 'Old test',
      status: 'cancelled',
      platformCampaignStatus: 'PAUSED',
      platformAdAccountId: 'act_1',
      platformAdAccountName: 'Acme Meta',
      adCount: 0,
    },
  ],
  pagination: { page: 1, limit: 100, total: 2, pages: 1 },
};
const AD_SETS = {
  adSets: [
    {
      platformAdSetId: 's1',
      platform: 'facebook',
      adSetName: 'Founders',
      status: 'active',
      platformCampaignId: 'c1',
      platformAdAccountId: 'act_1',
      accountId: 'a1',
      profileId: 'p1',
    },
    {
      platformAdSetId: 's2',
      platform: 'facebook',
      adSetName: null,
      status: 'paused',
      platformCampaignId: 'c1',
      platformAdAccountId: 'act_1',
      accountId: 'a1',
      profileId: 'p1',
    },
    {
      platformAdSetId: 's3',
      platform: 'facebook',
      adSetName: 'Removed set',
      status: 'cancelled',
      platformCampaignId: 'c2',
      platformAdAccountId: 'act_1',
      accountId: null,
      profileId: 'p1',
    },
  ],
  pagination: { page: 1, limit: 500, total: 3, pages: 1 },
};
const ADS = {
  ads: [
    {
      _id: 'z1',
      name: 'Video A',
      platform: 'facebook',
      status: 'active',
      platformAdId: 'ad1',
      platformAdSetId: 's1',
      platformCampaignId: 'c1',
      adSetName: 'Founders',
      campaignName: 'Leads - ES',
    },
    { _id: 'z2', name: 'Draft', platform: 'facebook', status: 'error', platformAdSetId: 's1', platformCampaignId: 'c1' },
  ],
  pagination: { page: 1, limit: 500, total: 2, pages: 1 },
};

const BODIES: Record<string, unknown> = { '/api/v1/ads/campaigns': CAMPAIGNS, '/api/v1/ads/ad-sets': AD_SETS, '/api/v1/ads': ADS };

function apiServing(answer: (url: URL) => unknown = (url) => BODIES[url.pathname]) {
  const fetchImpl = vi.fn<typeof fetch>(async (input) => new Response(JSON.stringify(answer(new URL(String(input)))), { status: 200 }));
  const calls = () => fetchImpl.mock.calls.map(([input]) => new URL(String(input)));
  return { api: createZernioApi({ baseUrl: 'https://zernio.test', apiKey: 'sk_staff', fetchImpl }), calls };
}

const paramsOf = (url: URL) => Object.fromEntries(url.searchParams);

describe('listAdObjects', () => {
  it('asks each level for names only, with the ids as one list', async () => {
    const { api, calls } = apiServing();
    await listAdObjects(api, { level: 'campaign', adAccountId: 'act_1', ids: ['c1', 'c2'] });
    await listAdObjects(api, { level: 'adSet', adAccountId: 'act_1', accountId: 'a1', ids: ['s1'] });
    await listAdObjects(api, { level: 'ad', adAccountId: 'act_1', ids: ['ad1', 'ad1'] });
    const [campaigns, adSets, ads] = calls();
    expect([campaigns.pathname, paramsOf(campaigns)]).toEqual([
      '/api/v1/ads/campaigns',
      { adAccountId: 'act_1', campaignId: 'c1,c2', includeMetrics: 'false', includeEmpty: 'true', limit: '100', page: '1' },
    ]);
    expect([adSets.pathname, paramsOf(adSets)]).toEqual([
      '/api/v1/ads/ad-sets',
      { adAccountId: 'act_1', accountId: 'a1', adSetId: 's1', view: 'summary', limit: '500', page: '1' },
    ]);
    expect([ads.pathname, paramsOf(ads)]).toEqual([
      '/api/v1/ads',
      { adAccountId: 'act_1', platformAdId: 'ad1', includeMetrics: 'false', view: 'summary', limit: '500', page: '1' },
    ]);
  });

  it('reads each object with its name, status and parents, removed ones and unnamed ones included', async () => {
    const { api } = apiServing();
    expect(await listAdObjects(api, { level: 'adSet', adAccountId: 'act_1' })).toEqual([
      { id: 's1', name: 'Founders', status: 'active', adSetId: null, campaignId: 'c1', budgetType: null },
      { id: 's2', name: null, status: 'paused', adSetId: null, campaignId: 'c1', budgetType: null },
      { id: 's3', name: 'Removed set', status: 'cancelled', adSetId: null, campaignId: 'c2', budgetType: null },
    ]);
    expect(await listAdObjects(api, { level: 'ad', adAccountId: 'act_1', ids: ['ad1'] })).toEqual([
      { id: 'ad1', name: 'Video A', status: 'active', adSetId: 's1', campaignId: 'c1', adSetName: 'Founders', campaignName: 'Leads - ES' },
    ]);
  });

  it("holds a campaign paused at its own switch at paused, as Zernio's ads tree does, though its ads still roll up to active", async () => {
    const { api } = apiServing(() => ({
      campaigns: [
        { platformCampaignId: 'g1', campaignName: 'Search', status: 'active', platformCampaignStatus: 'PAUSED' },
        { platformCampaignId: 't1', campaignName: 'TikTok', status: 'pending_review', platformCampaignStatus: 'DISABLE' },
        { platformCampaignId: 'g2', campaignName: 'Brand', status: 'active', platformCampaignStatus: 'ENABLED' },
        { platformCampaignId: 'm1', campaignName: 'Leads', status: 'error', platformCampaignStatus: 'PAUSED' },
        { platformCampaignId: 'l1', campaignName: 'LinkedIn', status: 'active' },
      ],
      pagination: { page: 1, pages: 1 },
    }));
    expect((await listAdObjects(api, { level: 'campaign', adAccountId: 'act_1' })).map(({ id, status }) => [id, status])).toEqual([
      ['g1', 'paused'],
      ['t1', 'paused'],
      ['g2', 'active'],
      ['m1', 'error'],
      ['l1', 'active'],
    ]);
  });

  it('sends at most 100 ids a call', async () => {
    const { api, calls } = apiServing(() => ({ adSets: [], pagination: { page: 1, limit: 500, total: 0, pages: 0 } }));
    await listAdObjects(api, { level: 'adSet', adAccountId: 'act_1', ids: Array.from({ length: 250 }, (_, index) => `s${index}`) });
    expect(calls().map((url) => url.searchParams.get('adSetId')?.split(',').length)).toEqual([100, 100, 50]);
  });

  it('reads every page of an ad account', async () => {
    const page = (number: number) => ({
      campaigns: [{ platformCampaignId: `c${number}`, campaignName: `C${number}`, status: 'active' }],
      pagination: { page: number, limit: 100, total: 3, pages: 3 },
    });
    const { api, calls } = apiServing((url) => page(Number(url.searchParams.get('page'))));
    const campaigns = await listAdObjects(api, { level: 'campaign', adAccountId: 'act_1' });
    expect(campaigns.map((campaign) => campaign.id)).toEqual(['c1', 'c2', 'c3']);
    expect(calls().map((url) => url.searchParams.get('page'))).toEqual(['1', '2', '3']);
  });

  it('refuses an answer of another shape', async () => {
    const { api } = apiServing(() => ({ adSets: [{ platformAdSetId: 7 }], pagination: { page: 1, pages: 1 } }));
    await expect(listAdObjects(api, { level: 'adSet', adAccountId: 'act_1' })).rejects.toMatchObject({ reason: 'shape' });
  });

  it('drops rows without a platform id, and rows read twice', async () => {
    const { api } = apiServing(() => ({
      campaigns: [
        { platformCampaignId: null, campaignName: 'Draft' },
        { campaignName: 'Draft 2' },
        { platformCampaignId: 'c1', campaignName: 'A' },
        { platformCampaignId: 'c1', campaignName: 'A' },
      ],
      pagination: { page: 1, pages: 1 },
    }));
    expect(await listAdObjects(api, { level: 'campaign', adAccountId: 'act_1' })).toEqual([
      { id: 'c1', name: 'A', status: null, adSetId: null, campaignId: null, adAccountName: null, currency: null, budgetType: null },
    ]);
  });

  it('keeps only the asked ids, even if the answer ignored the filter', async () => {
    const { api } = apiServing();
    expect((await listAdObjects(api, { level: 'adSet', adAccountId: 'act_1', ids: ['s3'] })).map((object) => object.id)).toEqual(['s3']);
  });

  it('stops after 50 pages with a ZernioApiError', async () => {
    const { api, calls } = apiServing((url) => ({
      adSets: [{ platformAdSetId: `s${url.searchParams.get('page')}` }],
      pagination: { page: Number(url.searchParams.get('page')), pages: 999 },
    }));
    await expect(listAdObjects(api, { level: 'adSet', adAccountId: 'act_1' })).rejects.toMatchObject({
      name: 'ZernioApiError',
      reason: 'shape',
    });
    expect(calls()).toHaveLength(50);
  });
});

describe('zernioApiReads, ad objects', () => {
  it('keeps a found currency an hour, and no currency 10 minutes', async () => {
    const cache: CurrencyCache = new Map();
    const read = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValue('EUR');
    const ask = (now: number) => cachedCurrency({ cache, adAccountId: 'act_9', read, now });
    const minute = 60 * 1000;
    expect(await ask(0)).toBeNull();
    expect(await ask(9 * minute)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(await ask(10 * minute)).toBe('EUR');
    expect(await ask(69 * minute)).toBe('EUR');
    expect(read).toHaveBeenCalledTimes(2);
    expect(await ask(70 * minute)).toBe('EUR');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('keeps no failed read', async () => {
    const cache: CurrencyCache = new Map();
    await expect(
      cachedCurrency({
        cache,
        adAccountId: 'act_9',
        read: async () => {
          throw new Error('503');
        },
        now: 0,
      }),
    ).rejects.toThrow('503');
    expect(cache.size).toBe(0);
  });

  it('names ad sets by id, leaving out the ones without a name, with no call for no ids', async () => {
    const { api, calls } = apiServing();
    const reads = zernioApiReads(api);
    expect(await reads.listAdSetNames({ accountId: 'a1', platformAdAccountId: 'act_1', platformAdSetIds: [] })).toEqual(new Map());
    expect(calls()).toHaveLength(0);
    expect(await reads.listAdSetNames({ accountId: 'a1', platformAdAccountId: 'act_1', platformAdSetIds: ['s1', 's2', 's3'] })).toEqual(
      new Map([
        ['s1', 'Founders'],
        ['s3', 'Removed set'],
      ]),
    );
  });

  it('shows ids, not an error, when Zernio does not answer the ad set names', async () => {
    const { api } = apiServing(() => {
      throw new Error('unreachable');
    });
    expect(await zernioApiReads(api).listAdSetNames({ accountId: 'a1', platformAdAccountId: 'act_1', platformAdSetIds: ['s1'] })).toEqual(
      new Map(),
    );
  });

  it('places Meta ads and ad sets: ad › ad set › campaign, with their names', async () => {
    const { api, calls } = apiServing();
    const objects = await zernioApiReads(api).findMetaObjects({ customerId: 'act_1', adIds: ['ad1'], adSetIds: ['s3'] });
    expect(objects).toEqual({
      adSetOfAd: new Map([['ad1', 's1']]),
      campaignOfAdSet: new Map([
        ['s1', 'c1'],
        ['s3', 'c2'],
      ]),
      adSetNames: new Map([
        ['s1', 'Founders'],
        ['s3', 'Removed set'],
      ]),
      campaignNames: new Map([
        ['c1', 'Leads - ES'],
        ['c2', 'Old test'],
      ]),
    });
    expect(
      calls().map((url) => [
        url.pathname,
        url.searchParams.get('platformAdId') ?? url.searchParams.get('adSetId') ?? url.searchParams.get('campaignId'),
      ]),
    ).toEqual([
      ['/api/v1/ads', 'ad1'],
      ['/api/v1/ads/ad-sets', 's3,s1'],
      ['/api/v1/ads/campaigns', 'c1,c2'],
    ]);
  });

  it('makes no call when there is nothing to place', async () => {
    const { api, calls } = apiServing();
    expect(await zernioApiReads(api).findMetaObjects({ customerId: 'act_1', adIds: [], adSetIds: [] })).toEqual({
      adSetOfAd: new Map(),
      campaignOfAdSet: new Map(),
      adSetNames: new Map(),
      campaignNames: new Map(),
    });
    expect(calls()).toHaveLength(0);
  });

  it("reads the ad account's currency from one short page of its campaigns", async () => {
    const { api, calls } = apiServing(() => ({ campaigns: [{ currency: null }, { currency: 'EUR' }] }));
    expect(await readAdAccountCurrency(api, { adAccountId: 'act_1' })).toBe('EUR');
    expect(calls().map((url) => [url.pathname, paramsOf(url)])).toEqual([
      ['/api/v1/ads/campaigns', { adAccountId: 'act_1', includeMetrics: 'false', limit: '5', page: '1' }],
    ]);
  });

  it('gives no currency when no campaign carries one', async () => {
    const { api } = apiServing(() => ({ campaigns: [] }));
    expect(await readAdAccountCurrency(api, { adAccountId: 'act_1' })).toBeNull();
  });

  it('reads the currency once per ad account, only when a change sets a budget and no campaign row gave one', async () => {
    const { api, calls } = apiServing((url) =>
      url.searchParams.get('campaignId') === null && url.pathname === '/api/v1/ads/campaigns'
        ? { campaigns: [{ currency: 'USD' }] }
        : BODIES[url.pathname],
    );
    const placed = await zernioApiReads(api).placeAdChanges([
      {
        id: 'n1',
        type: 'campaign_create',
        adAccountId: 'act_1',
        targetId: null,
        targetName: null,
        creates: true,
        diff: [
          { field: 'name', after: 'New' },
          { field: 'budgetAmount', after: 20 },
        ],
      },
      {
        id: 'n2',
        type: 'campaign_create',
        adAccountId: 'act_1',
        targetId: null,
        targetName: null,
        creates: true,
        diff: [
          { field: 'name', after: 'New 2' },
          { field: 'budgetAmount', after: 30 },
        ],
      },
      {
        id: 'n3',
        type: 'campaign_create',
        adAccountId: 'act_2',
        targetId: null,
        targetName: null,
        creates: true,
        diff: [{ field: 'name', after: 'No budget' }],
      },
    ]);
    expect(placed.map(({ adAccountCurrency }) => adAccountCurrency)).toEqual(['USD', 'USD', null]);
    expect(calls().map((url) => [url.pathname, url.searchParams.get('adAccountId')])).toEqual([['/api/v1/ads/campaigns', 'act_1']]);
  });

  it('reads the currency of an ad account once for the polls that follow', async () => {
    const { api, calls } = apiServing(() => ({ campaigns: [{ currency: 'USD' }] }));
    const reads = zernioApiReads(api);
    const batch = [
      {
        id: 'n1',
        type: 'campaign_create',
        adAccountId: 'act_1',
        targetId: null,
        targetName: null,
        creates: true,
        diff: [{ field: 'budgetAmount', after: 20 }],
      },
    ];
    await reads.placeAdChanges(batch);
    const [again] = await reads.placeAdChanges(batch);
    expect(again.adAccountCurrency).toBe('USD');
    expect(calls()).toHaveLength(1);
  });

  it('reads the budget type of the campaign or ad set a change edits from the rows it reads anyway', async () => {
    const { api } = apiServing((url) =>
      url.pathname === '/api/v1/ads/campaigns'
        ? {
            campaigns: [{ platformCampaignId: 'c1', campaignName: 'Leads', budget: { amount: 50, type: 'lifetime' } }],
            pagination: { page: 1, pages: 1 },
          }
        : {
            adSets: [{ platformAdSetId: 's1', adSetName: 'Founders', platformCampaignId: 'c1', budget: { amount: 5, type: 'daily' } }],
            pagination: { page: 1, pages: 1 },
          },
    );
    const placed = await zernioApiReads(api).placeAdChanges([
      { id: 'c', type: 'campaign_update', adAccountId: 'act_1', targetId: 'c1', targetName: null, creates: false },
      { id: 's', type: 'ad_set_update', adAccountId: 'act_1', targetId: 's1', targetName: null, creates: false },
    ]);
    expect(placed.map(({ targetBudgetType }) => targetBudgetType)).toEqual(['lifetime', 'daily']);
  });

  it('places staged ad changes in the account tree from the three lists, read by id', async () => {
    const { api, calls } = apiServing();
    const changes = [
      { id: 'x1', type: 'ad_update', adAccountId: 'act_1', targetId: 'ad1', targetName: 'Video A', creates: false },
      { id: 'x2', type: 'ad_set_status', adAccountId: 'act_1', targetId: 's3', targetName: 'Removed set', creates: false },
    ];
    const placed = await zernioApiReads(api).placeAdChanges(changes);
    expect(placed.map(({ level, campaign, adGroup, ad }) => ({ level, campaign, adGroup, ad }))).toEqual([
      {
        level: 'ad',
        campaign: { id: 'c1', name: 'Leads - ES', status: 'active' },
        adGroup: { id: 's1', name: 'Founders', status: 'active' },
        ad: { id: 'ad1', name: 'Video A', status: 'active' },
      },
      {
        level: 'ad_group',
        campaign: { id: 'c2', name: 'Old test', status: 'cancelled' },
        adGroup: { id: 's3', name: 'Removed set', status: 'cancelled' },
        ad: null,
      },
    ]);
    expect(
      calls().map((url) => [
        url.pathname,
        url.searchParams.get('adAccountId'),
        url.searchParams.get('platformAdId') ?? url.searchParams.get('adSetId') ?? url.searchParams.get('campaignId'),
      ]),
    ).toEqual([
      ['/api/v1/ads', 'act_1', 'ad1'],
      ['/api/v1/ads/ad-sets', 'act_1', 's1,s3'],
      ['/api/v1/ads/campaigns', 'act_1', 'c1,c2'],
    ]);
  });
});
