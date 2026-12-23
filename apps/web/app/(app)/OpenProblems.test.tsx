// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LiveCount } from '@madison/core/madison';
import { OpenProblems } from './OpenProblems';
import { SeverityLegend } from './SeverityLegend';
import type { Severity } from './severities';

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

function show(counts: LiveCount[] = live, active: Severity | null = null) {
  const onSeverity = vi.fn();
  const onActive = vi.fn();
  render(
    <>
      <OpenProblems live={counts} picked={null} active={active} onActive={onActive} onSeverity={onSeverity} />
      <SeverityLegend live={counts} picked={null} onActive={onActive} onSeverity={onSeverity} />
    </>,
  );
  return { onSeverity, onActive };
}

afterEach(cleanup);

describe('OpenProblems', () => {
  it('says each severity with its number, and not the total, which the headline says', () => {
    show();
    expect(screen.getAllByRole('button', { name: /^List/ }).map((button) => button.textContent)).toEqual(['2 critical', '7 warning']);
    expect(screen.queryByText('9')).toBeNull();
  });

  it('has the critical ones in the middle, else the next severity, and the one a person points at', () => {
    const middle = () => screen.getByTestId('ring-middle').textContent;
    show();
    expect(middle()).toBe('Fix now 2 critical');
    cleanup();
    show(live.slice(1));
    expect(middle()).toBe('Open 7 warning');
    cleanup();
    show(live, 'warn');
    expect(middle()).toBe('Open 7 warning');
  });

  it("lists a severity's problems on a click and with the keyboard", async () => {
    const { onSeverity, onActive } = show();
    await userEvent.click(screen.getByRole('button', { name: 'List the warning problems (7)' }));
    expect(onSeverity).toHaveBeenLastCalledWith('warn');
    screen.getByRole('button', { name: 'List the critical problems (2)' }).focus();
    expect(onActive).toHaveBeenLastCalledWith('critical');
    await userEvent.keyboard('{Enter}');
    expect(onSeverity).toHaveBeenLastCalledWith('critical');
  });

  it('has nothing to press with no problem', () => {
    show([]);
    expect(screen.getByTestId('ring-middle').textContent).toBe('Open 0 problems');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
