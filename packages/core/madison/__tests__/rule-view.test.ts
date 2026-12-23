import { describe, expect, it } from 'vitest';
import { madisonAccounts } from '../config';
import { madisonRules } from '../rules/definitions';
import { durationOfMinutes, groupOf, type ViewGroup, viewOfZernioRule } from '../setup/rule-view';

const leaves = (group: ViewGroup | null): number =>
  group ? group.items.reduce((sum, item) => sum + ('match' in item ? leaves(item) : 1), 0) : 0;
const metricsIn = (value: unknown) => (JSON.stringify(value ?? null).match(/"metric"/g) ?? []).length;

describe('viewOfZernioRule', () => {
  it('keeps every condition of every rule that Madison wants, on both platforms', () => {
    for (const config of madisonAccounts()) {
      for (const { body } of madisonRules(config)) {
        const view = viewOfZernioRule(body);
        expect(leaves(view.conditions), body.name).toBe(metricsIn(body.conditions));
        expect(leaves(view.hold), body.name).toBe(metricsIn(body.lifecycle.hold));
        expect(leaves(view.critical), body.name).toBe(metricsIn(body.lifecycle.critical));
        expect(view.otherActions).toEqual([]);
        expect(view.filters).toHaveLength(body.filters?.length ?? 0);
        expect(view.every !== null || view.times.length > 0, body.name).toBe(true);
      }
    }
  });

  it('turns minutes into the durations that the page words', () => {
    expect([
      durationOfMinutes(60),
      durationOfMinutes(90),
      durationOfMinutes(360),
      durationOfMinutes(1440),
      durationOfMinutes(2880),
    ]).toEqual(['1h', '90m', '6h', '1d', '2d']);
  });

  it("keeps what it cannot read in its place, in Zernio's own words, and never throws on a body it does not know", () => {
    const spend = { metric: 'spend', window: 'today', op: '>', value: 5 };
    expect(groupOf({ all: [{ ...spend, op: '!=' }, spend, 'x', { not: spend }, { any: [] }] })).toEqual({
      match: 'all',
      items: [
        { unknown: 'spend != 5, window today' },
        spend,
        { unknown: 'x' },
        { unknown: 'not {"metric":"spend","window":"today","op":">","value":5}' },
        { match: 'any', items: [] },
      ],
    });
    // Half read: the part that Madison does not know stands next to the rest.
    expect(groupOf({ any: [{ ...spend, model: 'first_touch', compareTo: null }], min: 2 })).toEqual({
      match: 'all',
      items: [{ match: 'any', items: [{ ...spend, more: 'model first_touch' }] }, { unknown: 'min 2' }],
    });
    expect(groupOf({ all: [spend], min: 2 })).toEqual({ match: 'all', items: [spend, { unknown: 'min 2' }] });
    expect(groupOf({ all: [spend, {}] })).toEqual({ match: 'all', items: [spend, { unknown: '{}' }] });
    expect(
      groupOf({
        all: [
          { ...spend, of: 'peak' },
          { ...spend, value: '5' },
        ],
      })?.items,
    ).toEqual([{ unknown: 'spend > 5, window today, of peak' }, { unknown: 'spend > 5, window today' }]);
    expect(groupOf(null)).toBeNull();
    expect(groupOf({})).toBeNull();
    expect(
      viewOfZernioRule({ level: 'ad', conditions: 5, actions: 'no', schedule: {}, cooldownMinutes: 0, enabled: false, filters: 'x' }),
    ).toMatchObject({
      every: null,
      times: [],
      filters: [],
      conditions: { match: 'all', items: [{ unknown: '5' }] },
      cooldown: null,
      enabled: false,
      otherActions: [],
    });
  });
});
