// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { automationSchema, fieldsOf, toUserRule } from '@madison/core/madison/user-rules/automation-body';
import type { RuleAccount, RuleMatch } from '@madison/core/madison/user-rules/contract';
import { ConditionsField } from './ConditionsField';
import { type ConditionItemValues, draftOf, initialForm } from './rule-form';

/** The condition editor of the rule form, and the way back: every shape of Zernio's condition tree loads into the form and saves equal. */

const ACCOUNT: RuleAccount = {
  customerId: '1234567890',
  platform: 'google',
  options: {
    every: ['1h'],
    filterOps: ['contains'],
    levels: [
      {
        level: 'campaign',
        metrics: ['spend', 'cpc', 'ctr', 'impressions', 'day_of_month'],
        windows: ['today', 'yesterday', 'last_3d', 'last_7d', 'last_complete_hour'],
        changes: ['ads.pause'],
        filterFields: ['name'],
        compareTo: ['usual', 'usual_deviation', 'previous_period'],
        operators: ['>', '>=', '<', '<=', 'top', 'bottom'],
        customWindows: true,
        compareWindows: true,
      },
      {
        level: 'keyword',
        metrics: ['clicks', 'spend'],
        windows: ['today', 'last_7d'],
        changes: [],
        filterFields: [],
        compareTo: ['campaign'],
        operators: ['>', '>=', '<', '<='],
        customWindows: true,
        compareWindows: false,
      },
    ],
  },
};
const KEY = { customerId: ACCOUNT.customerId, socialAccountId: 'c'.repeat(24) };

const spend = { metric: 'spend', window: 'last_3d', op: '>', value: 100 };
const cpc = { metric: 'cpc', window: 'yesterday', op: '>=', value: 1.6, compareTo: 'usual' };
const ctr = { metric: 'ctr', window: 'last_7d', op: '<', value: 0.8 };

/** A rule of Zernio's, as its v2 API gives it, that only alerts. */
const automation = (conditions: unknown, each = 'campaign') =>
  automationSchema.parse({
    id: 'a'.repeat(24),
    name: 'Example rule',
    status: 'active',
    version: 'v1',
    trigger: { type: 'schedule', every: '1h' },
    subjects: { each, adAccounts: [{ accountId: KEY.socialAccountId, adAccountId: KEY.customerId }] },
    conditions,
    alert: { confirmChecks: 1 },
    steps: [{ type: 'notify.send' }],
  });

/** Load, the form, save: the conditions that the save sends to Zernio. */
function roundTrip(conditions: unknown, each?: string): unknown {
  const rule = toUserRule({ automation: automation(conditions, each), account: { customerId: KEY.customerId, platform: 'google' } });
  expect(rule.draft, 'the form can open the rule').not.toBeNull();
  const draft = draftOf(initialForm({ rule, account: ACCOUNT }));
  return fieldsOf({ draft, account: KEY, steps: null }).conditions;
}

describe('the way back to Zernio', () => {
  it.each([
    ['one condition', { all: [spend] }],
    ['any of two', { any: [spend, ctr] }],
    [
      'a rank, top and bottom',
      {
        all: [
          { metric: 'spend', window: 'last_7d', op: 'top', value: 3 },
          { metric: 'ctr', window: 'today', op: 'bottom', value: 10 },
        ],
      },
    ],
    ['each comparison word', { all: [cpc, { ...cpc, compareTo: 'usual_deviation', value: 3 }, { ...cpc, compareTo: 'previous_period' }] }],
    [
      'a comparison with other days',
      {
        all: [
          { ...ctr, compareTo: 'last_30d' },
          { ...ctr, window: 'yesterday', compareTo: '29_to_2_days_ago' },
        ],
      },
    ],
    ['days a person wrote', { all: [{ ...spend, window: '14_to_8_days_ago' }] }],
    ['an hourly window', { all: [{ metric: 'cpc', window: 'last_complete_hour', op: '>', value: 2, compareTo: 'usual' }] }],
    ['the usual value', { all: [{ metric: 'impressions', window: 'last_7d', op: '>=', value: 50, of: 'usual' }] }],
    ['a calendar metric', { all: [{ metric: 'day_of_month', window: 'today', op: '>=', value: 25 }, spend] }],
    ['a group inside', { all: [spend, { any: [cpc, ctr] }] }],
    ['three levels', { any: [{ all: [spend, { any: [cpc, ctr] }] }, ctr] }],
    ['a group before a condition, and two groups side by side', { any: [{ all: [cpc, ctr] }, { all: [spend, ctr] }, spend] }],
    ['ten conditions', { all: [spend, ctr, cpc, { any: [spend, ctr, cpc, { all: [spend, ctr, cpc, spend] }] }] }],
    ['a value of 0', { all: [{ ...spend, value: 0 }] }],
  ])('keeps %s as it was', (_name, conditions) => {
    expect(roundTrip(conditions)).toEqual(conditions);
  });

  it('keeps the campaign comparison of a keyword', () => {
    const conditions = { all: [{ metric: 'clicks', window: 'last_7d', op: '>', value: 2, compareTo: 'campaign' }] };
    expect(roundTrip(conditions, 'keyword')).toEqual(conditions);
  });

  it('opens no form for a condition it does not know whole, so that no save can lose it', () => {
    const rule = (conditions: unknown) =>
      toUserRule({ automation: automation(conditions), account: { customerId: KEY.customerId, platform: 'google' } }).draft;
    expect(rule({ all: [{ ...spend, metric: 'result:sales', model: 'linear' }] })).toBeNull();
    expect(rule({ all: [spend, { any: [{ ...spend, model: 'linear' }] }] })).toBeNull();
    expect(rule({ all: [spend, { not: spend }] })).toBeNull();
    expect(rule({ all: [] })).toBeNull();
  });
});

function Editor({ start, level = 'campaign' }: { start: { match: RuleMatch; conditions: ConditionItemValues[] }; level?: string }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <ConditionsField
        match={value.match}
        value={value.conditions}
        onChange={setValue}
        options={ACCOUNT.options}
        level={level}
        disabled={false}
      />
      <output data-testid="saved">
        {JSON.stringify(draftOf({ ...initialForm({ rule: null, account: ACCOUNT }), ...value }).conditions)}
      </output>
      <output data-testid="match">{value.match}</output>
      <output data-testid="values">{JSON.stringify(value)}</output>
    </>
  );
}

const one = { match: 'all' as const, conditions: [{ metric: 'spend', window: 'last_3d', op: '>' as const, value: 100 }] };
const saved = () => JSON.parse(screen.getByTestId('saved').textContent ?? '[]');
const pick = async (label: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: label }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

// jsdom has no pointer capture and no scrolling, which the select's list uses.
Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => undefined });
afterEach(cleanup);

describe('ConditionsField', () => {
  it('shows one condition without a bar, and the AND bar with its switch from two on', async () => {
    render(<Editor start={one} />);
    expect(screen.queryByText('AND')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add a condition' }));
    expect(screen.getByText('AND')).toBeTruthy();
    expect(screen.getByText(/All of these must be true/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Conditions: switch to any' }));
    expect(screen.getByText('OR')).toBeTruthy();
    expect(screen.getByTestId('match').textContent).toBe('any');
  });

  it('adds a group that joins the other way, with two conditions, numbered in reading order', async () => {
    render(<Editor start={one} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add a group' }));
    const group = screen.getByRole('group', { name: 'Group 1' });
    expect(within(group).getByText('OR')).toBeTruthy();
    expect(within(group).getByRole('group', { name: 'Condition 2' })).toBeTruthy();
    expect(within(group).getByRole('group', { name: 'Condition 3' })).toBeTruthy();
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 2: value' }), '2');
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 3: value' }), '3');
    expect(saved()).toEqual([
      one.conditions[0],
      {
        match: 'any',
        conditions: [
          { metric: 'spend', window: 'last_3d', op: '>', value: 2 },
          { metric: 'spend', window: 'last_3d', op: '>', value: 3 },
        ],
      },
    ]);
    // A group inside a group of any joins with all, and the third level adds no group.
    await userEvent.click(screen.getByRole('button', { name: 'Add a group to group 1' }));
    const inner = screen.getByRole('group', { name: 'Group 2' });
    expect(within(inner).getByText('AND')).toBeTruthy();
    expect(within(inner).queryByRole('button', { name: /Add a group/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Remove group 2' }));
    expect(screen.queryByRole('group', { name: 'Group 2' })).toBeNull();
  });

  it('leaves out a group whose conditions were all removed, and keeps the last condition of the rule', async () => {
    render(
      <Editor
        start={{ match: 'all', conditions: [...one.conditions, { match: 'any', conditions: [{ ...one.conditions[0], value: 1 }] }] }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Remove condition 2' }));
    expect(saved()).toEqual(one.conditions);
    await userEvent.click(screen.getByRole('button', { name: 'Remove group 1' }));
    expect((screen.getByRole('button', { name: 'Remove condition 1' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('ranks with top and bottom, and drops a comparison then', async () => {
    render(<Editor start={{ match: 'all', conditions: [{ ...one.conditions[0], compareTo: 'usual', value: 1.5 }] }} />);
    expect(screen.getByRole('combobox', { name: 'Condition 1: compared to' })).toBeTruthy();
    await pick('Condition 1: comparison', 'In the top');
    expect(screen.queryByRole('combobox', { name: 'Condition 1: compared to' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compare with…' })).toBeNull();
    await userEvent.clear(screen.getByRole('spinbutton', { name: 'Condition 1: value' }));
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 1: value' }), '3');
    expect(saved()).toEqual([{ metric: 'spend', window: 'last_3d', op: 'top', value: 3 }]);
  });

  it('reads custom days, and compares with other days behind "Compare with…"', async () => {
    render(<Editor start={one} />);
    expect(screen.queryByRole('combobox', { name: 'Condition 1: compared to' })).toBeNull();
    await pick('Condition 1: days', 'Custom days');
    const from = screen.getByRole('textbox', { name: 'Condition 1: days: from days ago' });
    await userEvent.clear(from);
    await userEvent.type(from, '21');
    expect(saved()[0].window).toBe('21_to_8_days_ago');
    await pick('Condition 1: days', 'Yesterday');
    await userEvent.click(screen.getByRole('button', { name: 'Compare with…' }));
    await pick('Condition 1: compared to', '× custom days');
    await userEvent.clear(screen.getByRole('textbox', { name: 'Condition 1: compared to: to days ago' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Condition 1: compared to: to days ago' }), '2');
    expect(saved()).toEqual([{ metric: 'spend', window: 'yesterday', op: '>', value: 100, compareTo: '14_to_2_days_ago' }]);
    await pick('Condition 1: compared to', '× last 7 days');
    expect(saved()[0].compareTo).toBe('last_7d');
  });

  it('offers only the comparisons that go with the days, and reads the usual value', async () => {
    render(<Editor start={{ match: 'all', conditions: [{ ...one.conditions[0], window: 'today' }] }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Compare with…' }));
    await userEvent.click(screen.getByRole('combobox', { name: 'Condition 1: compared to' }));
    // Today is not over: it has no usual yet.
    expect(screen.queryByRole('option', { name: '× its usual' })).toBeNull();
    expect(screen.getByRole('option', { name: '× the days before' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await pick('Condition 1: days', 'Last 7 days');
    await pick('Condition 1: reads', 'Usually');
    expect(screen.queryByRole('combobox', { name: 'Condition 1: compared to' })).toBeNull();
    expect(saved()).toEqual([{ metric: 'spend', window: 'last_7d', op: '>', value: 100, of: 'usual' }]);
  });

  it('reads a calendar metric on today only, with no period, comparison or rank', async () => {
    render(<Editor start={{ match: 'all', conditions: [{ ...one.conditions[0], op: 'top', value: 3 }] }} />);
    await pick('Condition 1: metric', 'Day of the month');
    expect(screen.queryByRole('combobox', { name: 'Condition 1: days' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compare with…' })).toBeNull();
    expect(saved()).toEqual([{ metric: 'day_of_month', window: 'today', op: '>=', value: 3 }]);
  });

  it('stops at ten conditions and says so', async () => {
    render(<Editor start={{ match: 'all', conditions: Array.from({ length: 7 }, () => one.conditions[0]) }} />);
    expect(screen.queryByText(/of 10 conditions/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add a condition' }));
    expect(screen.getByText('8 of 10 conditions')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add a group' }));
    expect(screen.getByText('10 of 10 conditions: the most a rule can check')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add a condition' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add a group' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the usual value while a person types other custom days', async () => {
    render(
      <Editor
        start={{ match: 'all', conditions: [{ metric: 'impressions', window: '7_to_1_days_ago', op: '>=', value: 50, of: 'usual' }] }}
      />,
    );
    const from = screen.getByRole('textbox', { name: 'Condition 1: days: from days ago' });
    await userEvent.clear(from);
    await userEvent.type(from, '6');
    expect(saved()).toEqual([{ metric: 'impressions', window: '6_to_1_days_ago', op: '>=', value: 50, of: 'usual' }]);
    // "6 to 1" to "8 to 2", the "to" first: "6 to 0" and "8 to 0" are days, but not days that have a usual value.
    const to = screen.getByRole('textbox', { name: 'Condition 1: days: to days ago' });
    await userEvent.clear(to);
    await userEvent.clear(from);
    await userEvent.type(from, '8');
    await userEvent.type(to, '2');
    expect(saved()).toEqual([{ metric: 'impressions', window: '8_to_2_days_ago', op: '>=', value: 50, of: 'usual' }]);
  });

  it('resets half-typed days when the metric reads today only', async () => {
    render(<Editor start={{ match: 'all', conditions: [{ ...one.conditions[0], window: '14_to_8_days_ago' }] }} />);
    await userEvent.clear(screen.getByRole('textbox', { name: 'Condition 1: days: from days ago' }));
    await pick('Condition 1: metric', 'Day of the month');
    expect(saved()).toEqual([{ metric: 'day_of_month', window: 'today', op: '>', value: 100 }]);
  });

  it('moves an opened "Compare with…" with its condition when a row above is removed, and an opened fold is no change', async () => {
    const [spendOver] = one.conditions;
    render(<Editor start={{ match: 'all', conditions: [{ ...spendOver, compareTo: 'usual' }, { ...spendOver }, { ...spendOver }] }} />);
    const before = screen.getByTestId('values').textContent;
    // Row 2 opens its fold; row 3 does not. The form's values stay the same: nothing to save.
    await userEvent.click(within(screen.getByRole('group', { name: 'Condition 2' })).getByRole('button', { name: 'Compare with…' }));
    expect(screen.getByTestId('values').textContent).toBe(before);
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 2: value' }), '0');
    expect(screen.getByRole('combobox', { name: 'Condition 2: compared to' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Remove condition 1' }));
    expect(screen.getByRole('combobox', { name: 'Condition 1: compared to' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Condition 2: compared to' })).toBeNull();
  });

  it('keeps a usual value that no longer fits after other edits, for the check before the save to name', async () => {
    render(
      <Editor
        start={{ match: 'all', conditions: [{ metric: 'impressions', window: '6_to_1_days_ago', op: '>=', value: 50, of: 'usual' }] }}
      />,
    );
    const from = screen.getByRole('textbox', { name: 'Condition 1: days: from days ago' });
    await userEvent.clear(from);
    await userEvent.type(from, '8');
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 1: value' }), '0');
    expect(saved()).toEqual([{ metric: 'impressions', window: '8_to_1_days_ago', op: '>=', value: 500, of: 'usual' }]);
  });

  it('shows both the usual value and the comparison of a condition that has both, so that one can be taken away', async () => {
    render(<Editor start={{ match: 'all', conditions: [{ ...one.conditions[0], compareTo: 'usual', of: 'usual' }] }} />);
    expect(screen.getByRole('combobox', { name: 'Condition 1: compared to' })).toBeTruthy();
    await pick('Condition 1: compared to', 'As a number');
    expect(saved()).toEqual([{ metric: 'spend', window: 'last_3d', op: '>', value: 100, of: 'usual' }]);
  });

  it('goes with Tab from what a condition reads to its remove button, in the order of the row', () => {
    const { container } = render(<Editor start={{ match: 'all', conditions: [...one.conditions, ...one.conditions] }} />);
    const row = container.querySelector('[data-condition-row]')!;
    const names = [...row.querySelectorAll('button, input')].map((one) => one.getAttribute('aria-label'));
    expect(names.slice(0, 5)).toEqual(
      ['metric', 'comparison', 'value', 'days'].map((part) => `Condition 1: ${part}`).concat('Remove condition 1'),
    );
  });

  it('offers no rank on keywords', async () => {
    render(<Editor level="keyword" start={{ match: 'all', conditions: [{ metric: 'clicks', window: 'today', op: '>', value: 1 }] }} />);
    await userEvent.click(screen.getByRole('combobox', { name: 'Condition 1: comparison' }));
    expect(screen.queryByRole('option', { name: 'In the top' })).toBeNull();
  });
});
