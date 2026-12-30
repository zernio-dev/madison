import { describe, expect, it } from 'vitest';

import { type MadisonConfig, madisonAccounts } from '../config';
import { checkOf, madisonRules } from '../rules/definitions';
import type { StoredRule } from '../rules/plan-rule-sync';
import { markOf } from '../rules/plan-rule-sync';
import { changesAlerts, planAlerts as plan } from '../services/update-own-alerts';

// Which of Madison's own alerts at Zernio follow a change of the settings, and which stay.

const before = madisonAccounts()[0]!;
const later: MadisonConfig = { ...before, rulesRunAt: '03:00' };

const storedOf = (config: MadisonConfig): StoredRule[] =>
  madisonRules(config).map(({ body }, index) => ({
    id: `rule-${index}`,
    name: body.name,
    level: body.level,
    filters: body.filters ?? [],
    conditions: body.conditions,
    lifecycle: body.lifecycle,
    actions: body.actions,
    schedule: { times: null, everyMinutes: null, ...body.schedule },
    cooldownMinutes: body.cooldownMinutes,
    enabled: body.enabled,
    createdAt: '2026-12-01T00:00:00.000Z',
  }));
const idsOf = (config: MadisonConfig) => Object.fromEntries(madisonRules(config).map((rule, index) => [`rule-${index}`, checkOf(rule)]));
const stored = storedOf(before);
const ownIds = idsOf(before);
const planAlerts = (input: Omit<Parameters<typeof plan>[0], 'written'> & { written?: Record<string, string[]> }) =>
  plan({ written: {}, ...input });
const daily = stored.filter(({ schedule }) => schedule.times);

describe('the alerts that follow a change of the settings', () => {
  it('changes only the alerts that the new time is for, and they still only notify', () => {
    const { change, kept } = planAlerts({ before, after: later, stored, ownIds });
    expect(daily.length).toBeGreaterThan(0);
    expect(daily.length).toBeLessThan(stored.length);
    expect(change.map(({ ruleId }) => ruleId).toSorted()).toEqual(daily.map(({ id }) => id).toSorted());
    for (const { changes } of change) expect(changes.actions).toEqual([{ type: 'notify' }]);
    expect(kept).toEqual([]);
  });

  it('leaves and names an alert that a person changed, turned off or renamed', () => {
    const [limits, off, renamed] = daily;
    const byPerson = stored.map((rule) => {
      if (rule.id === limits!.id) return { ...rule, cooldownMinutes: 90 };
      if (rule.id === off!.id) return { ...rule, enabled: false };
      return rule.id === renamed!.id ? { ...rule, name: 'My own name' } : rule;
    });
    const { change, kept } = planAlerts({ before, after: later, stored: byPerson, ownIds });
    expect(kept.toSorted()).toEqual([limits!.name, off!.name, 'My own name'].toSorted());
    const touched = change.map(({ ruleId }) => ruleId);
    for (const { id } of [limits!, off!, renamed!]) expect(touched).not.toContain(id);
    expect(change).toHaveLength(daily.length - 3);
  });

  it('never touches a rule that is not its own, also with the name and the body of one of its own', () => {
    const person = { ...daily[0]!, id: 'person', actions: [{ type: 'pause' }] };
    const { change, kept } = planAlerts({ before, after: later, stored: [...stored, person], ownIds });
    expect(change.map(({ ruleId }) => ruleId)).not.toContain('person');
    expect(kept).toEqual([]);
    expect(planAlerts({ before, after: later, stored, ownIds: {} })).toMatchObject({ change: [], kept: [] });
  });

  it('does only what is left when the same change is asked for again', () => {
    const done = daily[0]!.id;
    const half = stored.map((rule) => (rule.id === done ? storedOf(later).find(({ id }) => id === done)! : rule));
    const { change, kept } = planAlerts({ before, after: later, stored: half, ownIds });
    expect(change).toHaveLength(daily.length - 1);
    expect(change.map(({ ruleId }) => ruleId)).not.toContain(done);
    expect(kept).toEqual([]);
    expect(planAlerts({ before, after: later, stored: storedOf(later), ownIds })).toMatchObject({ change: [], kept: [] });
  });

  it('knows its own alerts after a stop half way, also when the next save has another value or the old one', () => {
    const done = daily[0]!.id;
    const { marks } = planAlerts({ before, after: later, stored, ownIds });
    const half = stored.map((rule) => (rule.id === done ? storedOf(later).find(({ id }) => id === done)! : rule));
    const other: MadisonConfig = { ...before, rulesRunAt: '04:00' };
    const another = planAlerts({ before, after: other, stored: half, ownIds, written: marks });
    expect(another.kept).toEqual([]);
    expect(another.change).toHaveLength(daily.length);
    const back = planAlerts({ before, after: before, stored: half, ownIds, written: marks });
    expect(back.change.map(({ ruleId }) => ruleId)).toEqual([done]);
    // A person's change of the same alert after that is a person's.
    const person = half.map((rule) => (rule.id === done ? { ...rule, cooldownMinutes: 90 } : rule));
    expect(planAlerts({ before, after: other, stored: person, ownIds, written: marks }).kept).toEqual([daily[0]!.name]);
  });

  it('says that open alerts close only when the alerts look for something else', () => {
    expect(planAlerts({ before, after: later, stored, ownIds }).closes).toBe(false);
    const spike = before.checks['cpc-blowout'];
    const looks = { ...before, checks: { ...before.checks, 'cpc-blowout': { ...spike, ratio: spike.ratio * 2 } } } as MadisonConfig;
    expect(planAlerts({ before, after: looks, stored, ownIds }).closes).toBe(true);
    expect(markOf(stored[0]!)).toBe(markOf({ ...stored[0]!, id: 'other' } as StoredRule));
  });

  it('asks for nothing when the alerts stay the same', () => {
    expect(changesAlerts(before, later)).toBe(true);
    expect(changesAlerts(before, { ...before })).toBe(false);
  });
});
