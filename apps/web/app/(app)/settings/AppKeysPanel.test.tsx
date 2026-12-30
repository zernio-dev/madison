// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';

import type { AppKeyView } from './app-keys-api';
import { AppKeysPanel } from './AppKeysPanel';

const KEY = ['mdk', 'made-up-key-of-a-test'].join('_');
const view = (more: Partial<AppKeyView> = {}): AppKeyView => ({
  id: '652f1c2e9b1e8a0012345678',
  name: 'Laptop',
  createdAt: '2026-12-29T09:00:00.000Z',
  lastUsedAt: null,
  ...more,
});

let keys: AppKeyView[];
let refusal: string | null;
const calls: { method: string; url: string; body?: unknown }[] = [];
const copied: string[] = [];
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider>
        <AppKeysPanel />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
const user = userEvent.setup({ pointerEventsCheck: 0, writeToClipboard: false });
const press = async (name: string | RegExp) => user.click(await screen.findByRole('button', { name }));

beforeEach(() => {
  keys = [];
  refusal = null;
  calls.length = 0;
  copied.length = 0;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return Response.json({ keys });
      calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (refusal) return Response.json({ error: refusal, code: 'invalid_resource_state' }, { status: 409 });
      if (method === 'DELETE') {
        keys = [];
        return Response.json({ ok: true });
      }
      keys = [view()];
      return Response.json({ key: KEY, view: keys[0] }, { status: 201 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Connect an app', () => {
  it('makes a key with a name, shows it one time with the command, and then only its name', async () => {
    show();
    await press('New key');
    await user.type(await screen.findByLabelText('Name'), 'Laptop');
    await press('Create key');
    await press('Copy: Command for Claude Code');
    await press('Copy: Key');
    const address = `${window.location.origin}/mcp`;
    expect(copied).toEqual([`claude mcp add --transport http madison ${address} --header "Authorization: Bearer ${KEY}"`, KEY]);
    expect(calls).toEqual([{ method: 'POST', url: '/api/app-keys', body: { name: 'Laptop' } }]);
    await press('Done');
    expect(await screen.findByText('Not used yet')).toBeTruthy();
    await waitFor(() => expect(document.body.innerHTML).not.toContain(KEY));
    // The next one starts with a name again.
    await press('New key');
    expect((await screen.findByLabelText<HTMLInputElement>('Name')).value).toBe('');
  });

  it('says why a key is not made, and keeps the name', async () => {
    refusal = 'Madison keeps at most 20 keys. Remove one first.';
    show();
    await press('New key');
    await user.type(await screen.findByLabelText('Name'), 'Laptop');
    await press('Create key');
    expect((await screen.findByRole('alert')).textContent).toContain(refusal);
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Laptop');
  });

  it('shows the last use, and removes a key only after a question', async () => {
    keys = [view({ lastUsedAt: '2026-12-29T10:00:00.000Z' })];
    show();
    expect(await screen.findByText(/^Last used /)).toBeTruthy();
    await press('Remove Laptop');
    expect(await screen.findByText('Remove Laptop?')).toBeTruthy();
    expect(calls).toEqual([]);
    await press('Remove');
    await waitFor(() => expect(screen.queryByText('Laptop')).toBeNull());
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/app-keys/652f1c2e9b1e8a0012345678' }]);
  });
});
