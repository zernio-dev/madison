import { describe, expect, it } from 'vitest';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';
import {
  actionOfChange,
  budgetTotals,
  countChanges,
  countOfAction,
  countOfKind,
  countSentences,
  joinWords,
  summarizeAdChanges,
  tagOfChanges,
} from './ad-change-summary';
import type { StagedAdChange } from './ad-change-tree';

const brand = { id: '100', name: 'Search - Brand', status: 'active' };
const bikeBags = { id: '110', name: 'Bike bags', status: 'active' };
const rsa = { id: '111', name: 'RSA 1', status: 'active' };

const entry = (field: string, after: unknown, before: unknown = null, beforeAvailable = before !== null): AdChangeDiffEntry => ({
  field,
  after,
  before,
  beforeAvailable,
});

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

const newCampaign = change({
  id: 'nc',
  type: 'campaign_create',
  creates: true,
  targetId: null,
  targetName: 'Generic FR',
  campaign: { id: null, name: 'Generic FR', status: null },
  diff: [entry('name', 'Generic FR'), entry('budgetAmount', 40), entry('budgetType', 'daily')],
});
const newGroup = (id: string) =>
  change({
    id,
    type: 'ad_set_create',
    level: 'ad_group',
    creates: true,
    targetId: null,
    targetName: id,
    adGroup: { id: null, name: id, status: null },
    diff: [entry('name', id)],
  });
// A new ad in an existing ad set names it in its request; without one, Zernio makes the ad its own ad set.
const newAd = (id: string) =>
  change({
    id,
    type: 'ad_create',
    level: 'ad',
    creates: true,
    targetId: null,
    adGroup: bikeBags,
    ad: { id: null, name: id, status: null },
    diff: [entry('name', id), entry('adSetId', bikeBags.id)],
  });
// Zernio leaves unchanged leaves out of a diff: a raise that keeps the budget daily writes `budget.amount` alone.
const raiseBudget = change({ id: 'raise', diff: [entry('budget.amount', 80, 50)] });
const pauseAd = change({
  id: 'pause',
  type: 'ad_status',
  level: 'ad',
  targetId: rsa.id,
  adGroup: bikeBags,
  ad: rsa,
  diff: [entry('status', 'paused', 'active')],
});
const resumeGroup = change({
  id: 'resume',
  type: 'ad_set_status',
  level: 'ad_group',
  targetId: bikeBags.id,
  adGroup: bikeBags,
  diff: [entry('status', 'active', 'paused')],
});
const removeAd = change({
  id: 'remove',
  type: 'ad_update',
  level: 'ad',
  targetId: rsa.id,
  adGroup: bikeBags,
  ad: rsa,
  diff: [entry('status', 'removed', 'active'), entry('name', 'Old')],
});
const renameAd = change({
  id: 'rename',
  type: 'ad_update',
  level: 'ad',
  targetId: rsa.id,
  adGroup: bikeBags,
  ad: rsa,
  diff: [entry('name', 'RSA 2', 'RSA 1')],
});
const pauseAndRename = change({
  id: 'pause-rename',
  diff: [entry('status', 'paused', 'active'), entry('name', 'Brand (old)', 'Search - Brand')],
});
const request = change({ id: 'op', type: 'operation', level: 'other', campaign: null, targetId: null, targetName: null });
const metaCampaign = (overrides: Partial<StagedAdChange>) =>
  change({
    platform: 'meta',
    adAccountId: 'act_1',
    adAccountName: 'Acme Meta',
    adAccountCurrency: 'USD',
    campaign: { id: '900', name: 'Leads FR', status: 'paused' },
    targetId: '900',
    ...overrides,
  });

describe('actionOfChange', () => {
  it('names what each change does to its object', () => {
    expect([newCampaign, raiseBudget, pauseAd, resumeGroup, removeAd, renameAd, pauseAndRename, request].map(actionOfChange)).toEqual([
      'create',
      'edit',
      'pause',
      'resume',
      'delete',
      'edit',
      'edit',
      'edit',
    ]);
  });

  it("reads a status in any case, and Google's enabled as a resume", () => {
    expect(actionOfChange(change({ diff: [entry('status', 'PAUSED')] }))).toBe('pause');
    expect(actionOfChange(change({ diff: [entry('status', 'ENABLED')] }))).toBe('resume');
  });
});

describe('tagOfChanges', () => {
  it('tags an object new, removed or changed from its own changes, and nothing without one', () => {
    expect(tagOfChanges([newCampaign])).toBe('new');
    expect(tagOfChanges([renameAd, removeAd])).toBe('removed');
    expect(tagOfChanges([pauseAd, renameAd])).toBe('changed');
    expect(tagOfChanges([])).toBeNull();
    // A write inside the object: new keywords change an ad group, they do not make it.
    expect(tagOfChanges([{ ...request, creates: true }])).toBe('changed');
  });
});

describe('countChanges', () => {
  it('counts every change once, by object type and action', () => {
    const counts = countChanges([
      newCampaign,
      newGroup('g1'),
      newGroup('g2'),
      newAd('a1'),
      newAd('a2'),
      newAd('a3'),
      pauseAd,
      raiseBudget,
      request,
    ]);
    expect(counts.byAction.campaign).toEqual({ create: 1, edit: 1, pause: 0, resume: 0, delete: 0 });
    expect(counts.byAction.ad_group).toEqual({ create: 2, edit: 0, pause: 0, resume: 0, delete: 0 });
    expect(counts.byAction.ad).toEqual({ create: 3, edit: 0, pause: 1, resume: 0, delete: 0 });
    expect(counts.byAction.other).toEqual({ create: 0, edit: 1, pause: 0, resume: 0, delete: 0 });
    expect(countOfKind(counts, 'ad')).toBe(4);
    expect(countOfAction(counts, 'create')).toBe(6);
  });

  it('counts an object once per action, however many changes act on it, and once in its total', () => {
    const bidding = change({ id: 'bid', diff: [entry('bidStrategy', 'MAXIMIZE_CONVERSIONS', 'MANUAL_CPC')] });
    const counts = countChanges([raiseBudget, bidding, pauseAd, renameAd]);
    expect(counts.byAction.campaign.edit).toBe(1);
    expect(counts.byAction.ad).toMatchObject({ pause: 1, edit: 1 });
    expect([countOfKind(counts, 'campaign'), countOfKind(counts, 'ad')]).toEqual([1, 1]);
    expect(countSentences({ counts, noun: (kind, count) => `${kind}${count === 1 ? '' : 's'}` })).toEqual([
      'Edits 1 campaign and 1 ad.',
      'Pauses 1 ad.',
    ]);
  });

  it('counts the ad set, and the campaign, that a new ad makes for itself', () => {
    const own = change({ ...newAd('own'), diff: [entry('name', 'Video')] });
    const inCampaign = change({ ...newAd('in-campaign'), diff: [entry('name', 'Video 2'), entry('existingCampaignId', brand.id)] });
    const counts = countChanges([own, inCampaign, newAd('in-set')]);
    expect([counts.byAction.campaign.create, counts.byAction.ad_group.create, counts.byAction.ad.create]).toEqual([1, 2, 3]);
  });

  it('counts keywords one by one, apart from other changes', () => {
    const op = (operation: string, diff: AdChangeDiffEntry[], method = 'POST') =>
      change({
        id: operation + diff.length,
        type: 'operation',
        level: 'other',
        campaign: null,
        request: { operation, method, path: '/v1/ads/x' },
        diff,
      });
    const counts = countChanges([
      op('addAdKeywords', [entry('keywords', ['bike bell', 'bike lock', 'bike rack'])]),
      op('addAdKeywords', [entry('keywords', ['free', 'jobs']), entry('negative', true)]),
      op('removeAdKeyword', [], 'DELETE'),
      op('editCampaignNegativeKeywords', [entry('add', ['cheap']), entry('remove', ['kids'])], 'PATCH'),
      change({
        ...newAd('search-ad'),
        diff: [entry('name', 'RSA'), entry('existingCampaignId', brand.id), entry('keywords', ['a', 'b', 'c', 'd'])],
      }),
      request,
    ]);
    expect(counts.byAction.keyword).toMatchObject({ create: 7, delete: 1 });
    expect(counts.byAction.negative_keyword).toMatchObject({ create: 3, delete: 1 });
    expect(countOfKind(counts, 'other')).toBe(1);
    expect(countSentences({ counts, noun: (kind, count) => `${kind}${count === 1 ? '' : 's'}` })).toEqual([
      'Creates 1 ad_group and 1 ad.',
      'Adds 7 keywords and 3 negative keywords.',
      'Removes 1 keyword and 1 negative keyword.',
      'Plus 1 other change.',
    ]);
  });

  it("counts a new negative keyword list as negative keywords, and a campaign create's keyword-like fields as nothing", () => {
    const list = change({
      type: 'operation',
      level: 'other',
      creates: true,
      request: { operation: 'createAdNegativeKeywordList', method: 'POST', path: '/v1/ads/accounts/negative-keyword-lists' },
      diff: [entry('name', 'Brand blocks'), entry('keywords', ['free', 'jobs', 'cheap'])],
    });
    const counts = countChanges([list, change({ ...newCampaign, diff: [entry('name', 'Generic'), entry('keywords', ['a', 'b'])] })]);
    expect(counts.byAction.negative_keyword.create).toBe(3);
    expect(counts.byAction.keyword.create).toBe(0);
    expect(countOfKind(counts, 'other')).toBe(0);
  });

  it('counts two changes to one keyword once, and a status-only keyword edit as a pause', () => {
    // Zernio puts the path's `keywordId` in the diff too.
    const keyword = (id: string, diff: AdChangeDiffEntry[]) =>
      change({
        id,
        type: 'operation',
        level: 'other',
        targetId: '6650f0c2a1b2c3d4e5f60718',
        request: { operation: 'updateAdKeyword', method: 'PATCH', path: '/v1/ads/keywords/{keywordId}' },
        diff: [...diff, entry('keywordId', '123~456')],
      });
    const counts = countChanges([
      keyword('a', [entry('status', 'paused', null)]),
      keyword('b', [entry('cpcBid', 2)]),
      keyword('c', [entry('cpcBid', 3)]),
    ]);
    expect(counts.byAction.keyword).toMatchObject({ pause: 1, edit: 1 });
    expect(countOfKind(counts, 'keyword')).toBe(1);
  });

  it('counts no ad set or campaign for a new ad whose detail could not be read', () => {
    const counts = countChanges([change({ ...newAd('unread'), diff: [] })]);
    expect([counts.byAction.campaign.create, counts.byAction.ad_group.create, counts.byAction.ad.create]).toEqual([0, 0, 1]);
    const marked = countChanges([
      change({
        ...newAd('unread'),
        unread: true,
        diff: [{ field: 'values not read', before: null, after: 'Reload', beforeAvailable: false }],
      }),
    ]);
    expect(marked).toEqual(counts);
  });

  it('counts one ad per creative of a Meta ad create, in the one ad set (and campaign) it makes', () => {
    // Zernio takes `creatives` on Meta only, and never with an `adSetId`.
    const counts = countChanges([
      metaCampaign({
        id: 'multi',
        type: 'ad_create',
        level: 'ad',
        creates: true,
        targetId: null,
        campaign: null,
        diff: [entry('name', 'Spring'), entry('creatives', [{ name: 'A' }, { name: 'B' }, { name: 'C' }])],
      }),
    ]);
    expect([counts.byAction.campaign.create, counts.byAction.ad_group.create, counts.byAction.ad.create]).toEqual([1, 1, 3]);
  });

  it('says "Makes" when other changes are all there is', () => {
    expect(countSentences({ counts: countChanges([request]), noun: (kind) => kind })).toEqual([
      'Makes 1 change, none to a whole campaign, ad_group or ad.',
    ]);
  });

  it('counts a keyword write with no list it knows as an other change', () => {
    const odd = change({
      type: 'operation',
      level: 'other',
      request: { operation: 'addAdKeywords', method: 'POST', path: '/v1/ads/keywords' },
      diff: [],
    });
    expect(countOfKind(countChanges([odd]), 'other')).toBe(1);
  });

  it('counts a change with no level as other', () => {
    expect(countOfKind(countChanges([change({ level: undefined as unknown as StagedAdChange['level'] })]), 'other')).toBe(1);
  });
});

describe('summarizeAdChanges', () => {
  it('splits the same counts per network and per ad account, in the order the changes come', () => {
    const summary = summarizeAdChanges([
      newCampaign,
      metaCampaign({ id: 'm1', diff: [entry('status', 'paused', 'active')] }),
      pauseAd,
      change({ id: 'other-google', adAccountId: '555', adAccountName: 'Acme US', adAccountCurrency: 'USD' }),
    ]);

    expect(summary.total).toBe(4);
    expect(summary.networks.map(({ platform, total }) => ({ platform, total }))).toEqual([
      { platform: 'google', total: 3 },
      { platform: 'meta', total: 1 },
    ]);
    expect(summary.networks[0].counts.byAction.ad.pause).toBe(1);
    expect(summary.accounts.map(({ platform, name, currency, total }) => ({ platform, name, currency, total }))).toEqual([
      { platform: 'google', name: 'Acme', currency: 'EUR', total: 2 },
      { platform: 'meta', name: 'Acme Meta', currency: 'USD', total: 1 },
      { platform: 'google', name: 'Acme US', currency: 'USD', total: 1 },
    ]);
    expect(summary.accounts[1].counts.byAction.campaign.pause).toBe(1);
  });

  it('takes the account name and currency from any change that knows them', () => {
    const [account] = summarizeAdChanges([change({ adAccountName: null, adAccountCurrency: null }), change({ id: 'y' })]).accounts;
    expect(account).toMatchObject({ name: 'Acme', currency: 'EUR', total: 2 });
  });

  it('is empty for no change', () => {
    expect(summarizeAdChanges([])).toMatchObject({ total: 0, networks: [], accounts: [], budgets: [] });
  });
});

describe('budgetTotals', () => {
  it('adds new budgets per currency and budget type, and raises and cuts of edits that keep their type apart, never netted', () => {
    const totals = budgetTotals([
      newCampaign,
      change({ ...newCampaign, id: 'nc2', diff: [entry('budgetAmount', 10), entry('budgetType', 'daily')] }),
      change({ ...newCampaign, id: 'nc3', diff: [entry('budgetAmount', 1000), entry('budgetType', 'lifetime')] }),
      raiseBudget,
      change({ id: 'cut', diff: [entry('budget.amount', 20, 30)] }),
      pauseAd,
    ]);
    expect(totals).toEqual([
      {
        key: 'currency:EUR|daily',
        unit: 'currency:EUR',
        currency: 'EUR',
        account: null,
        type: 'daily',
        added: 50,
        creates: 2,
        raised: 0,
        raises: 0,
        cut: 0,
        cuts: 0,
        editsWithoutBefore: 0,
        newValueWithoutBefore: 0,
      },
      {
        key: 'currency:EUR|lifetime',
        unit: 'currency:EUR',
        currency: 'EUR',
        account: null,
        type: 'lifetime',
        added: 1000,
        creates: 1,
        raised: 0,
        raises: 0,
        cut: 0,
        cuts: 0,
        editsWithoutBefore: 0,
        newValueWithoutBefore: 0,
      },
      {
        key: 'currency:EUR|unknown',
        unit: 'currency:EUR',
        currency: 'EUR',
        account: null,
        type: null,
        added: 0,
        creates: 0,
        raised: 30,
        raises: 1,
        cut: 10,
        cuts: 1,
        editsWithoutBefore: 0,
        newValueWithoutBefore: 0,
      },
    ]);
  });

  it('takes the type of an edited budget from the synced object when the diff leaves it out, so it adds up with its type', () => {
    const totals = budgetTotals([
      newCampaign,
      change({ id: 'raise-daily', targetBudgetType: 'daily', diff: [entry('budget.amount', 80, 50)] }),
      change({ id: 'cut-life', targetBudgetType: 'lifetime', diff: [entry('budget.amount', 900, 1000)] }),
      change({ id: 'same', targetBudgetType: 'daily', diff: [entry('budget.amount', 50, 50)] }),
    ]);
    expect(totals.map(({ type, added, raised, raises, cut, cuts }) => ({ type, added, raised, raises, cut, cuts }))).toEqual([
      { type: 'daily', added: 40, raised: 30, raises: 1, cut: 0, cuts: 0 },
      { type: 'lifetime', added: 0, raised: 0, raises: 0, cut: 100, cuts: 1 },
    ]);
  });

  it('counts a create with an amount and no type as daily, as Zernio makes it', () => {
    const [total] = budgetTotals([
      newAd('own-budget'),
      change({ ...newAd('with-budget'), diff: [entry('name', 'Video'), entry('budgetAmount', 15)] }),
    ]);
    expect(total).toMatchObject({ type: 'daily', added: 15, creates: 1 });
  });

  it('makes no total for an edit to the same amount', () => {
    expect(budgetTotals([change({ targetBudgetType: 'daily', diff: [entry('budget.amount', 50, 50)] })])).toEqual([]);
  });

  it('keeps the type a change writes over the synced one', () => {
    const [total] = budgetTotals([
      change({ targetBudgetType: 'daily', diff: [entry('budget.amount', 900, 30), entry('budget.type', 'lifetime', 'daily')] }),
    ]);
    expect(total).toMatchObject({ type: 'lifetime', editsWithoutBefore: 1 });
  });

  it('counts a staged DELETE request as a delete at its level', () => {
    const deleteCampaign = change({
      type: 'operation',
      level: 'campaign',
      request: { operation: 'deleteAdCampaign', method: 'DELETE', path: '/v1/ads/campaigns/{campaignId}' },
    });
    const addKeywords = change({
      type: 'operation',
      level: 'other',
      request: { operation: 'addAdKeywords', method: 'POST', path: '/v1/ads/keywords' },
    });
    expect([deleteCampaign, addKeywords].map(actionOfChange)).toEqual(['delete', 'edit']);
    expect(tagOfChanges([deleteCampaign])).toBe('removed');
    expect(countChanges([deleteCampaign]).byAction.campaign.delete).toBe(1);
  });

  it('never adds two currencies together', () => {
    const totals = budgetTotals([
      newCampaign,
      metaCampaign({ id: 'm', type: 'campaign_create', creates: true, diff: [entry('budgetAmount', 25), entry('budgetType', 'daily')] }),
    ]);
    expect(totals.map(({ currency, added }) => ({ currency, added }))).toEqual([
      { currency: 'EUR', added: 40 },
      { currency: 'USD', added: 25 },
    ]);
  });

  it('adds two ad accounts in the same currency together', () => {
    const totals = budgetTotals([
      newCampaign,
      change({ ...newCampaign, id: 'other-account', adAccountId: '777', adAccountName: 'Acme DE' }),
    ]);
    expect(totals).toHaveLength(1);
    expect(totals[0]).toMatchObject({ currency: 'EUR', added: 80, creates: 2 });
  });

  it("keeps budgets of an unknown currency per ad account, and takes a create's own currency when it states one", () => {
    const unknown = { adAccountCurrency: null };
    const totals = budgetTotals([
      change({ ...newCampaign, ...unknown, id: 'a' }),
      change({ ...newCampaign, ...unknown, id: 'b', adAccountId: '777', adAccountName: 'Other' }),
      newAd('meta-ad'),
      change({
        ...newAd('own'),
        ...unknown,
        adAccountId: '888',
        diff: [entry('budgetAmount', 15), entry('budgetType', 'daily'), entry('currency', 'gbp')],
      }),
    ]);
    expect(totals.map(({ currency, account, added }) => ({ currency, account: account?.adAccountId ?? null, added }))).toEqual([
      { currency: null, account: '1234567890', added: 40 },
      { currency: null, account: '777', added: 40 },
      { currency: 'GBP', account: null, added: 15 },
    ]);
  });

  it('counts an edit with no value before apart, and one that changes the budget type as one with no value before', () => {
    const totals = budgetTotals([
      change({ id: 'blind', diff: [entry('budget.amount', 60)] }),
      change({ id: 'retype', diff: [entry('budget.amount', 900, 30), entry('budget.type', 'lifetime', 'daily')] }),
    ]);
    expect(totals).toEqual([
      expect.objectContaining({ type: null, raises: 0, cuts: 0, editsWithoutBefore: 1, newValueWithoutBefore: 60 }),
      expect.objectContaining({ type: 'lifetime', raises: 0, cuts: 0, editsWithoutBefore: 1, newValueWithoutBefore: 900 }),
    ]);
  });

  it('skips a budget that is not a number', () => {
    expect(budgetTotals([change({ diff: [entry('budget.amount', 'lots')] }), change({ diff: [entry('budgetType', 'daily')] })])).toEqual(
      [],
    );
  });
});

describe('countSentences', () => {
  const noun = (kind: 'campaign' | 'ad_group' | 'ad', count: number) =>
    `${{ campaign: 'campaign', ad_group: 'ad group', ad: 'ad' }[kind]}${count === 1 ? '' : 's'}`;

  it('says what the batch does, one sentence per action', () => {
    const counts = countChanges([newCampaign, newGroup('g1'), newGroup('g2'), newAd('a1'), pauseAd, raiseBudget, request]);
    expect(countSentences({ counts, noun })).toEqual([
      'Creates 1 campaign, 2 ad groups and 1 ad.',
      'Edits 1 campaign.',
      'Pauses 1 ad.',
      'Plus 1 other change.',
    ]);
  });

  it('joins words as a list', () => {
    expect([[], ['a'], ['a', 'b'], ['a', 'b', 'c']].map(joinWords)).toEqual(['', 'a', 'a and b', 'a, b and c']);
  });
});
