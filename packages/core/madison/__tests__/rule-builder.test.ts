import { afterEach, describe, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';

const h = vi.hoisted(() => ({ listAdObjects: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('../../zernio-api/ad-objects', () => ({ listAdObjects: h.listAdObjects }));
vi.mock('../user-rules/zernio-rules-api', async (original) => ({
  ...(await original<typeof import('../user-rules/zernio-rules-api')>()),
  ownRulesApis: () => ({ api: {}, v2: {} }),
}));

import { ruleDraftSchema, type RuleDraft } from '../user-rules/contract';
import { diagramOfDraft } from '../user-rules/draft-diagram';
import { diagramOf } from '../user-rules/rule-diagram';
import { listScopeObjects } from '../user-rules/scope-objects';

const [google] = madisonAccounts();
const caller = { workspaceId: google.workspaceId, email: 'person@example.com' };

const draft = (overrides: Record<string, unknown> = {}): RuleDraft =>
  ruleDraftSchema.parse({
    customerId: google.customerId,
    name: 'Spend watch',
    level: 'ad',
    every: '1h',
    match: 'all',
    conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
    confirmChecks: 2,
    ...overrides,
  });

afterEach(() => {
  vi.unstubAllEnvs();
  h.listAdObjects.mockReset();
});

describe('the preview of a draft', () => {
  it('draws what a save would send: schedule, quiet hours, scope, conditions and the alert', () => {
    const diagram = diagramOfDraft(
      draft({
        quietHours: { from: '22:00', to: '06:00' },
        scope: { campaignIds: ['1', '2'], excludedCampaignIds: ['3'], adSetIds: ['4'], adIds: [] },
      }),
    );
    expect(diagram).toMatchObject({
      quietHours: { from: '22:00', to: '06:00' },
      campaigns: 2,
      // The id filters are the scope, not filters that the page cannot show.
      hiddenFilters: 0,
      scope: { excludedCampaigns: 1, adSets: 1, ads: 0 },
      notifies: true,
      changes: [],
      approval: null,
    });
    expect(diagram.view.every).toBe('1h');
  });

  it('shows that a rule which changes ads asks first, without a name yet, and its limits', () => {
    const diagram = diagramOfDraft(
      draft({
        level: 'campaign',
        change: { step: { type: 'ads.pause' }, approval: 'ask', cooldown: '1d', maxChangesPerDay: 3 },
      }),
    );
    expect(diagram.approval).toEqual({ to: [], expiresIn: '1d' });
    expect(diagram.changes).toEqual([{ type: 'ads.pause' }]);
    expect(diagram.limits).toMatchObject({ cooldown: '1d', maxChangesPerDay: 3 });
  });
});

describe('the diagram of a rule with id filters', () => {
  const body = (filters: unknown[]) => ({
    trigger: { type: 'schedule', every: '1h' },
    subjects: { each: 'ad', adAccounts: [], filters },
    conditions: { all: [{ metric: 'spend', window: 'today', op: '>', value: 1 }] },
    alert: { confirmChecks: 1 },
    steps: [],
    limits: null,
  });

  it('draws the filters of the scope once, as the scope, and none of them as a filter the page cannot show', () => {
    const diagram = diagramOf(
      body([
        { field: 'name', op: 'contains', value: 'Brand' },
        { field: 'campaign_id', op: 'not_in', values: ['1', '2'] },
        { field: 'ad_id', op: 'in', values: ['3'] },
      ]) as never,
    );
    expect(diagram.view.filters).toEqual([{ field: 'name', op: 'contains', value: 'Brand' }]);
    expect(diagram.hiddenFilters).toBe(0);
    expect(diagram.scope).toEqual({ excludedCampaigns: 2, adSets: 0, ads: 1 });
  });

  it('does not call another operator a scope: it stays a filter that only Zernio shows', () => {
    const diagram = diagramOf(body([{ field: 'adset_id', op: 'not_in', values: ['1'] }]) as never);
    expect(diagram.scope).toEqual({ excludedCampaigns: 0, adSets: 0, ads: 0 });
    expect(diagram.view.filters).toHaveLength(1);
  });
});

describe('listScopeObjects', () => {
  const ask = (level: 'campaign' | 'adSet' | 'ad') => listScopeObjects({ caller, customerId: google.customerId, level });

  it('lists the campaigns by name, and ad sets with the name of their campaign', async () => {
    h.listAdObjects.mockImplementation(async (_api: unknown, { level }: { level: string }) =>
      level === 'campaign'
        ? [
            { id: '2', name: 'Summer', status: 'active', adSetId: null, campaignId: null },
            { id: '1', name: 'Brand', status: 'active', adSetId: null, campaignId: null },
          ]
        : [
            { id: '20', name: null, status: 'active', adSetId: null, campaignId: '2' },
            { id: '10', name: 'Core', status: 'active', adSetId: null, campaignId: '1' },
          ],
    );
    expect((await ask('campaign')).objects).toEqual([
      { id: '1', name: 'Brand', campaign: null },
      { id: '2', name: 'Summer', campaign: null },
    ]);
    expect(await ask('adSet')).toEqual({
      objects: [
        // No name in Zernio: the id stands for it, and sorts as a name.
        { id: '20', name: '20', campaign: 'Summer' },
        { id: '10', name: 'Core', campaign: 'Brand' },
      ],
      cut: false,
    });
  });

  it('refuses an ad account that Madison does not watch', async () => {
    await expect(listScopeObjects({ caller, customerId: 'not-mine', level: 'campaign' })).rejects.toMatchObject({ param: 'customerId' });
    expect(h.listAdObjects).not.toHaveBeenCalled();
  });
});
