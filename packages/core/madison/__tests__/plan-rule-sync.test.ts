import { describe, expect, it } from 'vitest';
import {
  adRuleActionsSchema,
  adRuleConditionsSchema,
  adRuleFiltersSchema,
  adRuleLifecycleSchema,
  adRuleScheduleSchema,
} from '@madison/core/ad-rules';
import { madisonAccounts, madisonConfig } from '../config';
import type { RuleIds } from '../repositories/own-rules.repository';
import { checkOf, madisonRules, type MadisonRuleDefinition } from '../rules/definitions';
import { planRuleSync, type StoredRule } from '../rules/plan-rule-sync';

const definitions = madisonRules(madisonConfig());
const drift = definitions.find(({ checkKey, variant }) => checkKey === 'cpc-drift' && variant === null)!;

let sequence = 0;

/** The rule as the API stores and lists it: the body through the schemas its routes parse with, in `serializeAdRule`'s shape. */
function storedOf({ body }: MadisonRuleDefinition, overrides: Partial<StoredRule> = {}): StoredRule {
  sequence += 1;
  const schedule = adRuleScheduleSchema.parse(body.schedule);
  return {
    id: sequence.toString(16).padStart(24, '0'),
    name: body.name,
    level: body.level,
    filters: adRuleFiltersSchema.parse(body.filters ?? []),
    conditions: adRuleConditionsSchema.parse(body.conditions),
    lifecycle: adRuleLifecycleSchema.parse(body.lifecycle),
    actions: adRuleActionsSchema.parse(body.actions),
    schedule: { everyMinutes: schedule.times ? null : (schedule.everyMinutes ?? 60), times: schedule.times ?? null },
    cooldownMinutes: body.cooldownMinutes,
    enabled: true,
    createdAt: new Date(Date.UTC(2026, 10, 1, 0, sequence)).toISOString(),
    ...overrides,
  };
}

/** What madison_own_rules holds for these rules: each id with its definition's check. */
const idsOf = (...rules: Array<[StoredRule, MadisonRuleDefinition]>): RuleIds =>
  Object.fromEntries(rules.map(([rule, definition]) => [rule.id, checkOf(definition)]));
const idsOfAll = (stored: StoredRule[], rules = definitions): RuleIds =>
  idsOf(...stored.map((rule, index): [StoredRule, MadisonRuleDefinition] => [rule, rules[index]]));

describe('planRuleSync', () => {
  it('leaves every rule alone when the account already holds the definitions as the API stores them', () => {
    for (const config of madisonAccounts()) {
      const rules = madisonRules(config);
      const stored = rules.map((rule) => storedOf(rule));
      expect(planRuleSync({ definitions: rules, stored, ownIds: idsOfAll(stored, rules) })).toEqual([]);
    }
  });

  it("creates what is missing and ignores rules that are not Madison's", () => {
    const mine = storedOf(drift, { name: 'Pause losers' });
    const steps = planRuleSync({ definitions: [drift], stored: [mine], ownIds: {} });
    expect(steps).toEqual([{ kind: 'create', check: 'cpc-drift', name: drift.body.name, body: drift.body }]);
  });

  it("never touches a person's rule, also when its name looks like Madison's or is exactly one of Madison's", () => {
    for (const config of madisonAccounts()) {
      const rules = madisonRules(config);
      const own = rules.map((rule) => storedOf(rule));
      const people = [
        storedOf(rules[0], { name: '99 - (Google) My own rule' }),
        storedOf(rules[0], { name: '3 - (Meta) Pause losers', actions: [{ type: 'pause' }] }),
        storedOf(rules[0], { name: 'Madison: pause the bad ones' }),
        storedOf(rules[0], { name: rules[0].body.name, cooldownMinutes: 30 }),
      ];
      expect(planRuleSync({ definitions: rules, stored: [...people, ...own], ownIds: idsOfAll(own, rules) })).toEqual([]);
      // With none of Madison's rules left, it makes them again and still leaves the others alone.
      expect(planRuleSync({ definitions: rules, stored: people, ownIds: idsOfAll(own, rules) }).map(({ kind }) => kind)).toEqual(
        rules.filter(({ checkKey }) => checkKey !== 'cpc-blowout').map(() => 'create'),
      );
    }
  });

  it('makes no new click price rule, and one that is there stays and follows its definition', () => {
    const blowout = definitions.find(({ checkKey }) => checkKey === 'cpc-blowout')!;
    expect(planRuleSync({ definitions: [blowout], stored: [], ownIds: {} })).toEqual([]);
    const there = storedOf(blowout);
    expect(planRuleSync({ definitions: [blowout], stored: [there], ownIds: idsOf([there, blowout]) })).toEqual([]);
    const older = storedOf(blowout, { cooldownMinutes: 30 });
    expect(planRuleSync({ definitions: [blowout], stored: [older], ownIds: idsOf([older, blowout]) })).toEqual([
      expect.objectContaining({ kind: 'update', ruleId: older.id }),
    ]);
  });

  it('renames a rule under another name in place, sending the name alone so its alerts stay', () => {
    const stored = definitions.map((rule) =>
      storedOf(rule, rule.checkKey === 'zero-delivery' ? { name: '1 - (Google) No impressions in the last 3 hours' } : {}),
    );
    const renamed = stored.find(({ name }) => name.startsWith('1 - '))!;
    expect(planRuleSync({ definitions, stored, ownIds: idsOfAll(stored) })).toEqual([
      {
        kind: 'rename',
        ruleId: renamed.id,
        from: '1 - (Google) No impressions in the last 3 hours',
        name: '1 - (Google) No impressions for 3 hours or all of yesterday',
      },
    ]);
  });

  it('updates only the rule whose definition differs', () => {
    const stored = definitions.map((rule) => storedOf(rule, rule === drift ? { cooldownMinutes: 60 } : {}));
    const steps = planRuleSync({ definitions, stored, ownIds: idsOfAll(stored) });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      kind: 'update',
      name: drift.body.name,
      changes: { cooldownMinutes: 0, conditions: drift.body.conditions },
    });
    expect(steps[0]).not.toHaveProperty('changes.accountId');
  });

  it('keeps the oldest of a rule two syncs created at once and disables the other, whichever order the list comes in', () => {
    const older = storedOf(drift);
    const newer = storedOf(drift);
    for (const stored of [
      [older, newer],
      [newer, older],
    ]) {
      expect(planRuleSync({ definitions: [drift], stored, ownIds: idsOf([older, drift], [newer, drift]) })).toEqual([
        { kind: 'disable', ruleId: newer.id, name: drift.body.name },
      ]);
    }
  });

  it('keeps the enabled copy over a disabled one, and disables a Madison rule no definition names', () => {
    const disabled = storedOf(drift, { enabled: false });
    const enabled = storedOf(drift);
    const retired = storedOf(drift, { name: '99 - (Google) A check Madison dropped' });
    const ownIds = { ...idsOf([disabled, drift], [enabled, drift]), [retired.id]: 'dropped-check' };
    expect(planRuleSync({ definitions: [drift], stored: [disabled, enabled, retired], ownIds })).toEqual([
      { kind: 'disable', ruleId: retired.id, name: retired.name },
    ]);
  });
});
