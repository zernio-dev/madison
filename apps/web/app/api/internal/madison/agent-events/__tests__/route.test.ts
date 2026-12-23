import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ ingestAgentEvents: vi.fn() }));
vi.mock('@madison/core/madison', async () => ({
  agentEventSchema: (await vi.importActual<typeof import('@madison/core/madison/chat/contract')>('@madison/core/madison/chat/contract'))
    .agentEventSchema,
  ingestAgentEvents: h.ingestAgentEvents,
}));

import { POST } from '../route';

const SESSION_ID = '65f000000000000000000001';
const TOKEN = 'callback-token-of-at-least-24-chars';
const event = (seq: number, sessionId = SESSION_ID) => ({
  seq,
  sessionId,
  ts: '2026-12-03T10:00:00.000Z',
  type: 'assistant.text',
  payload: { text: 'hi' },
});
const post = ({ body, auth = `Bearer ${TOKEN}` }: { body: unknown; auth?: string | null }) =>
  POST(
    new NextRequest('https://madison.test/api/internal/madison/agent-events', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(auth === null ? {} : { Authorization: auth }) },
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', TOKEN);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/internal/madison/agent-events', () => {
  it('stores a batch for a known chat and answers the seq it stored up to', async () => {
    h.ingestAgentEvents.mockResolvedValue({ ackSeq: 2 });

    const response = await post({ body: { sessionId: SESSION_ID, events: [event(1), event(2)] } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ackSeq: 2 });
    expect(h.ingestAgentEvents).toHaveBeenCalledWith({ sessionId: SESSION_ID, events: [event(1), event(2)] });
  });

  it("answers 404 for a chat Madison's database does not have, so madison-agentd drops its backlog", async () => {
    h.ingestAgentEvents.mockResolvedValue(null);
    expect((await post({ body: { sessionId: SESSION_ID, events: [event(1)] } })).status).toBe(404);
  });

  it('refuses a wrong or missing token, and every token while the secret is unset, before reading the body', async () => {
    const body = { sessionId: SESSION_ID, events: [event(1)] };
    expect((await post({ body, auth: 'Bearer wrong' })).status).toBe(401);
    expect((await post({ body, auth: null })).status).toBe(401);
    vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', '');
    expect((await post({ body, auth: 'Bearer ' })).status).toBe(401);
    expect(h.ingestAgentEvents).not.toHaveBeenCalled();
  });

  it('refuses a batch with an event of another chat, or a malformed one', async () => {
    expect((await post({ body: { sessionId: SESSION_ID, events: [event(1, '65f000000000000000000002')] } })).status).toBe(400);
    expect((await post({ body: { sessionId: 'nope', events: [] } })).status).toBe(400);
    expect((await post({ body: { sessionId: SESSION_ID, events: [{ seq: 0 }] } })).status).toBe(400);
    expect(h.ingestAgentEvents).not.toHaveBeenCalled();
  });
});
