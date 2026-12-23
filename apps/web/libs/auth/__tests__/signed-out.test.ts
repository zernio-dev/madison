// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJson, postJson } from '@/app/(app)/paged-list';
import { keepDraft, takeDraft } from '../signed-out';
import { decideAdChange, listRoutines, renameSession } from '@/app/(app)/chat/chat-api';

const assign = vi.fn();
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  assign.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { assign });
});
afterEach(() => vi.unstubAllGlobals());

const answer = (status: number) => fetchMock.mockImplementation(async () => Response.json({ message: 'no' }, { status }));

describe('a request from a tab whose session has ended', () => {
  it.each([
    ['a read', () => getJson('/api/stream')],
    ['a write', () => postJson('/api/sweep', {})],
    ['a chat read', () => listRoutines()],
    ['a chat write', () => renameSession({ sessionId: 's', title: 't' })],
  ])('%s opens the login page with a plain message', async (_name, request) => {
    answer(401);
    await expect(request()).rejects.toThrow();
    expect(assign).toHaveBeenCalledWith('/?error=signed_out');
  });

  it('comes back to the page after the login', async () => {
    vi.stubGlobal('location', { assign, pathname: '/chat', search: '?conversation=652f1c2e9b1e8a0012345678' });
    answer(401);
    await expect(getJson('/api/stream')).rejects.toThrow();
    const login = new URL(assign.mock.calls[0]![0] as string, 'https://madison.test');
    expect(Object.fromEntries(login.searchParams)).toEqual({
      error: 'signed_out',
      next: '/chat?conversation=652f1c2e9b1e8a0012345678',
    });
  });

  it('keeps an unsent message for after the login, once', async () => {
    answer(401);
    await expect(getJson('/api/stream')).rejects.toThrow();
    keepDraft('A long question');
    expect(takeDraft()).toBe('A long question');
    expect(takeDraft()).toBeNull();
  });

  it('stays on the page for any other refusal', async () => {
    for (const status of [403, 404, 500]) {
      answer(status);
      await expect(getJson('/api/stream')).rejects.toThrow('no');
    }
    expect(assign).not.toHaveBeenCalled();
  });

  it('does not take Zernio’s own 401 on an ad change for a logout', async () => {
    answer(401);
    await expect(decideAdChange({ changeId: 'c', decision: 'approve' })).rejects.toThrow('no');
    expect(assign).not.toHaveBeenCalled();
  });
});
