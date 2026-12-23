// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeletedChatSession } from '@madison/core/madison';

const h = vi.hoisted(() => ({
  listDeletedSessions: vi.fn(),
  restoreSession: vi.fn(),
  purgeSession: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('./chat-api', async () => ({
  ...(await vi.importActual<typeof import('./chat-api')>('./chat-api')),
  listDeletedSessions: h.listDeletedSessions,
  restoreSession: h.restoreSession,
  purgeSession: h.purgeSession,
}));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));

import { daysLeft, DeletedChatsDialog } from './DeletedChatsDialog';

const SESSION_ID = '65f0000000000000000000ab';
const chat = (overrides: Partial<DeletedChatSession> = {}): DeletedChatSession => ({
  id: SESSION_ID,
  userEmail: 'mia@example.com',
  title: 'Brand pause',
  status: 'closed',
  permissionMode: 'default',
  model: null,
  lastSeq: 4,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  routineId: null,
  routineName: null,
  deletedAt: '2026-12-02T10:00:00.000Z',
  purgeAt: '2027-01-01T10:00:00.000Z',
  canPurge: true,
  ...overrides,
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DeletedChatsDialog onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  h.restoreSession.mockResolvedValue(undefined);
  h.purgeSession.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('daysLeft', () => {
  it('counts whole days to the purge, and says today on the last one', () => {
    const now = new Date('2026-12-10T10:00:00.000Z');
    expect(daysLeft({ purgeAt: '2026-12-31T10:00:00.000Z', now })).toBe('Removed for good in 21 days');
    expect(daysLeft({ purgeAt: '2026-12-11T12:00:00.000Z', now })).toBe('Removed for good in 1 day');
    expect(daysLeft({ purgeAt: '2026-12-11T09:00:00.000Z', now })).toBe('Removed for good today');
  });
});

describe('DeletedChatsDialog', () => {
  it('lists the deleted chats and restores one', async () => {
    h.listDeletedSessions.mockResolvedValue({ items: [chat(), chat({ id: '65f0000000000000000000cd', title: null })] });
    show();
    expect(await screen.findByText('Brand pause')).toBeTruthy();
    expect(screen.getByText('New chat')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore Brand pause' }));
    await waitFor(() => expect(h.restoreSession).toHaveBeenCalledWith(SESSION_ID));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('"Brand pause" restored'));
    expect(h.purgeSession).not.toHaveBeenCalled();
  });
  it('deletes a chat for good only after the confirm', async () => {
    h.listDeletedSessions.mockResolvedValue({ items: [chat()] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Brand pause forever' }));
    expect(h.purgeSession).not.toHaveBeenCalled();
    expect(await screen.findByText(/You cannot restore it/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    await waitFor(() => expect(h.purgeSession).toHaveBeenCalledWith(SESSION_ID));
  });
  it('has only Restore on one that this person may not delete for good', async () => {
    h.listDeletedSessions.mockResolvedValue({ items: [chat({ canPurge: false })] });
    show();
    expect(await screen.findByRole('button', { name: 'Restore Brand pause' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Brand pause forever' })).toBeNull();
  });
  it('shows why a restore failed', async () => {
    h.listDeletedSessions.mockResolvedValue({ items: [chat()] });
    h.restoreSession.mockRejectedValue(new Error('Madison no longer has this conversation, so it cannot be restored.'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Brand pause' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Madison no longer has this conversation, so it cannot be restored.'));
  });
  it('says when nothing is deleted', async () => {
    h.listDeletedSessions.mockResolvedValue({ items: [] });
    show();
    expect(await screen.findByText('No deleted conversations.')).toBeTruthy();
  });
});
