// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ToastAction = { label: string; onClick: () => void };
const h = vi.hoisted(() => ({
  listSessions: vi.fn(),
  deleteSession: vi.fn(),
  restoreSession: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('./chat-api', async () => ({
  ...(await vi.importActual<typeof import('./chat-api')>('./chat-api')),
  listSessions: h.listSessions,
  deleteSession: h.deleteSession,
  restoreSession: h.restoreSession,
}));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));

import { useConversations } from './use-conversations';

const A = '65f0000000000000000000ab';
const B = '65f0000000000000000000cd';

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

/** The Undo of the last "moved to Deleted" notice. */
const undoAction = () => (h.toast.success.mock.calls.at(-1)![1] as { action: ToastAction }).action;

beforeEach(() => {
  vi.resetAllMocks();
  h.listSessions.mockResolvedValue({ items: [], total: 0 });
  h.deleteSession.mockResolvedValue(undefined);
  h.restoreSession.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('useConversations delete', () => {
  it('moves one chat to Deleted, and Undo restores it', async () => {
    const { result } = renderHook(() => useConversations(), { wrapper });
    act(() => result.current.remove([A]));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('Moved to Deleted', expect.anything()));
    expect(h.deleteSession).toHaveBeenCalledWith(A);
    expect(undoAction().label).toBe('Undo');
    act(() => undoAction().onClick());
    await waitFor(() => expect(h.restoreSession).toHaveBeenCalledWith(A));
    expect(h.toast.error).not.toHaveBeenCalled();
  });
  it('Undo of a batch restores every chat, and says how many it could not', async () => {
    const { result } = renderHook(() => useConversations(), { wrapper });
    act(() => result.current.remove([A, B]));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('2 conversations moved to Deleted', expect.anything()));
    h.restoreSession.mockImplementation(async (id: string) => {
      if (id === B) throw new Error('Madison no longer has this conversation');
    });
    act(() => undoAction().onClick());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Madison couldn't restore 1 of 2 conversations. They are in Deleted."));
    expect(h.restoreSession.mock.calls).toEqual([[A], [B]]);
  });
  it('offers no Undo when the delete failed', async () => {
    h.deleteSession.mockRejectedValue(new Error('madison-agentd is unreachable'));
    const { result } = renderHook(() => useConversations(), { wrapper });
    act(() => result.current.remove([A]));
    await waitFor(() => expect(result.current.error).toBe('madison-agentd is unreachable'));
    expect(h.toast.success).not.toHaveBeenCalled();
  });
});
