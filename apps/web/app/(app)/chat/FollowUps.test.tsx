// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MADISON_QUERY_KEY } from '../paged-list';
import { AccountsProvider } from '../platform';
import type { ChatRuntimes } from './chat-api';
import { ChatContextBar } from './FollowUps';

const CHAT = '65f0000000000000000000ab';
const LINE = 'This chat runs on Claude. New chats run on OpenAI.';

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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const show = ({ onCloseAdding = vi.fn(), onNewChat = vi.fn(), queries = client() } = {}) =>
  render(
    <QueryClientProvider client={queries}>
      <AccountsProvider value={[{ customerId: '111', platform: 'google' }]}>
        <ChatContextBar
          sessionId={CHAT}
          routineName={null}
          adding
          onCloseAdding={onCloseAdding}
          onNewChat={onNewChat}
          onError={() => undefined}
        />
      </AccountsProvider>
    </QueryClientProvider>,
  );

describe('a follow-up that did not run at its time', () => {
  it('says so in its chat, and a person runs it there or deletes it', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    const followup = (id: string, enabled: boolean) => ({
      id,
      enabled,
      prompt: `Look at ${id}`,
      nextRunAt: enabled ? '2026-12-22T08:00:00.000Z' : null,
      schedule: { at: '2026-12-20T08:00:00.000Z', timeZone: 'UTC' },
    });
    let items = [followup('late', false), followup('next', true)];
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method) calls.push(`${init.method} ${url}`);
        if (init?.method) items = items.filter(({ id }) => id !== 'late');
        return Response.json({ items, session: { id: CHAT } });
      }),
    );
    const view = (queries: QueryClient) =>
      render(
        <QueryClientProvider client={queries}>
          <ChatContextBar sessionId={CHAT} routineName={null} adding={false} onCloseAdding={vi.fn()} onError={vi.fn()} />
        </QueryClientProvider>,
      );
    view(client());
    expect(await screen.findByText(/^This did not run on Sun 20 Dec, 03:00/)).toBeTruthy();
    expect(screen.getByText('Look at late')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(screen.queryByText(/^This did not run/)).toBeNull());
    expect(calls).toEqual(['POST /api/chat/routines/late/run']);
    cleanup();
    items = [followup('late', false)];
    view(client());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText(/^This did not run/)).toBeNull());
    expect(calls.at(-1)).toBe('DELETE /api/chat/routines/late');
  });
});

describe('the follow-up dialog', () => {
  it('says nothing of the provider when the chat runs on the provider of new chats', async () => {
    runtimes = { runtime: 'codex', newChats: 'codex' };
    const queries = client();
    show({ queries });
    expect(await screen.findByRole('dialog', { name: 'Follow up' })).toBeTruthy();
    // The answer is in and shown before the dialog is checked: no line, not a line still on its way.
    await waitFor(() => expect(queries.getQueryData([...MADISON_QUERY_KEY, 'chat', 'runtime', CHAT])).toEqual(runtimes));
    expect(asked).toContain(`/api/chat/sessions/${CHAT}/runtime`);
    expect(screen.queryByText(/This chat runs on/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start a new chat' })).toBeNull();
  });

  it('says when the chat runs on another provider than new chats, and offers a new chat, which closes the dialog', async () => {
    runtimes = { runtime: 'claude', newChats: 'codex' };
    const onCloseAdding = vi.fn();
    const onNewChat = vi.fn();
    show({ onCloseAdding, onNewChat });
    expect(await screen.findByText(LINE)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Start a new chat' }));
    expect(onCloseAdding).toHaveBeenCalledTimes(1);
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });
});
