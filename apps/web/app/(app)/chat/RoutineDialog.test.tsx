// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatRoutine } from '@madison/core/madison';
import { AccountsProvider } from '../platform';
import type { ChatRuntimes } from './chat-api';
import { RoutineDialog, runtimeLine } from './RoutineDialog';

const CHAT = '65f0000000000000000000ab';
const routine: ChatRoutine = {
  id: 'r1',
  name: 'Weekly CPA report',
  prompt: 'Report the CPA of last week',
  userEmail: 'mia@example.com',
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  kind: 'routine',
  scope: null,
  schedule: null,
  thread: 'same',
  threadSessionId: CHAT,
  enabled: true,
  nextRunAt: null,
  lastRunAt: null,
  lastSessionId: null,
  lastError: null,
};

let runtimes: ChatRuntimes;
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      if (url === `/api/chat/sessions/${CHAT}/runtime`) return Response.json(runtimes);
      if (url === '/api/chat/catalog') return Response.json({ commands: [], references: [] });
      return Response.json({ accounts: [], items: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (shown: ChatRoutine) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AccountsProvider value={[{ customerId: '111', platform: 'google' }]}>
        <RoutineDialog routine={shown} onSave={async () => undefined} onClose={() => undefined} />
      </AccountsProvider>
    </QueryClientProvider>,
  );

describe('RoutineDialog', () => {
  it('says nothing of the provider when the chat runs on the provider of new chats', async () => {
    runtimes = { runtime: 'codex', newChats: 'codex' };
    show(routine);
    await waitFor(() => expect(asked).toContain(`/api/chat/sessions/${CHAT}/runtime`));
    expect(await screen.findByRole('link', { name: 'Open the current chat' })).toBeTruthy();
    expect(screen.queryByText(/This chat runs on/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'A new chat each run' })).toBeNull();
  });

  it('says when the chat runs on another provider, and offers a new chat each run, which the click sets', async () => {
    runtimes = { runtime: 'claude', newChats: 'codex' };
    show(routine);
    expect(await screen.findByText('This chat runs on Claude. New chats run on OpenAI.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'A new chat each run' }));
    // The choice is a new chat now: the line and the link to the chat go, as they belong to the same chat only.
    await waitFor(() => expect(screen.queryByText(/This chat runs on/)).toBeNull());
    expect(screen.queryByRole('link', { name: 'Open the current chat' })).toBeNull();
  });

  it('says that nobody watches a scheduled run, and how to keep what it learned', async () => {
    show({ ...routine, schedule: { every: 'week', weekdays: [1], hour: 9, timeZone: 'UTC' } });
    expect(await screen.findByText('Nobody watches a scheduled run. To keep what it learned, open its chat.')).toBeTruthy();
  });

  it('asks nothing for a routine with no chat yet', async () => {
    runtimes = { runtime: 'claude', newChats: 'codex' };
    show({ ...routine, threadSessionId: null });
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(asked).not.toContain(`/api/chat/sessions/${CHAT}/runtime`);
  });
});

describe('runtimeLine', () => {
  it('names both providers when they differ, and nothing when one is not known', () => {
    expect(runtimeLine({ runtime: 'gemini', newChats: 'claude' })).toBe('This chat runs on Gemini. New chats run on Claude.');
    expect(runtimeLine({ runtime: 'claude', newChats: 'claude' })).toBeNull();
    expect(runtimeLine({ runtime: null, newChats: 'codex' })).toBeNull();
    expect(runtimeLine({ runtime: 'claude', newChats: null })).toBeNull();
    expect(runtimeLine(undefined)).toBeNull();
  });
});
