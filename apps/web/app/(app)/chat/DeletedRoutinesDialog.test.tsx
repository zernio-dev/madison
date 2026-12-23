// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeletedChatRoutine } from '@madison/core/madison';

const h = vi.hoisted(() => ({
  listDeletedRoutines: vi.fn(),
  restoreRoutine: vi.fn(),
  purgeRoutine: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('./chat-api', async () => ({
  ...(await vi.importActual<typeof import('./chat-api')>('./chat-api')),
  listDeletedRoutines: h.listDeletedRoutines,
  restoreRoutine: h.restoreRoutine,
  purgeRoutine: h.purgeRoutine,
}));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));

import { DeletedRoutinesDialog } from './DeletedRoutinesDialog';

const ROUTINE_ID = '65f0000000000000000000d1';
const routine = (overrides: Partial<DeletedChatRoutine> = {}): DeletedChatRoutine => ({
  id: ROUTINE_ID,
  name: 'Weekly check',
  prompt: 'Check the campaigns',
  userEmail: 'mia@example.com',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  kind: 'routine',
  scope: null,
  schedule: { every: 'day', hour: 9, timeZone: 'Europe/Madrid' },
  thread: 'new',
  threadSessionId: null,
  enabled: false,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
  deletedAt: '2026-12-02T10:00:00.000Z',
  purgeAt: '2027-01-01T10:00:00.000Z',
  canPurge: true,
  ...overrides,
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DeletedRoutinesDialog onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  h.restoreRoutine.mockResolvedValue(undefined);
  h.purgeRoutine.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('DeletedRoutinesDialog', () => {
  it('lists the deleted routines and restores one, paused', async () => {
    h.listDeletedRoutines.mockResolvedValue({ items: [routine()] });
    show();
    expect(await screen.findByText('Weekly check')).toBeTruthy();
    expect(screen.getByText(/comes back paused/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore Weekly check' }));
    await waitFor(() => expect(h.restoreRoutine).toHaveBeenCalledWith(ROUTINE_ID));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('"Weekly check" restored, paused'));
    expect(h.purgeRoutine).not.toHaveBeenCalled();
  });
  it('deletes a routine for good only after the confirm', async () => {
    h.listDeletedRoutines.mockResolvedValue({ items: [routine()] });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Weekly check forever' }));
    expect(h.purgeRoutine).not.toHaveBeenCalled();
    expect(await screen.findByText(/You cannot restore it/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }));
    await waitFor(() => expect(h.purgeRoutine).toHaveBeenCalledWith(ROUTINE_ID));
  });
  it('has only Restore on one that this person may not delete for good', async () => {
    h.listDeletedRoutines.mockResolvedValue({ items: [routine({ canPurge: false })] });
    show();
    expect(await screen.findByRole('button', { name: 'Restore Weekly check' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Weekly check forever' })).toBeNull();
  });
  it('shows why a restore failed', async () => {
    h.listDeletedRoutines.mockResolvedValue({ items: [routine()] });
    h.restoreRoutine.mockRejectedValue(new Error('Routine not found'));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Weekly check' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('Routine not found'));
  });
  it('says when nothing is deleted', async () => {
    h.listDeletedRoutines.mockResolvedValue({ items: [] });
    show();
    expect(await screen.findByText('No deleted routines.')).toBeTruthy();
  });
});
