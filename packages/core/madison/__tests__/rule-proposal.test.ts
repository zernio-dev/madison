import { describe, expect, it } from 'vitest';
import { checkRuleProposal } from '../../../chat-tools/src/rule-proposal.ts';
import { earlierCopy, proposedRule, type RuleCondition, type RuleDraft, type UserRule } from '../user-rules/contract';

const alert = {
  why: 'Spend doubled last week.',
  customerId: '1',
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
};
const limits = { cooldown: '1d', maxChangesPerDay: 3 };
const percent = { direction: 'increase', percent: 20, limit: 80 };
const acting = (step: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
  ...alert,
  change: { step, ...limits, ...overrides },
});

describe('a rule that Madison proposes', () => {
  it('opens as a draft that asks before each change', () => {
    expect(proposedRule(alert)).toEqual({
      why: alert.why,
      draft: {
        customerId: '1',
        name: 'Spend watch',
        level: 'campaign',
        every: '1h',
        times: [],
        scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
        quietHours: null,
        filters: [],
        match: 'all',
        conditions: alert.conditions,
        confirmChecks: 1,
        change: null,
      },
    });
    expect(proposedRule(acting({ type: 'ads.pause' }))?.draft.change).toEqual({ step: { type: 'ads.pause' }, approval: 'ask', ...limits });
  });

  it.each<[string, Record<string, unknown>, boolean]>([
    ['an alert', alert, true],
    ['every field', { ...alert, campaignName: 'Brand', match: 'any', confirmChecks: 5 }, true],
    ['a pause', acting({ type: 'ads.pause' }), true],
    ['a budget by a percentage', acting({ type: 'ads.change_budget', ...percent }), true],
    ['an exact budget', acting({ type: 'ads.set_budget', amount: 5 }), true],
    ['a target by a percentage', acting({ type: 'ads.change_target', target: 'roas', ...percent }), true],
    ['an exact target', acting({ type: 'ads.set_target', target: 'cpa', amount: 5 }), true],
    ['a bid by a percentage', acting({ type: 'ads.change_bid', ...percent }), true],
    ['an exact bid', acting({ type: 'ads.set_bid', amount: 5 }), true],
    ['a change that is null', { ...alert, change: null }, true],
    ['a field that a proposal does not have', { ...alert, active: true, approval: 'automatic', platform: 'google' }, true],
    ['a metric name of 60 characters', { ...alert, conditions: [{ ...alert.conditions[0], metric: 'm'.repeat(60) }] }, true],
    ['a longer metric name', { ...alert, conditions: [{ ...alert.conditions[0], metric: 'm'.repeat(61) }] }, false],
    ['a change in words', { ...alert, change: 'pause' }, false],
    ['a say in who approves', acting({ type: 'ads.pause' }, { approval: 'automatic' }), false],
    ['a level that does not exist', { ...alert, level: 'account' }, false],
    ['no reason', { ...alert, why: undefined }, false],
    ['a blank reason', { ...alert, why: '  ' }, false],
    ['a reason that is too long', { ...alert, why: 'w'.repeat(401) }, false],
    ['a name that is too long', { ...alert, name: 'n'.repeat(201) }, false],
    ['an amount of zero', acting({ type: 'ads.set_budget', amount: 0 }), false],
    ['six checks in a row', { ...alert, confirmChecks: 6 }, false],
    ['no conditions', { ...alert, conditions: [] }, false],
    ['a schedule in words', { ...alert, every: 'hourly' }, false],
    ['a comparison the form does not have', { ...alert, conditions: [{ ...alert.conditions[0], op: 'top' }] }, false],
    ['a negative limit', { ...alert, conditions: [{ ...alert.conditions[0], value: -1 }] }, false],
    ['a change the form does not have', acting({ type: 'ads.duplicate' }), false],
    ['a percentage without its stop amount', acting({ type: 'ads.change_budget', direction: 'increase', percent: 20 }), false],
    ['a decrease above 90 percent', acting({ type: 'ads.change_budget', ...percent, direction: 'decrease', percent: 95 }), false],
    ['no wait between changes', acting({ type: 'ads.pause' }, { cooldown: undefined }), false],
    ['a wait under a day', acting({ type: 'ads.pause' }, { cooldown: '23h' }), false],
    ['a wait of 24 hours', acting({ type: 'ads.pause' }, { cooldown: '24h' }), true],
    ['a wait under the schedule', { ...acting({ type: 'ads.pause' }), every: '7d' }, false],
    ['no changes a day', acting({ type: 'ads.pause' }, { maxChangesPerDay: undefined }), false],
    ['a change on keywords', { ...acting({ type: 'ads.pause' }), level: 'keyword' }, false],
    ['twice the usual', { ...alert, conditions: [{ ...alert.conditions[0], compareTo: 'usual', value: 2 }] }, true],
    ['a window to compare with', { ...alert, conditions: [{ ...alert.conditions[0], compareTo: 'last_7d', value: 1.5 }] }, true],
    ['a comparison in words', { ...alert, conditions: [{ ...alert.conditions[0], compareTo: 'the usual' }] }, false],
  ])('is judged the same by the service and the app: %s', (_name, input, valid) => {
    expect(checkRuleProposal(input) === null).toBe(valid);
    expect(proposedRule(input) !== null).toBe(valid);
  });
});

describe('an earlier copy of a proposed rule', () => {
  const draftOf = (input: Record<string, unknown>): RuleDraft => proposedRule(input)!.draft;
  const proposed = draftOf(acting({ type: 'ads.change_budget', ...percent }));
  const found = (saved: Partial<RuleDraft> | null, rule: Partial<UserRule> = {}) => {
    const draft = saved && { ...proposed, ...saved };
    return (
      earlierCopy({ draft: proposed, rules: [{ customerId: '1', name: draft?.name ?? 'Other', draft, ...rule } as UserRule] }) !== null
    );
  };

  it.each<[string, boolean, boolean]>([
    ['the same rule', found({}), true],
    [
      'another name, schedule and limits',
      found({ name: 'Other', every: '1d', change: { ...proposed.change!, approval: 'automatic', cooldown: '7d', maxChangesPerDay: 1 } }),
      true,
    ],
    ['another name, and "any" of its one condition', found({ name: 'Other', match: 'any' }), true],
    ['the same name on another rule', found({ conditions: [{ metric: 'cpa', window: 'last_7d', op: '<', value: 1 }] }), true],
    ['the same name on a rule that the form cannot read', found(null, { name: proposed.name }), true],
    ['another name and another limit', found({ name: 'Other', conditions: [{ ...proposed.conditions[0], value: 101 }] }), false],
    ['another name and another change', found({ name: 'Other', change: null }), false],
    ['another name and other campaigns', found({ name: 'Other', filters: [{ field: 'name', op: 'contains', value: 'Brand' }] }), false],
    ['another ad account', found({}, { customerId: '2' }), false],
    ['a rule that the form cannot read', found(null), false],
  ])('%s', (_name, actual, expected) => expect(actual).toBe(expected));

  it('does not depend on the order of the fields', () => {
    const { level, conditions, ...rest } = proposed;
    // A proposal's conditions are flat: no group.
    const [{ value, ...condition }] = conditions as RuleCondition[];
    expect(found({ ...rest, conditions: [{ value, ...condition }], level, name: 'Other' })).toBe(true);
  });
});
