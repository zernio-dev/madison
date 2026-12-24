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
const open = (props: Parameters<typeof useSetup>[0], client = new QueryClient()) => {
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(useSetup, { initialProps: props, wrapper }) };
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

  it('looks often for ten minutes while a step is missing, then seldom, and once when the person comes back', async () => {
    fetchMock.mockImplementation(async () => Response.json({ attention: true }));
    open({ showsSteps: true });
    expect(await looksIn(9 * MINUTE)).toBeGreaterThan(50);
    await looksIn(2 * MINUTE);
    expect(await looksIn(20 * MINUTE)).toBeLessThanOrEqual(5);
    expect(await looksIn(MINUTE, () => window.dispatchEvent(new Event('focus')))).toBe(1);
    fetchMock.mockImplementation(async () => Response.json({ attention: false }));
  });

  describe('on a page that only says that something is missing (the dots in the menu, the bar)', () => {
    beforeEach(() => void fetchMock.mockImplementation(async () => Response.json({ attention: true })));
    afterEach(() => void fetchMock.mockImplementation(async () => Response.json({ attention: false })));

    it('looks each minute for ten minutes, then seldom, also on a page that opens after them, and once when the person comes back', async () => {
      const { client } = open({});
      const often = await looksIn(9 * MINUTE);
      expect(often).toBeGreaterThanOrEqual(9);
      expect(often).toBeLessThanOrEqual(11);
      await looksIn(2 * MINUTE);
      expect(await looksIn(20 * MINUTE)).toBeLessThanOrEqual(4);
      open({}, client);
      expect(await looksIn(20 * MINUTE)).toBeLessThanOrEqual(5);
      await looksIn(MINUTE);
      const back = () => window.dispatchEvent(new Event('focus'));
      expect(await looksIn(1000, back)).toBe(1);
      // What it knows is fresh.
      expect(await looksIn(1000, back)).toBe(0);
    });

    it('looks seldom after ten minutes also when only the quick answer came, and each full look fails', async () => {
      fetchMock.mockImplementation(async () => Response.json({ error: 'No' }, { status: 502 }));
      fetchMock.mockImplementationOnce(async () => Response.json({ attention: true, later: true, ads: [] }));
      open({ opens: true });
      expect(await looksIn(9 * MINUTE)).toBeGreaterThanOrEqual(9);
      await looksIn(2 * MINUTE);
      expect(await looksIn(20 * MINUTE)).toBeLessThanOrEqual(4);
    });

    it('looks once for all parts of the page, whenever each of them opened', async () => {
      const { client } = open({});
      await looksIn(20_000);
      open({}, client);
      await looksIn(15_000);
      open({}, client);
      await looksIn(MINUTE);
      expect(await looksIn(5 * MINUTE)).toBeLessThanOrEqual(5);
    });

    it('looks often again when something new is missing later', async () => {
      open({});
      await looksIn(15 * MINUTE);
      fetchMock.mockImplementation(async () => Response.json({ attention: false }));
      await looksIn(6 * MINUTE);
      fetchMock.mockImplementation(async () => Response.json({ attention: true }));
      await looksIn(6 * MINUTE);
      expect(await looksIn(3 * MINUTE)).toBe(3);
    });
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
