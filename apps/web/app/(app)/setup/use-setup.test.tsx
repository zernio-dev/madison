// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSetup } from './use-setup';

const MINUTE = 60 * 1000;
const fetchMock = vi.fn(async () => Response.json({ attention: false }));
/** How many looks at the set-up there are in this time. */
const looksIn = async (ms: number, first = () => {}) => {
  const before = fetchMock.mock.calls.length;
  first();
  await act(() => vi.advanceTimersByTimeAsync(ms));
  return fetchMock.mock.calls.length - before;
};
const open = (props: Parameters<typeof useSetup>[0]) => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(useSetup, { initialProps: props, wrapper });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSetup', () => {
  it('looks often after a login, and stops that after ten minutes', async () => {
    const { rerender } = open({ showsSteps: true, follows: false });
    expect(await looksIn(MINUTE)).toBe(0);
    rerender({ showsSteps: true, follows: true });
    expect(await looksIn(5 * MINUTE)).toBeGreaterThan(25);
    await looksIn(6 * MINUTE);
    expect(await looksIn(10 * MINUTE)).toBeLessThanOrEqual(2);
  });

  it('looks as seldom as ever while there is no model: the person can go on without one', async () => {
    fetchMock.mockImplementation(async () => Response.json({ attention: false, modelNone: true }));
    open({ showsSteps: true });
    await looksIn(1000);
    expect(await looksIn(10 * MINUTE)).toBeLessThanOrEqual(2);
    fetchMock.mockImplementation(async () => Response.json({ attention: false }));
  });

  it('looks again when the person clicks back into the window, only where the steps show', async () => {
    const back = () => looksIn(1000, () => window.dispatchEvent(new Event('focus')));
    open({ showsSteps: true });
    await looksIn(1000);
    expect(await back()).toBe(1);
    cleanup();
    open({});
    await looksIn(1000);
    expect(await back()).toBe(0);
  });
});
