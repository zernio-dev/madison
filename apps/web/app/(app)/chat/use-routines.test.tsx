// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RoutineDraft } from './chat-api';
import { useRoutines } from './use-routines';

const draft = { name: 'Report', prompt: 'Say how the ads did.', scope: null, schedule: null, thread: 'new', enabled: true } as RoutineDraft;

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
  vi.unstubAllGlobals();
});

it('ends the save of a routine at once when there is no network, and does not send it later by itself', async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    throw new TypeError('Failed to fetch');
  });
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  onlineManager.setOnline(false);
  const { result } = renderHook(useRoutines, { wrapper });
  const ends = (save: Promise<unknown>) =>
    Promise.race([
      save.then(
        () => 'saved',
        (error: Error) => error.message,
      ),
      new Promise((resolve) => setTimeout(() => resolve('waits'), 500)),
    ]);
  await act(async () => {
    // The request can have reached Madison before the line broke, so the words do not say that nothing was saved.
    const words = 'The connection to Madison dropped. It may still be done: look before you try again.';
    expect(await ends(result.current.create(draft))).toBe(words);
    expect(await ends(result.current.update('6'.repeat(24), draft))).toBe(words);
  });
  const writes = () => fetchMock.mock.calls.map(([, init]) => init?.method).filter((method) => method === 'POST' || method === 'PATCH');
  expect(writes()).toEqual(['POST', 'PATCH']);
  await act(async () => {
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(writes()).toEqual(['POST', 'PATCH']);
});
