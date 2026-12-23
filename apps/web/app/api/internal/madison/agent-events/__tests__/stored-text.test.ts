import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

// The events of a chat from the agent service's own log and sender to the real route and the real tables: Postgres refuses a NUL and
// half of an emoji in a `jsonb`, and one of them must not stop the record of the chat.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, ...rest } = typeof config === 'string' ? { text: config } : config;
    const { rows, affectedRows } = await h.client.query(text, values ?? (rest as { values?: unknown[] }).values ?? [], { rowMode });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  const connection = { query, release: () => {}, on: () => connection };
  class Pool {
    query = query;
    on = () => this;
    connect = async () => connection;
  }
  return { Pool, default: { Pool } };
});

import { CallbackSender } from '../../../../../../../server/src/callback.ts';
import { Store } from '../../../../../../../server/src/store.ts';
import { POST } from '../route';

const MIGRATIONS = fileURLToPath(new URL('../../../../../../../../packages/core/drizzle', import.meta.url));
const CHAT = 'a'.repeat(24);
const TOKEN = 'callback-token-of-at-least-24-chars';

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', TOKEN);
  h.client = new PGlite();
  await migrate(drizzle(h.client), { migrationsFolder: MIGRATIONS });
  await h.client.query(
    `insert into madison_chat_sessions (id, user_email, workspace_id, created_at, updated_at) values ($1, 'ana@example.com', 'zernio', now(), now())`,
    [CHAT],
  );
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await h.client.close();
});

it('a chat whose events the app refused until now goes on, with every event', async () => {
  const store = new Store(':memory:');
  store.createSession({ id: CHAT, userEmail: 'ana@example.com', permissionMode: 'default', model: null });
  const post = (body: BodyInit | null | undefined) =>
    POST(
      new NextRequest('https://madison.test/api/internal/madison/agent-events', {
        method: 'POST',
        body: String(body),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      }),
    );

  store.append(CHAT, 'user.message', { messageId: 'm1', text: 'Which ads are sold out? 😀' });
  store.append(CHAT, 'tool.result', { content: 'Sold out 😀'.slice(0, -1), 'a\0key': '\0' });
  store.append(CHAT, 'session.status', { status: 'idle' });
  // As the sender of the version before sent them: nothing of the batch is stored, so the same events wait in the log.
  const before = await post(JSON.stringify({ sessionId: CHAT, events: store.eventsAfter(CHAT, 0) }));
  expect(before.status).toBe(500);
  expect(store.sessionsWithBacklog()).toEqual([CHAT]);

  const sender = new CallbackSender(store, {
    baseUrl: 'https://madison.test',
    token: TOKEN,
    fetchImpl: ((_url: string, init: RequestInit) => post(init.body)) as unknown as typeof fetch,
    sleep: async () => sender.stop(),
  });
  await sender.notify(CHAT);

  expect(store.sessionsWithBacklog()).toEqual([]);
  const { rows } = await h.client.query<{ payload: unknown }>('select payload from madison_chat_events order by seq');
  expect(rows.map((row) => row.payload)).toEqual([
    { messageId: 'm1', text: 'Which ads are sold out? 😀' },
    { content: 'Sold out \ufffd', 'a\ufffdkey': '\ufffd' },
    { status: 'idle' },
  ]);
});
