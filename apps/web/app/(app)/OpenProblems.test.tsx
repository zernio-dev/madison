// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LiveCount } from '@madison/core/madison';
import { OpenProblems } from './OpenProblems';

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const live: LiveCount[] = [
  { checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 2 },
  { checkKey: 'zero-delivery', severity: 'warn', state: 'open', count: 3 },
  { checkKey: 'cpc-drift', severity: 'warn', state: 'open', count: 4 },
];

function show(counts: LiveCount[] = live) {
  const onSeverity = vi.fn();
  const onActive = vi.fn();
  render(<OpenProblems live={counts} active={null} onActive={onActive} onSeverity={onSeverity} />);
  return { onSeverity, onActive };
}

afterEach(cleanup);

describe('OpenProblems', () => {
  it('says each severity with its number, and not the total, which the headline says', () => {
    show();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['2 critical', '7 warning']);
    expect(screen.queryByText('9')).toBeNull();
  });

  it("lists a severity's problems on a click and with the keyboard", async () => {
    const { onSeverity, onActive } = show();
    await userEvent.click(screen.getByRole('button', { name: 'List the warning problems (7)' }));
    expect(onSeverity).toHaveBeenLastCalledWith('warn');
    // The ring is whole again after a tap, which leaves no pointer to move away.
    expect(onActive).toHaveBeenLastCalledWith(null);
    screen.getByRole('button', { name: 'List the critical problems (2)' }).focus();
    expect(onActive).toHaveBeenLastCalledWith('critical');
    await userEvent.keyboard('{Enter}');
    expect(onSeverity).toHaveBeenLastCalledWith('critical');
  });

  it('has nothing to press with no problem', () => {
    show([]);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
