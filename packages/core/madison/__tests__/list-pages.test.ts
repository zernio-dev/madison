import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listFindings: vi.fn(),
  countFindings: vi.fn(),
  countLiveFindings: vi.fn(),
  findFindingsByIds: vi.fn(),
  listEvents: vi.fn(),
  countEvents: vi.fn(),
  listChangeValues: vi.fn(),
  findLatestSnapshot: vi.fn(),
  listAdSetNames: vi.fn(),
  listLatestReviews: vi.fn(),
  listReviewJobs: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/findings.repository', () => ({
  listFindings: h.listFindings,
  countFindings: h.countFindings,
  countLiveFindings: h.countLiveFindings,
  findFindingsByIds: h.findFindingsByIds,
}));
vi.mock('../repositories/reviews.repository', async (original) => ({
  ...(await original<typeof import('../repositories/reviews.repository')>()),
  listLatestReviews: h.listLatestReviews,
}));
vi.mock('../repositories/agent-jobs.repository', () => ({ listReviewJobs: h.listReviewJobs }));
vi.mock('@madison/core/ads', () => ({ listAdSetNames: h.listAdSetNames }));
vi.mock('../repositories/events.repository', () => ({
  listEvents: h.listEvents,
  countEvents: h.countEvents,
  listChangeValues: h.listChangeValues,
}));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));

import { exportChanges } from '../feed/export-changes';
import { listChanges } from '../feed/list-changes';
import { listHistory } from '../feed/list-history';
import { listProblems } from '../feed/list-problems';

const NOW = new Date('2026-10-08T17:30:00Z');
const DB = { fake: true };
const WATCHED = ['1234567890', 'act_1234567890'];
const findingRow = (overrides: Record<string, unknown>) => ({
  id: 'f1',
  customerId: '1234567890',
  key: 'spend-pace:campaign:c1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 't',
  scope: { campaignId: 'c1', campaignName: 'Bike bags' },
  severity: 'warn',
  state: 'open',
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  occurrences: 2,
  resolvedAt: null,
  snoozedUntil: null,
  ackedBy: null,
  evidence: { hour: 17, spentSoFar: 90, baselineSoFar: 50, ratio: 1.8 },
  baseline: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const query = { workspaceId: 'zernio', days: 7 as const, limit: 25, skip: 50, now: NOW };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('listProblems', () => {
  beforeEach(() => {
    h.listFindings.mockResolvedValue([
      findingRow({}),
      findingRow({ id: 'f3', state: 'resolved', resolvedAt: new Date('2026-10-07T09:00:00Z') }),
    ]);
    h.countFindings.mockResolvedValue(52);
    h.listReviewJobs.mockResolvedValue([]);
    h.countLiveFindings.mockResolvedValue([{ checkKey: 'spend-pace', severity: 'warn', state: 'open', count: 40 }]);
    h.listLatestReviews.mockResolvedValue(new Map());
  });
  it('returns one page written for people, with the total and the live counts behind the same filters', async () => {
    const page = await listProblems({ ...query, campaignId: '111' });
    const filter = {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: new Date('2026-10-01T22:00:00Z'),
      campaignId: '111',
      adGroupId: undefined,
    };
    expect(h.listFindings).toHaveBeenCalledWith(DB, {
      ...filter,
      severity: undefined,
      checkKey: undefined,
      important: undefined,
      limit: 25,
      offset: 50,
    });
    expect(h.countFindings).toHaveBeenCalledWith(DB, { ...filter, severity: undefined, checkKey: undefined, important: undefined });
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, filter);
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, { ...filter, severity: undefined, checkKey: undefined, important: undefined });
    expect(page.items.map((p) => [p.id, p.headline, p.resolvedAt])).toEqual([
      ['f1', 'Bike bags is spending much faster than usual', null],
      ['f3', 'Bike bags is spending much faster than usual', '2026-10-07T09:00:00.000Z'],
    ]);
    expect(page).toMatchObject({ total: 52, live: [{ count: 40 }], matching: [{ count: 40 }] });
  });
  it('reads only the Meta account when the query names Meta, and tags each problem with its platform and currency', async () => {
    h.listFindings.mockResolvedValue([findingRow({ customerId: 'act_1234567890' })]);
    const page = await listProblems({ ...query, platform: 'meta' });
    expect(h.listFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ customerId: 'act_1234567890' }));
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ customerId: 'act_1234567890' }));
    expect(page.items.map((problem) => [problem.platform, problem.currency])).toEqual([['meta', 'EUR']]);
  });
  it('narrows the list and the matching counts by severity and check while the live counts keep describing every problem behind the other filters', async () => {
    await listProblems({ ...query, severity: 'critical', checkKey: 'cpc-drift' });
    expect(h.listFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ severity: 'critical', checkKey: 'cpc-drift' }));
    expect(h.countFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ severity: 'critical', checkKey: 'cpc-drift' }));
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: new Date('2026-10-01T22:00:00Z'),
      campaignId: undefined,
      adGroupId: undefined,
    });
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ severity: 'critical', checkKey: 'cpc-drift' }));
  });
  it('narrows the list to what Madison calls important and carries each finding its latest review', async () => {
    const review = {
      id: 'r1',
      customerId: '1234567890',
      findingId: 'f1',
      sweepStartedAt: NOW,
      jobId: 'j1',
      important: true,
      findingSeverity: 'warn',
      verdict: 'real',
      confidence: 0.8,
      cause: 'Budget raised',
      explanation: 'Spend follows the new budget.',
      proposedFix: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    h.listLatestReviews.mockResolvedValue(new Map([['f1', review]]));
    const page = await listProblems({ ...query, important: true });
    expect(h.listFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ important: true }));
    expect(h.countLiveFindings).toHaveBeenCalledWith(DB, expect.not.objectContaining({ important: true }));
    expect(h.listLatestReviews).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', findingIds: ['f1', 'f3'] });
    expect(page.items.map((p) => p.review)).toEqual([
      {
        id: 'r1',
        important: true,
        verdict: 'real',
        confidence: 0.8,
        cause: 'Budget raised',
        explanation: 'Spend follows the new budget.',
        proposedFix: null,
        reviewedAt: NOW.toISOString(),
        stands: expect.any(Boolean),
      },
      null,
    ]);
  });
  it('reads today as the account day since midnight, not the last 24 hours', async () => {
    await listProblems({ ...query, days: 1 });
    expect(h.countFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ since: new Date('2026-10-07T22:00:00Z') }));
  });
  it('lifts the date bound for all time', async () => {
    await listProblems({ ...query, days: 'all' });
    expect(h.countFindings).toHaveBeenCalledWith(DB, expect.objectContaining({ since: null }));
  });
});

const eventRow = (overrides: Record<string, unknown>) => ({
  id: 'e1',
  customerId: '1234567890',
  findingId: 'f1',
  type: 'opened',
  at: new Date('2026-10-08T17:00:00Z'),
  actor: 'madison',
  severity: 'warn',
  campaignId: 'c1',
  adGroupId: null,
  details: null,
  sweepId: 's1',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

describe('listHistory', () => {
  it('pages every event but the account changes, on the columns of the events table', async () => {
    h.listEvents.mockResolvedValue([eventRow({ id: 'e2', type: 'resolved', details: { reason: 'no longer detected' } }), eventRow({})]);
    h.countEvents.mockResolvedValue(212);
    h.findFindingsByIds.mockResolvedValue([findingRow({})]);
    const page = await listHistory({ ...query, days: 30, campaignId: '111', severity: 'warn', type: undefined });
    const filter = {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: new Date('2026-09-08T22:00:00Z'),
      campaignId: '111',
      adGroupId: undefined,
      severity: 'warn',
      type: undefined,
      withoutChanges: true,
    };
    expect(h.listEvents).toHaveBeenCalledWith(DB, { ...filter, limit: 25, offset: 50 });
    expect(h.countEvents).toHaveBeenCalledWith(DB, filter);
    expect(h.findFindingsByIds).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', ids: ['f1'] });
    expect(page.items.map((i) => [i.label, i.text])).toEqual([
      ['Back to normal', 'Bike bags is spending much faster than usual'],
      ['New problem', 'Bike bags is spending much faster than usual'],
    ]);
    expect(page.total).toBe(212);
  });
});

describe('listChanges', () => {
  const budgetChange = {
    operation: 'UPDATE',
    resourceType: 'CAMPAIGN_BUDGET',
    resourceName: 'customers/1/campaignBudgets/7',
    client: null,
    old: { amountMicros: '50000000' },
    new: { amountMicros: '65000000' },
  };
  const keywordAdded = {
    operation: 'CREATE',
    resourceType: 'AD_GROUP_CRITERION',
    resourceName: 'customers/1/adGroupCriteria/2~3',
    client: null,
  };
  const changeRow = (overrides: Record<string, unknown>) =>
    eventRow({ type: 'change', findingId: null, actor: 'mia@acme.example.com', details: { change: budgetChange }, ...overrides });

  beforeEach(() => {
    h.listEvents.mockResolvedValue([
      changeRow({}),
      changeRow({ id: 'e2', severity: 'info', campaignId: 'c9', adGroupId: 'g1', actor: null, details: { change: keywordAdded } }),
    ]);
    h.countEvents.mockResolvedValue(821);
    h.listChangeValues.mockResolvedValue([]);
    h.findLatestSnapshot.mockResolvedValue({ payload: { campaigns: [{ id: 'c1', name: 'Bike bags' }] } });
    h.listAdSetNames.mockResolvedValue(new Map([['g1', 'Rivals - Contoso']]));
  });
  it('reads only the Google account when the query names Google, and names a Meta change as Meta when both are read', async () => {
    await listChanges({ ...query, platform: 'google' });
    expect(h.listEvents).toHaveBeenCalledWith(DB, expect.objectContaining({ customerId: '1234567890' }));
    h.listEvents.mockResolvedValue([changeRow({ customerId: 'act_1234567890', campaignId: null })]);
    const page = await listChanges({ ...query });
    expect(page.items.map((change) => change.platform)).toEqual(['meta']);
  });
  it('writes each change as who did what and where, with its values and no severity', async () => {
    const page = await listChanges({ ...query });
    expect(h.listAdSetNames).toHaveBeenCalledWith({
      accountId: '65f000000000000000000a01',
      platformAdAccountId: '1234567890',
      platformAdSetIds: ['g1'],
    });
    expect(page.items).toEqual([
      {
        id: 'e1',
        platform: 'google',
        at: '2026-10-08T17:00:00.000Z',
        actor: 'mia@acme.example.com',
        text: 'mia@acme.example.com changed a campaign budget',
        campaign: 'Bike bags',
        adGroup: null,
        movesSpend: true,
        origin: 'staff',
        operation: 'UPDATE',
        resourceType: 'CAMPAIGN_BUDGET',
        client: null,
        fields: [{ label: 'amount', from: '50', to: '65' }],
        notes: [],
      },
      {
        id: 'e2',
        platform: 'google',
        at: '2026-10-08T17:00:00.000Z',
        actor: null,
        text: 'Someone created an ad group criterion',
        campaign: 'Campaign c9',
        adGroup: 'Rivals - Contoso',
        movesSpend: false,
        origin: 'platform',
        operation: 'CREATE',
        resourceType: 'AD_GROUP_CRITERION',
        client: null,
        fields: [],
        notes: [],
      },
    ]);
    expect(page.total).toBe(821);
  });
  it('writes a change imported from an export in the words and names of the export', async () => {
    const report = {
      key: 'k1',
      lines: ['1 budget amount increased', '  Budget amount changed from €50.00 to €65.00'],
      campaignName: 'Renamed since',
      adGroupName: null,
    };
    h.listEvents.mockResolvedValue([
      changeRow({
        actor: 'agency@example.com',
        details: { change: { operation: 'UPDATE', resourceType: null, resourceName: null, client: 'CHANGE_HISTORY_REPORT', report } },
      }),
    ]);
    const [item] = (await listChanges({ ...query })).items;
    expect(item).toMatchObject({
      text: 'agency@example.com: 1 budget amount increased',
      campaign: 'Renamed since',
      adGroup: null,
      client: 'CHANGE_HISTORY_REPORT',
      fields: [],
      notes: ['  Budget amount changed from €50.00 to €65.00'],
    });
  });
  it('narrows the page while the menus keep offering everything behind the dates and campaign', async () => {
    h.listChangeValues.mockImplementation(
      async (_db: unknown, { facet }: { facet: string }) =>
        ({ actor: ['agency@example.com'], resourceType: ['CAMPAIGN_BUDGET'], client: ['GOOGLE_ADS_API'] })[facet],
    );
    const page = await listChanges({
      ...query,
      campaignId: '111',
      actor: 'mia@acme.example.com',
      resourceType: 'CAMPAIGN_BUDGET',
      operation: 'UPDATE',
      client: 'GOOGLE_ADS_API',
      movesSpend: true,
      origin: 'platform',
    });
    const everything = {
      workspaceId: 'zernio',
      customerId: WATCHED,
      since: new Date('2026-10-01T22:00:00Z'),
      campaignId: '111',
      adGroupId: undefined,
      type: 'change',
      hideAutomation: true,
    };
    const filter = {
      ...everything,
      actor: 'mia@acme.example.com',
      origin: 'platform',
      change: { resourceType: 'CAMPAIGN_BUDGET', operation: 'UPDATE', client: 'GOOGLE_ADS_API' },
      severity: 'warn',
    };
    expect(h.listEvents).toHaveBeenCalledWith(DB, { ...filter, limit: 25, offset: 50 });
    expect(h.countEvents).toHaveBeenCalledWith(DB, filter);
    for (const facet of ['actor', 'resourceType', 'client']) expect(h.listChangeValues).toHaveBeenCalledWith(DB, { ...everything, facet });
    expect(page.options).toEqual({ actors: ['agency@example.com'], resourceTypes: ['CAMPAIGN_BUDGET'], clients: ['GOOGLE_ADS_API'] });
  });
  it('hides automation and test changes, list and menus, unless they are what is asked for', async () => {
    await listChanges({ ...query });
    expect(h.countEvents).toHaveBeenCalledWith(DB, expect.objectContaining({ hideAutomation: true }));
    h.countEvents.mockClear();
    h.listChangeValues.mockClear();
    await listChanges({ ...query, origin: 'automation' });
    expect(h.countEvents).toHaveBeenCalledWith(DB, expect.objectContaining({ origin: 'automation', hideAutomation: false }));
    expect(h.listChangeValues).toHaveBeenCalledWith(DB, expect.objectContaining({ hideAutomation: false }));
  });
  it('words a Meta change from its activity log and names it as it was then', async () => {
    h.listEvents.mockResolvedValue([
      changeRow({
        actor: 'Ana Example',
        details: {
          change: {
            ...budgetChange,
            activity: {
              eventType: 'update_ad_run_status',
              label: 'Ad status updated',
              objectName: 'Spring // Image // 1',
              campaignName: 'Spring',
              adSetName: 'Cyclists 25-45',
              automated: false,
              extra: null,
            },
          },
        },
      }),
    ]);
    const {
      items: [item],
    } = await listChanges({ ...query });
    expect(item).toMatchObject({
      text: 'Ana Example: Ad status updated, Spring // Image // 1',
      campaign: 'Spring',
      adGroup: 'Cyclists 25-45',
      origin: 'staff',
    });
  });
  it('asks for no severity unless only budget or bidding changes are wanted', async () => {
    await listChanges({ ...query });
    expect(h.countEvents).toHaveBeenCalledWith(DB, expect.not.objectContaining({ severity: expect.anything() }));
  });
  it('says who made each change: Google for its own clients and its names in an export, staff otherwise', async () => {
    h.listEvents.mockResolvedValue([
      changeRow({ details: { change: { ...budgetChange, client: 'GOOGLE_ADS_RECOMMENDATIONS' } } }),
      changeRow({
        id: 'e2',
        actor: 'Recommendations Auto-Apply',
        details: {
          change: {
            ...budgetChange,
            client: 'CHANGE_HISTORY_REPORT',
            report: { key: 'k', lines: ['Budget raised'], campaignName: null, adGroupName: null },
          },
        },
      }),
      changeRow({ id: 'e3', actor: 'agency@example.com', details: { change: { ...budgetChange, client: 'GOOGLE_ADS_WEB_CLIENT' } } }),
    ]);
    const page = await listChanges({ ...query });
    expect(page.items.map((item) => item.origin)).toEqual(['staff', 'platform', 'staff']);
  });
});

describe('exportChanges', () => {
  it('writes every change behind the filters as a CSV a spreadsheet opens, on the account clock', async () => {
    const budgetChange = {
      operation: 'UPDATE',
      resourceType: 'CAMPAIGN_BUDGET',
      resourceName: null,
      client: 'GOOGLE_ADS_API',
      old: { amountMicros: '50000000' },
      new: { amountMicros: '65000000' },
    };
    const report = {
      key: 'k1',
      lines: ['Off-topic: 1 negative phrase match keyword added to list', '  -"free bikes"'],
      campaignName: null,
      adGroupName: null,
    };
    h.listEvents.mockResolvedValue([
      eventRow({ type: 'change', findingId: null, actor: 'mia@acme.example.com', details: { change: budgetChange } }),
      eventRow({
        id: 'e2',
        type: 'change',
        findingId: null,
        severity: 'info',
        campaignId: null,
        actor: 'pat@acme.example.com',
        details: { change: { operation: 'CREATE', resourceType: null, resourceName: null, client: 'CHANGE_HISTORY_REPORT', report } },
      }),
    ]);
    h.findLatestSnapshot.mockResolvedValue({ payload: { campaigns: [{ id: 'c1', name: 'Bike bags' }] } });
    h.listAdSetNames.mockResolvedValue(new Map());
    const csv = await exportChanges({ workspaceId: 'zernio', days: 'all', actor: 'mia@acme.example.com', now: NOW });
    expect(h.listEvents).toHaveBeenCalledWith(
      DB,
      expect.objectContaining({ since: null, type: 'change', actor: 'mia@acme.example.com', limit: 1000 }),
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Date & time (Europe/Berlin),User,Campaign,Ad group,Change,Details,Action,Object,Tool,Made by,Budget or bidding',
      '2026-10-08 19:00:00,mia@acme.example.com,Bike bags,,mia@acme.example.com changed a campaign budget,amount: 50 → 65,Update,Campaign budget,Google ads API,Staff,yes',
      '2026-10-08 19:00:00,pat@acme.example.com,,,pat@acme.example.com: Off-topic: 1 negative phrase match keyword added to list,"  -""free bikes""",Create,,Change history report,Staff,no',
      '',
    ]);
  });
  it('writes the moments of the CSV in the clock of the page, and names it in the header', async () => {
    h.listEvents.mockResolvedValue([
      eventRow({
        type: 'change',
        findingId: null,
        details: { change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: null, client: null } },
      }),
    ]);
    h.findLatestSnapshot.mockResolvedValue(null);
    h.listAdSetNames.mockResolvedValue(new Map());
    const csv = await exportChanges({ workspaceId: 'zernio', days: 'all', timeZone: 'America/New_York', now: NOW });
    const [header, first] = csv.slice(1).split('\r\n');

    expect(header).toMatch(/^Date & time \(America\/New_York\),/);
    expect(first).toMatch(/^2026-10-08 13:00:00,/);
  });
  it('reads past the first thousand changes until none is left', async () => {
    const full = Array.from({ length: 1000 }, (_, index) =>
      eventRow({
        id: `e${index}`,
        type: 'change',
        findingId: null,
        details: { change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: null, client: null } },
      }),
    );
    h.listEvents.mockResolvedValueOnce(full).mockResolvedValueOnce(full.slice(0, 3));
    h.findLatestSnapshot.mockResolvedValue(null);
    h.listAdSetNames.mockResolvedValue(new Map());
    const csv = await exportChanges({ workspaceId: 'zernio', days: 7, now: NOW });
    expect(h.listEvents).toHaveBeenLastCalledWith(DB, expect.objectContaining({ limit: 1000, after: { at: full[999]!.at, id: 'e999' } }));
    expect(csv.trimEnd().split('\r\n')).toHaveLength(1004);
    // Exactly a thousand: the next read is empty, and the file has no more than them.
    h.listEvents.mockResolvedValueOnce(full).mockResolvedValueOnce([]);
    expect((await exportChanges({ workspaceId: 'zernio', days: 7, now: NOW })).trimEnd().split('\r\n')).toHaveLength(1001);
  });
  it('holds each change once, also when a check adds one while the file is made', async () => {
    const change = (id: string, minute: number) =>
      eventRow({
        id,
        at: new Date(NOW.getTime() - minute * 60_000),
        type: 'change',
        findingId: null,
        actor: `${id}@acme.example.com`,
        details: { change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: null, client: null } },
      });
    const stored = Array.from({ length: 1500 }, (_, index) => change(`e${index}`, index + 1));
    h.listEvents.mockImplementation(async (_db, { limit, offset = 0, after }) => {
      const from = after ? stored.findIndex(({ id }) => id === after.id) + 1 : offset;
      const read = stored.slice(from, from + limit);
      stored.unshift(change('new', 0));
      return read;
    });
    h.findLatestSnapshot.mockResolvedValue(null);
    h.listAdSetNames.mockResolvedValue(new Map());
    const csv = await exportChanges({ workspaceId: 'zernio', days: 7, now: NOW });
    const people = csv
      .trimEnd()
      .split('\r\n')
      .slice(1)
      .map((row) => row.split(',')[1]);
    expect(people).toHaveLength(1500);
    expect(new Set(people).size).toBe(1500);
  });
  it('gives no file when a later read fails', async () => {
    const full = Array.from({ length: 1000 }, (_, i) =>
      eventRow({
        id: `e${i}`,
        type: 'change',
        findingId: null,
        details: { change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: null, client: null } },
      }),
    );
    h.listEvents.mockResolvedValueOnce(full).mockRejectedValueOnce(new Error('the database went away'));
    h.findLatestSnapshot.mockResolvedValue(null);
    h.listAdSetNames.mockResolvedValue(new Map());
    await expect(exportChanges({ workspaceId: 'zernio', days: 7, now: NOW })).rejects.toThrow('the database went away');
  });
  it('asks once for the campaigns and for each ad group, and names every line alike', async () => {
    const event = (id: string, adGroupId: string) =>
      eventRow({
        id,
        type: 'change',
        findingId: null,
        campaignId: 'c1',
        adGroupId,
        details: { change: { operation: 'UPDATE', resourceType: 'CAMPAIGN', resourceName: null, client: null } },
      });
    const full = Array.from({ length: 1000 }, (_, i) => event(`a${i}`, i % 2 ? 's1' : 'gone'));
    h.listEvents
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([event('b1', 's1'), event('b2', 's2'), event('b3', 'gone')]);
    h.findLatestSnapshot.mockClear().mockResolvedValue({ payload: { campaigns: [{ id: 'c1', name: 'Bike bags' }] } });
    h.listAdSetNames
      .mockClear()
      .mockResolvedValueOnce(new Map([['s1', 'Cities']]))
      .mockResolvedValueOnce(new Map([['s2', 'Trails']]));
    const rows = (await exportChanges({ workspaceId: 'zernio', days: 7, now: NOW })).trimEnd().split('\r\n').slice(1);
    expect(h.findLatestSnapshot).toHaveBeenCalledOnce();
    expect(h.listAdSetNames.mock.calls.map(([{ platformAdSetIds }]) => platformAdSetIds)).toEqual([['gone', 's1'], ['s2']]);
    expect(rows.every((row) => row.includes(',Bike bags,'))).toBe(true);
    expect(rows.filter((row) => row.includes(',Cities,'))).toHaveLength(1001);
    expect(rows.filter((row) => row.includes(',Ad group gone,'))).toHaveLength(1001);
    expect(rows.filter((row) => row.includes(',Trails,'))).toHaveLength(1);
  });
});
