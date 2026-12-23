// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CheckStatus, LiveCount } from '@madison/core/madison';
import { checkRows, ProblemsByCheck } from './ProblemsByCheck';

const live: LiveCount[] = [
  { checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 2 },
  { checkKey: 'spend-pace', severity: 'info', state: 'open', count: 1 },
  { checkKey: 'zero-delivery', severity: 'warn', state: 'open', count: 4 },
];
const checks: CheckStatus[] = [{ key: 'spend-pace', label: 'Spend pace', kind: 'hourly', state: 'ok', reason: null, lastRunAt: null }];

function show(counts: LiveCount[] = live) {
  const onCheck = vi.fn();
  const { container } = render(<ProblemsByCheck live={counts} checks={checks} onCheck={onCheck} />);
  return { onCheck, container };
}

afterEach(cleanup);

describe('ProblemsByCheck', () => {
  it("lists a check's problems on a click and with the keyboard, and says its severities", async () => {
    const { onCheck } = show();
    await userEvent.click(screen.getByRole('button', { name: 'List the Spend pace problems (2 critical, 1 info)' }));
    expect(onCheck).toHaveBeenLastCalledWith('spend-pace');
    screen.getByRole('button', { name: /zero-delivery/ }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onCheck).toHaveBeenLastCalledWith('zero-delivery');
  });

  it('is not there with no problem, which the list below says', () => {
    expect(show([]).container.textContent).toBe('');
  });

  it('keeps the five biggest checks as their own bars and sums the rest into one, which opens nothing', () => {
    const keys = ['spend-pace', 'zero-delivery', 'cpc-drift', 'budget-limited', 'off-brand', 'keyword-waste', 'frequency'] as const;
    const counts: LiveCount[] = keys.map((checkKey, index) => ({
      checkKey,
      severity: index % 2 ? 'warn' : 'info',
      state: 'open',
      count: 10 - index,
    }));
    const rows = checkRows({ live: counts, checks });
    expect(rows.map((row) => row.label)).toEqual([
      'Spend pace',
      'zero-delivery',
      'cpc-drift',
      'budget-limited',
      'off-brand',
      '2 other checks',
    ]);
    expect(rows.at(-1)).toMatchObject({ checkKey: 'other', warn: 5, info: 4 });
    expect(checkRows({ live: counts.slice(0, 6), checks })).toHaveLength(6);
    show(counts);
    expect(screen.getAllByRole('button')).toHaveLength(5);
  });
});
