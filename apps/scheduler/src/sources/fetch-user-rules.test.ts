import { describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { madisonConfig } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { fetchUserRules } from './fetch-user-rules';
import type { SourceContext } from './types';

const NOW = new Date('2026-11-12T10:07:00Z');
const rule = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Rule ${id}`,
  enabled: true,
  level: 'campaign',
  actions: [{ type: 'notify' }],
  ...overrides,
});
const alert = (ruleId: string, objectId: string) => ({
  ruleId,
  objectId,
  severity: 'warning',
  openedAt: '2026-11-12T07:00:00.000Z',
  lastEvaluatedAt: '2026-11-12T10:00:00.000Z',
});
const run = (matched: unknown[]) => ({
  ranAt: '2026-11-12T10:00:00.000Z',
  outcome: 'triggered',
  evaluation: { today: '2026-11-12', matched },
});
const conditions = [{ metric: 'spend', window: 'last_3d', actual: 120 }];

function contextWith({
  rules,
  alerts = [],
  runs = {},
  unfollowed = [],
}: {
  rules: unknown[];
  alerts?: unknown[];
  runs?: Record<string, unknown[]>;
  unfollowed?: string[];
}) {
  const paths: string[] = [];
  const get = async <T>(path: string, params: Record<string, string | undefined>, schema: ZodType<T>): Promise<T> => {
    paths.push(path);
    if (path.endsWith('/runs')) return schema.parse({ runs: runs[path.split('/').at(-2)!] ?? [] });
    if (path.endsWith('/alerts')) return schema.parse({ alerts, nextCursor: null });
    return schema.parse({ rules: rules.slice(Number(params.skip)) });
  };
  const context: SourceContext = {
    kind: 'hourly',
    client: { get },
    config: madisonConfig(),
    now: NOW,
    clock: accountClock({ now: NOW, timeZone: madisonConfig().timeZone }),
    logger: { info: vi.fn(), warn: vi.fn() },
    sleep: async () => {},
    changeEventCursor: null,
    readOwnRuleIds: async () => ({ own: 'zero-delivery' }),
    unfollowedRuleIds: new Set(unfollowed),
  };
  return { context, paths };
}

describe('fetchUserRules', () => {
  it('keeps what a condition compares with and whether it held', async () => {
    const read = [{ metric: 'spend', window: 'yesterday', op: '>=', value: 2, compareTo: 'usual', actual: 2.15, met: true }];
    const { context } = contextWith({
      rules: [rule('mine')],
      alerts: [alert('mine', 'c1')],
      runs: { mine: [run([{ id: 'c1', name: 'Brand', conditions: read }])] },
    });
    const [mine] = await fetchUserRules.fetch(context, {});
    expect(mine!.today).toBe('2026-11-12');
    expect(mine!.openAlerts[0]!.conditions).toEqual([
      { metric: 'spend', window: 'yesterday', compareTo: 'usual', actual: 2.15, met: true },
    ]);
  });

  it("reads the open alerts of people's enabled rules only, with the last run of each rule that has one", async () => {
    const { context, paths } = contextWith({
      rules: [
        rule('own'),
        rule('mine', { actions: [{ type: 'notify' }, { type: 'pause' }] }),
        rule('quiet'),
        rule('off', { enabled: false }),
      ],
      alerts: [alert('own', 'c1'), alert('mine', 'c1'), alert('mine', 'c2'), alert('off', 'c1')],
      runs: { mine: [run([{ id: 'c1', name: 'Brand', conditions }])] },
    });
    expect(await fetchUserRules.fetch(context, {})).toEqual([
      {
        ruleId: 'mine',
        name: 'Rule mine',
        level: 'campaign',
        changes: ['pause'],
        today: '2026-11-12',
        openAlerts: [
          {
            objectId: 'c1',
            objectName: 'Brand',
            campaignId: 'c1',
            campaignName: 'Brand',
            severity: 'warning',
            openedAt: '2026-11-12T07:00:00.000Z',
            matched: true,
            conditions,
          },
          {
            objectId: 'c2',
            objectName: null,
            campaignId: 'c2',
            campaignName: null,
            severity: 'warning',
            openedAt: '2026-11-12T07:00:00.000Z',
            matched: false,
            conditions: [],
          },
        ],
      },
    ]);
    expect(paths).toEqual(['/api/v1/ads/rules', '/api/v1/ads/rules/alerts', '/api/v1/ads/rules/mine/runs']);
  });

  it('takes the campaign of an ad from the last run, and has none for an ad it did not match', async () => {
    const { context } = contextWith({
      rules: [rule('mine', { level: 'ad' })],
      alerts: [alert('mine', 'a1'), alert('mine', 'a2')],
      runs: { mine: [run([{ id: 'a1', name: 'Ad 1', campaignId: 'c1', campaignName: 'Brand', conditions }])] },
    });
    const [state] = await fetchUserRules.fetch(context, {});
    expect(state.openAlerts.map(({ campaignId, campaignName }) => [campaignId, campaignName])).toEqual([
      ['c1', 'Brand'],
      [null, null],
    ]);
  });

  it('keeps every open alert, as not matched, when the last run failed', async () => {
    const { context } = contextWith({
      rules: [rule('mine')],
      alerts: [alert('mine', 'c1')],
      runs: { mine: [{ ranAt: '2026-11-12T10:00:00.000Z', outcome: 'failed', evaluation: null }] },
    });
    expect((await fetchUserRules.fetch(context, {}))[0].openAlerts).toMatchObject([{ objectId: 'c1', matched: false }]);
  });

  it('leaves out a rule that a person switched off on the Rules page, and reads no alert when it was the only one', async () => {
    const { context, paths } = contextWith({
      rules: [rule('mine'), rule('ignored')],
      alerts: [alert('mine', 'c1'), alert('ignored', 'c1')],
      unfollowed: ['ignored'],
    });
    expect((await fetchUserRules.fetch(context, {})).map(({ ruleId }) => ruleId)).toEqual(['mine']);
    const alone = contextWith({ rules: [rule('ignored')], alerts: [alert('ignored', 'c1')], unfollowed: ['ignored'] });
    expect(await fetchUserRules.fetch(alone.context, {})).toEqual([]);
    expect(alone.paths).toEqual(['/api/v1/ads/rules']);
    expect(paths).not.toContain('/api/v1/ads/rules/ignored/runs');
  });

  it('reads no alerts on an account where nobody made a rule', async () => {
    const { context, paths } = contextWith({ rules: [rule('own')] });
    expect(await fetchUserRules.fetch(context, {})).toEqual([]);
    expect(paths).toEqual(['/api/v1/ads/rules']);
  });
});
