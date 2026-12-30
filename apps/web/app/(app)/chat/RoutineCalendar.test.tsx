// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { ChatRoutine } from '@madison/core/madison';
import { RoutineCalendar } from './RoutineCalendar';

const ROUTINE = {
  id: 'r1',
  name: 'Weekly look',
  enabled: true,
  schedule: { every: 'day', hour: 9, timeZone: 'UTC' },
} as unknown as ChatRoutine;

afterEach(cleanup);

it('opens the routine of a run', () => {
  const onOpen = vi.fn();
  render(<RoutineCalendar routines={[ROUTINE]} onOpenRoutine={onOpen} onClose={() => {}} />);
  fireEvent.click(screen.getAllByRole('button', { name: /Weekly look/ })[0]!);
  expect(onOpen).toHaveBeenCalledWith(ROUTINE);
});

it('shows the runs as text to a person who cannot change a routine', () => {
  render(<RoutineCalendar routines={[ROUTINE]} onOpenRoutine={null} onClose={() => {}} />);
  expect(screen.getAllByText('Weekly look').length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: /Weekly look/ })).toBeNull();
});
