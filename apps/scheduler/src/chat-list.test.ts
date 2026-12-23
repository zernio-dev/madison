import { randomUUID } from 'node:crypto';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, describe, vi } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@madison/core/db', () => ({ getDb: () => h.db }));

const { listChatSessions } = await import('@madison/core/madison/chat/list-sessions');

type Event = [type: string, payload?: Record<string, unknown>];
const asked: Event = ['user.message', { text: 'Why?' }];
const ended = (status: string): Event => ['turn.completed', { status, result: 'x'.repeat(50) }];
const idle: Event = ['session.status', { status: 'idle' }];
const steps = (count: number): Event[] => Array.from({ length: count }, () => ['tool.result', { content: 'ok' }]);

/** Each chat by its title, with its events, and how the list says that its last turn ended. */
const CHATS: Array<[title: string, events: Event[], lastTurn: string | null]> = [
  ['new', [], null],
  ['done', [asked, ended('success'), idle], 'success'],
  ['failed, with what comes after the end', [asked, ended('success'), idle, asked, ended('error'), idle, ['session.staged', {}]], 'error'],
  ['stopped', [asked, ended('interrupted'), idle], 'interrupted'],
  ['an end that this version does not know', [asked, ended('gone')], 'error'],
  ['a newer message', [asked, ended('error'), idle, asked], null],
  ['edited after it failed', [asked, ended('error'), idle, ['session.rewound', { seq: 1 }]], null],
  ['many steps since the message', [asked, ended('error'), asked, ...steps(80)], null],
];

const card = (requestId: string): Event => ['request.opened', { requestId, kind: 'question' }];
const answer = (requestId: string): Event => ['request.resolved', { requestId }];
/** Each chat by its title, with its status and its events, and whether the list says that it waits for a person. */
const OPEN: Array<[title: string, status: string, events: Event[], asks: boolean]> = [
  ['runs', 'running', [asked, ...steps(3)], false],
  ['a card, and the status comes later', 'running', [asked, card('q1'), ['session.staged', {}]], true],
  ['the card is answered', 'running', [asked, card('q1'), answer('q1')], false],
  ['one of two is answered', 'running', [asked, card('q1'), card('q2'), answer('q1')], true],
  ['a card that an older turn left open', 'running', [asked, card('q1'), ended('error'), asked, ...steps(2)], false],
  ['the status says it', 'waiting', [asked, card('q1'), ...steps(60)], true],
  ['answered, and it waits for a place', 'queued', [asked, card('q1'), answer('q1')], false],
];

describe.skipIf(!SERVER_URL && !process.env.CI)('the list of chats on a real Postgres', () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const databaseUrl = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  let pool: Pool;
  let server: Pool;

  const addChat = async (workspaceId: string, number: number, title: string, events: Event[], status = 'idle') => {
    const id = `${{ acme: 'a', open: 'c' }[workspaceId] ?? 'b'}${number}`.padEnd(24, '0');
    await pool.query(
      `insert into madison_chat_sessions (id, workspace_id, user_email, title, last_seq, status, created_at, updated_at)
       values ($1, $2, 'mia@example.com', $3, $4, $5, now(), now())`,
      [id, workspaceId, title, events.length, status],
    );
    for (const [index, [type, payload]] of events.entries())
      await pool.query(
        `insert into madison_chat_events (id, workspace_id, session_id, seq, type, payload, ts, created_at)
         values ($1, $2, $3, $4, $5, $6, now(), now())`,
        [randomUUID().replaceAll('-', '').slice(0, 24), workspaceId, id, index + 1, type, JSON.stringify(payload ?? {})],
      );
  };

  beforeAll(async () => {
    server = new Pool({ connectionString: SERVER_URL });
    await server.query(`CREATE DATABASE ${name}`);
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
    pool = new Pool({ connectionString: databaseUrl() });
    h.db = drizzle(pool, { casing: 'snake_case' }) as NodePgDatabase;
    for (const [index, [title, events]] of CHATS.entries()) await addChat('acme', index, title, events);
    for (const [index, [title, status, events]] of OPEN.entries()) await addChat('open', index, title, events, status);
    await addChat('other', 0, 'of another workspace', [asked, ended('error')]);
  });
  afterAll(async () => {
    await pool?.end();
    // Not by force: that cuts a connection that is still closing, and the test run counts it as an error.
    await server?.query(`drop database if exists ${name}`);
    await server?.end();
  });

  it('says how the last turn of each chat ended, by its last events', async () => {
    const { items, total } = await listChatSessions({ workspaceId: 'acme', limit: 100, skip: 0 });
    expect(total).toBe(CHATS.length);
    expect(Object.fromEntries(items.map(({ title, lastTurn }) => [title, lastTurn]))).toEqual(
      Object.fromEntries(CHATS.map(([title, , lastTurn]) => [title, lastTurn])),
    );
  });

  it('says which chats wait for a person, also when the card is there before the status', async () => {
    const { items } = await listChatSessions({ workspaceId: 'open', limit: 100, skip: 0 });
    expect(Object.fromEntries(items.map(({ title, asks }) => [title, asks]))).toEqual(
      Object.fromEntries(OPEN.map(([title, , , asks]) => [title, asks])),
    );
  });
});
