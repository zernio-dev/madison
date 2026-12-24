import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Brain step's run on a self-hosted Madison: its chat's status and the files of its last `session.staged`, from the
// chat's stored events (the cloud's side is in chat-cloud-routes.test.ts).
const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), findChatSession: vi.fn(), readChatSession: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({ findChatSession: h.findChatSession }));
vi.mock('@madison/core/madison/chat/list-sessions', () => ({ readChatSession: h.readChatSession }));

import { GET } from '../brain/[id]/route';

const SESSION = '652f1c2e9b1e8a0012345678';
const file = (path: string) => ({ path, status: 'added', additions: 1, deletions: 0, diff: `+${path}` });
const event = (seq: number, type: string, payload: unknown = {}) => ({ seq, type, payload });
const read = () => GET(new NextRequest(`https://madison.test/api/setup/brain/${SESSION}`), { params: Promise.resolve({ id: SESSION }) });

beforeEach(() => {
  vi.stubEnv('MADISON_MODE', 'self-hosted');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'acme', email: 'owner@example.com' });
  h.findChatSession.mockResolvedValue({ id: SESSION });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe('the Brain step run on a self-hosted Madison', () => {
  it('gives the last staged files, and none once they were committed or discarded', async () => {
    h.readChatSession.mockResolvedValue({
      session: { status: 'idle' },
      events: [
        event(1, 'session.staged', { files: [file('knowledge/a.md')] }),
        event(2, 'session.staged', { files: [file('knowledge/b.md'), { bad: 1 }], version: 'v2' }),
      ],
    });
    expect(await (await read()).json()).toEqual({ status: 'idle', staged: [file('knowledge/b.md')], version: 'v2', end: null });
    expect(h.readChatSession).toHaveBeenCalledWith({ workspaceId: 'acme', sessionId: SESSION, after: 0, limit: 1000 });

    h.readChatSession.mockResolvedValue({
      session: { status: 'idle' },
      events: [event(1, 'session.staged', { files: [file('knowledge/a.md')] }), event(2, 'session.committed', { files: [] })],
    });
    expect(await (await read()).json()).toEqual({ status: 'idle', staged: [], version: null, end: null });
  });

  it('reads the events page after page, from the last number it saw', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => event(i + 1, 'assistant.message'));
    first[10] = event(11, 'session.staged', { files: [file('knowledge/a.md')] });
    h.readChatSession
      .mockResolvedValueOnce({ session: { status: 'idle' }, events: first })
      .mockResolvedValueOnce({ session: { status: 'idle' }, events: [event(1001, 'session.staged', { files: [file('knowledge/b.md')] })] });
    expect(await (await read()).json()).toEqual({ status: 'idle', staged: [file('knowledge/b.md')], version: null, end: null });
    expect(h.readChatSession.mock.calls.map(([input]) => (input as { after: number }).after)).toEqual([0, 1000]);
  });

  it('says that the run failed, and why, also when the end of its turn is on the next page', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => event(i + 1, 'tool.result'));
    first[10] = event(11, 'session.staged', { files: [file('knowledge/a.md')] });
    first[999] = event(1000, 'error', { code: 'cloud_notice', message: 'No credit left. Then send your message again.' });
    h.readChatSession
      .mockResolvedValueOnce({ session: { status: 'idle' }, events: first })
      .mockResolvedValueOnce({ session: { status: 'idle' }, events: [event(1001, 'turn.completed', { status: 'error' })] });
    expect(await (await read()).json()).toEqual({
      status: 'idle',
      staged: [file('knowledge/a.md')],
      version: null,
      end: { text: 'No credit left. Then try again.', error: true, failed: true },
    });
  });

  it('404s a chat that is gone', async () => {
    h.readChatSession.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
    h.findChatSession.mockResolvedValue(null);
    expect((await read()).status).toBe(404);
  });
});
