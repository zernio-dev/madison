// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pausedText } from '@madison/errors/paused';

import { ErrorBanner, usePagedList } from './paged-list';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

describe('usePagedList', () => {
  it.each(['stream', 'problems', 'history', 'changes', 'jobs'] as const)(
    'asks /api/%s for the days of the person who looks',
    async (list) => {
      vi.stubEnv('TZ', 'America/New_York');
      const asked = vi.fn(async (_url: string) => Response.json({ items: [], total: 0 }));
      vi.stubGlobal('fetch', asked);
      renderHook(() => usePagedList({ list, filters: { days: '1' }, limit: 25 }), { wrapper });

      await waitFor(() => expect(asked).toHaveBeenCalled());
      const url = new URL(String(asked.mock.calls[0]![0]), 'https://m.example');
      expect(url.pathname).toBe(`/api/${list}`);
      expect(url.searchParams.get('timeZone')).toBe('America/New_York');
    },
  );
});

describe('ErrorBanner', () => {
  it.each([
    ['a paused workspace', pausedText(new Date('2026-12-22T00:00:00.000Z')), true],
    ['an error with an id', 'Something went wrong. (Error ID: AB12CD34)', true],
    ['an error that the person can solve', 'Give the rule a name.', false],
  ])('%s: the way to support', (_name, message, support) => {
    render(<ErrorBanner message={message} />);
    expect(screen.queryByRole('link', { name: 'Contact support' }) !== null).toBe(support);
  });
});
