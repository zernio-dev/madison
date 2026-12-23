import type { ChatEvent } from '@madison/core/madison';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';
import type { StagedAdChange } from './ad-change-tree';

/**
 * Made-up staged ad changes, one or more per kind the Ads tab shows, for the demo chat and the tests: Google and Meta,
 * creates, budgets, status, targeting, creative, keywords and deletes, values whose before is unknown, one change Zernio
 * says failed and one past its expiry. The shapes are the ones madison-agentd sends; every name, id and number is
 * invented.
 */

const GOOGLE = {
  platform: 'google',
  adAccountId: '1000000001',
  adAccountName: 'Acme Search',
  adAccountCurrency: 'EUR',
  targetBudgetType: null,
} as const;
const META = {
  platform: 'facebook',
  adAccountId: 'act_2000000002',
  adAccountName: 'Acme Social',
  adAccountCurrency: 'USD',
  targetBudgetType: null,
} as const;

const brand = { id: '11001', name: 'Search - Brand', status: 'active' };
const generic = { id: '11002', name: 'Search - Generic', status: 'active' };
const invoicing = { id: '12001', name: 'Invoicing software', status: 'active' };
const oldGroup = { id: '12002', name: 'Old test group', status: 'paused' };
const prospecting = { id: '21001', name: 'Prospecting', status: 'active' };
const retargeting = { id: '21002', name: 'Retargeting', status: 'active' };
const founders = { id: '22001', name: 'Founders', status: 'active' };
const visitors = { id: '22002', name: 'Site visitors 30d', status: 'active' };

const set = (field: string, after: unknown): AdChangeDiffEntry => ({ field, before: null, after, beforeAvailable: false });
const edit = (field: string, before: unknown, after: unknown): AdChangeDiffEntry => ({ field, before, after, beforeAvailable: true });

type Draft = Pick<StagedAdChange, 'type' | 'diff'> & Partial<StagedAdChange>;

const make =
  (account: typeof GOOGLE | typeof META) =>
  (id: string, draft: Draft): StagedAdChange => ({
    ...account,
    id: `demo-${id}`,
    targetId: null,
    targetName: null,
    creates: false,
    createdAt: '2026-10-11T09:10:00.000Z',
    level: 'other',
    campaign: null,
    adGroup: null,
    ad: null,
    ...draft,
  });
const google = make(GOOGLE);
const meta = make(META);

const request = (operation: string, path: string, method = 'POST') => ({ operation, path, method });

export const DEMO_AD_CHANGES = {
  budget: google('budget', {
    type: 'campaign_update',
    level: 'campaign',
    campaign: brand,
    targetId: brand.id,
    targetName: brand.name,
    targetBudgetType: 'daily',
    diff: [edit('budget.amount', 40, 60)],
  }),
  bidding: google('bidding', {
    type: 'campaign_update',
    level: 'campaign',
    campaign: generic,
    targetId: generic.id,
    targetName: generic.name,
    diff: [
      edit('bidStrategy', 'LOWEST_COST_WITHOUT_CAP', 'LOWEST_COST_WITH_MIN_ROAS'),
      edit('roasAverageFloor', null, 1.2),
      set('networkSettings.searchPartners', false),
    ],
  }),
  targeting: google('targeting', {
    type: 'campaign_targeting',
    level: 'campaign',
    campaign: generic,
    targetId: generic.id,
    targetName: generic.name,
    diff: [edit('targeting.countries', ['ES', 'FR', 'PT'], ['ES', 'FR', 'DE', 'IT']), edit('targeting.languages', ['es'], ['es', 'en'])],
  }),
  negatives: google('negatives', {
    type: 'operation',
    campaign: generic,
    request: request('editCampaignNegativeKeywords', '{campaignId}'),
    diff: [
      set('add', [
        { text: 'free template', matchType: 'PHRASE' },
        { text: 'jobs', matchType: 'BROAD' },
      ]),
      set('remove', [{ text: 'online', matchType: 'EXACT' }]),
      set('campaignId', generic.id),
    ],
  }),
  sitelinks: google('sitelinks', {
    type: 'operation',
    campaign: brand,
    creates: true,
    request: request('createCampaignAssets', '{campaignId}'),
    diff: [
      set('sitelinks', [
        { text: 'Pricing', linkUrl: 'https://www.example.com/pricing', description1: 'Plans from €9', description2: 'Cancel any time' },
        { text: 'Invoice templates', linkUrl: 'https://www.example.com/templates' },
      ]),
      set('structuredSnippets', [{ header: 'Types', values: ['Invoices', 'Quotes', 'Receipts'] }]),
      set('campaignId', brand.id),
    ],
  }),
  keywords: google('keywords', {
    type: 'operation',
    creates: true,
    campaign: generic,
    adGroup: invoicing,
    request: request('addAdKeywords', '/v1/ads/keywords'),
    diff: [
      set('adSetId', invoicing.id),
      set('keywords', [
        { text: 'invoice software', matchType: 'EXACT' },
        { text: 'send invoices online', matchType: 'PHRASE' },
        { text: 'billing app', matchType: 'BROAD' },
      ]),
    ],
  }),
  keywordPause: google('keyword-pause', {
    type: 'operation',
    targetId: '65f000000000000000000c01',
    targetName: 'cheap invoice maker',
    request: request('updateAdKeyword', '{keywordId}'),
    diff: [set('status', 'paused'), set('keywordId', '65f000000000000000000c01')],
  }),
  keywordDelete: google('keyword-delete', {
    type: 'operation',
    targetId: '65f000000000000000000c02',
    targetName: 'invoice word doc',
    request: request('removeAdKeyword', '{keywordId}', 'DELETE'),
    diff: [set('keywordId', '65f000000000000000000c02')],
  }),
  searchAd: google('search-ad', {
    type: 'ad_create',
    level: 'ad',
    creates: true,
    targetName: 'RSA Receipts',
    campaign: generic,
    adGroup: { id: null, name: 'Receipts', status: 'new' },
    ad: { id: null, name: 'RSA Receipts', status: null },
    diff: [
      set('name', 'RSA Receipts'),
      set('existingCampaignId', generic.id),
      set('adSetName', 'Receipts'),
      set('headline', 'Receipts in One Place'),
      set('body', 'Scan, sort and send every receipt from your phone.'),
      set('additionalHeadlines', [{ text: 'Acme Receipts', pinnedField: 'HEADLINE_1' }, { text: 'Free for 14 Days' }]),
      set('additionalDescriptions', [{ text: 'No card needed. Set up in two minutes.' }]),
      set('linkUrl', 'https://www.example.com/receipts'),
      set('cpcBid', 1.8),
      set('keywords', [
        { text: 'receipt scanner', matchType: 'EXACT' },
        { text: 'scan receipts', matchType: 'PHRASE' },
      ]),
    ],
  }),
  adEdit: google('ad-edit', {
    type: 'ad_update',
    level: 'ad',
    campaign: generic,
    adGroup: invoicing,
    targetId: '13001',
    targetName: 'RSA Invoicing',
    ad: { id: '13001', name: 'RSA Invoicing', status: 'active' },
    diff: [
      edit(
        'headlines',
        [{ text: 'Invoices in Minutes' }, { text: 'Acme Invoicing' }, { text: 'Best Invoice App' }],
        [{ text: 'Invoices in Minutes' }, { text: 'Acme Invoicing' }, { text: 'Get Paid Faster' }],
      ),
      edit('path1', 'app', 'invoices'),
      edit('finalUrls', ['https://www.example.com/'], ['https://www.example.com/invoices']),
    ],
  }),
  adPause: google('ad-pause', {
    type: 'ad_status',
    level: 'ad',
    campaign: generic,
    adGroup: invoicing,
    targetId: '13002',
    targetName: 'RSA Old',
    ad: { id: '13002', name: 'RSA Old', status: 'active' },
    diff: [edit('status', 'active', 'paused')],
  }),
  groupDelete: google('group-delete', {
    type: 'operation',
    level: 'ad_group',
    campaign: generic,
    adGroup: oldGroup,
    targetId: oldGroup.id,
    targetName: oldGroup.name,
    request: request('deleteAdSet', '{adSetId}', 'DELETE'),
    diff: [set('adSetId', oldGroup.id)],
  }),
  campaignCreate: google('campaign-create', {
    type: 'campaign_create',
    level: 'campaign',
    creates: true,
    targetName: 'Search - Quotes',
    campaign: { id: null, name: 'Search - Quotes', status: null },
    diff: [
      set('name', 'Search - Quotes'),
      set('campaignType', 'search'),
      set('status', 'PAUSED'),
      set('budgetAmount', 25),
      set('budgetType', 'daily'),
      set('bidStrategy', 'COST_CAP'),
      set('bidAmount', 38.5),
      set('countries', ['ES', 'FR']),
      set('locationTargetingType', 'PRESENCE'),
    ],
  }),
  adSetCreate: meta('ad-set-create', {
    type: 'ad_set_create',
    level: 'ad_group',
    creates: true,
    targetName: 'Lookalike 1%',
    campaign: prospecting,
    adGroup: { id: null, name: 'Lookalike 1%', status: null },
    diff: [
      set('name', 'Lookalike 1%'),
      set('campaignId', prospecting.id),
      set('budgetAmount', 30),
      set('budgetType', 'daily'),
      set('optimizationGoal', 'OFFSITE_CONVERSIONS'),
      set('targeting.countries', ['US', 'GB']),
      set('targeting.ageMin', 25),
      set('targeting.interests', [
        { id: '6003000000001', name: 'Small business' },
        { id: '6003000000002', name: 'Accounting' },
      ]),
      set('startDate', '2026-10-20'),
    ],
  }),
  metaAds: meta('meta-ads', {
    type: 'ad_create',
    level: 'ad',
    creates: true,
    targetName: 'Receipts launch',
    campaign: prospecting,
    adGroup: founders,
    ad: { id: null, name: 'Receipts launch', status: null },
    diff: [
      set('name', 'Receipts launch'),
      set('adSetId', '22001'),
      set('creatives', [
        {
          name: 'Phone in hand',
          headline: 'Receipts, sorted',
          body: 'You lose one receipt in ten.\nAcme finds it, reads it and files it.',
          callToAction: 'SIGN_UP',
          linkUrl: 'https://www.example.com/receipts',
          imageUrl: 'https://images.example.com/receipts-phone.png',
        },
        {
          name: 'Founder video',
          headline: 'Close the month in an hour',
          body: 'A founder shows her Friday routine.',
          callToAction: 'LEARN_MORE',
          linkUrl: 'https://www.example.com/receipts',
          videoUrl: 'https://images.example.com/founder.mp4',
        },
      ]),
    ],
  }),
  metaEdit: meta('meta-edit', {
    type: 'ad_update',
    level: 'ad',
    campaign: prospecting,
    adGroup: founders,
    targetId: '23001',
    targetName: 'Static A',
    ad: { id: '23001', name: 'Static A', status: 'active' },
    // Staged long ago: Zernio dropped it, so nobody can confirm it any more.
    expiresAt: '2026-10-12T09:10:00.000Z',
    diff: [
      edit('creative.headline', 'Invoices made easy', 'Invoices in two minutes'),
      edit('creative.callToAction', 'LEARN_MORE', 'SIGN_UP'),
    ],
  }),
  metaBudget: meta('meta-budget', {
    type: 'ad_set_update',
    level: 'ad_group',
    campaign: prospecting,
    adGroup: founders,
    targetId: founders.id,
    targetName: founders.name,
    targetBudgetType: 'daily',
    // Zernio could not read the budget before: the panel says so and never guesses one.
    diff: [set('budget.amount', 45)],
  }),
  metaTargeting: meta('meta-targeting', {
    type: 'ad_set_update',
    level: 'ad_group',
    campaign: retargeting,
    adGroup: visitors,
    targetId: visitors.id,
    targetName: visitors.name,
    diff: [
      edit('targeting.ageMin', 18, 25),
      edit('targeting.countries', ['US'], ['US', 'CA']),
      set('targeting.excludedCustomAudiences', [{ id: '23800000001', name: 'Customers' }]),
    ],
  }),
  metaPause: meta('meta-pause', {
    type: 'campaign_status',
    level: 'campaign',
    campaign: retargeting,
    targetId: retargeting.id,
    targetName: retargeting.name,
    diff: [edit('status', 'active', 'paused')],
  }),
  metaFailed: meta('meta-failed', {
    type: 'ad_set_update',
    level: 'ad_group',
    campaign: prospecting,
    adGroup: { id: '22003', name: 'Broad 25-54', status: 'active' },
    targetId: '22003',
    targetName: 'Broad 25-54',
    targetBudgetType: 'daily',
    status: 'failed',
    errorMessage: 'Meta refused the budget: an ad set with a cost cap needs at least $5.00 a day.',
    diff: [edit('budget.amount', 10, 3)],
  }),
  unread: meta('unread', {
    type: 'campaign_update',
    level: 'campaign',
    unread: true,
    campaign: prospecting,
    targetId: prospecting.id,
    targetName: prospecting.name,
    diff: [set('values not read', 'Zernio did not answer (503). Reload before you publish.')],
  }),
} satisfies Record<string, StagedAdChange>;

export const DEMO_AD_CHANGE_LIST: StagedAdChange[] = Object.values(DEMO_AD_CHANGES);

/** How long the demo's fake decision takes, so the confirming chip shows. */
const DEMO_DECIDE_MS = 700;

/**
 * The demo's stand-in for the decide call: nothing leaves the browser. Every change goes through after a short wait,
 * except the Meta budget edit, which is refused as the service refuses a change whose object moved since staging.
 */
export async function demoDecide({ changeId }: { changeId: string; decision: 'approve' | 'reject' }): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, DEMO_DECIDE_MS));
  if (changeId === DEMO_AD_CHANGES.metaBudget.id) throw new Error('Request failed (409)');
}

const SESSION = 'demo-chat';
const FIRST_SEQ = 100;
const event = (index: number, type: string, payload: Record<string, unknown>): ChatEvent => ({
  seq: FIRST_SEQ + index,
  sessionId: SESSION,
  ts: '2026-10-11T09:10:00.000Z',
  type,
  payload,
});

const isMeta = (change: StagedAdChange) => change.platform === 'facebook';
const stagedIn = (changes: StagedAdChange[]) => changes.map(({ id }) => ({ id, status: 'staged' }));

/** The turns in which Madison staged them: the Google changes, then the Meta ones. */
export const DEMO_AD_CHANGE_EVENTS: ChatEvent[] = [
  event(0, 'user.message', {
    messageId: 'demo-u2',
    text: 'Move budget to what converts and clean up Generic.',
    images: [],
    userEmail: 'you@example.com',
  }),
  event(1, 'assistant.message', {
    messageId: 'demo-a2',
    content: [{ type: 'tool_use', id: 'demo-stage-google', name: 'mcp__zernio__updateCampaign', input: { stage: true } }],
  }),
  event(2, 'tool.result', {
    toolUseId: 'demo-stage-google',
    content: JSON.stringify(stagedIn(DEMO_AD_CHANGE_LIST.filter((change) => !isMeta(change)))),
    isError: false,
  }),
  event(3, 'assistant.message', {
    messageId: 'demo-a3',
    content: [
      {
        type: 'text',
        text: '**Brand loses 22% of its searches to budget** and converts at €31, so I raise it to €60 a day. Generic converts at €74: it moves to a target ROAS of 120%, and the searches for free templates and jobs go.',
      },
    ],
  }),
  event(4, 'turn.completed', { status: 'success', result: null, durationMs: 5200, costUsd: 0.2 }),
  event(5, 'user.message', { messageId: 'demo-u3', text: 'Now the Meta side.', images: [], userEmail: 'you@example.com' }),
  event(6, 'assistant.message', {
    messageId: 'demo-a4',
    content: [{ type: 'tool_use', id: 'demo-stage-meta', name: 'mcp__zernio__createAdAccountAd', input: { stage: true } }],
  }),
  event(7, 'tool.result', {
    toolUseId: 'demo-stage-meta',
    content: JSON.stringify(stagedIn(DEMO_AD_CHANGE_LIST.filter(isMeta))),
    isError: false,
  }),
  event(8, 'assistant.message', {
    messageId: 'demo-a5',
    content: [
      {
        type: 'text',
        text: 'The same two ads have run for five weeks and people now see them 4.1 times each. I add two new ones and a fresh audience.',
      },
    ],
  }),
  event(9, 'turn.completed', { status: 'success', result: null, durationMs: 4100, costUsd: 0.15 }),
];
