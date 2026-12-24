// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProblemsPage } from '@madison/core/madison';
import { useReviewPoll } from './use-signal-review';

afterEach(() => vi.useRealTimers());

it('reads often for the first minutes of each review, and not for days when one got stuck', () => {
  vi.useFakeTimers();
  const page = (...running: string[]) =>
    ({ items: running.map((id) => ({ id, reviewRequest: { status: 'running' } })) }) as unknown as ProblemsPage;
  const { result } = renderHook(() => useReviewPoll());
  expect(result.current(page())).toBeUndefined();
  expect(result.current(page('a'))).toBe(5000);
  vi.advanceTimersByTime(9 * 60_000);
  expect(result.current(page('a'))).toBe(5000);
  vi.advanceTimersByTime(2 * 60_000);
  expect(result.current(page('a'))).toBeUndefined();
  expect(result.current(page('a', 'b'))).toBe(5000);
});
