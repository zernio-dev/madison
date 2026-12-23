import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  contiguousAck,
  findChatSession,
  findChatTitles,
  findLastChatEvent,
  listChatEvents,
  listChatSessions,
  listDeletedChatSessions,
  markChatSessionDeleted,
  listExpiredDeletedChatIds,
  purgeChatSession,
  renameChatSession,
  restoreChatSession,
  storeChatEvents,
} from '../repositories/chat.repository';
import type { MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const SESSION_ID = '65f0000000000000000000ab';
let statements: Statement[];
let answers: unknown[][][];

function fakeDb(): MadisonDb {
  const client = {
    query: async (statement: Statement | string, params?: unknown[]) => {
      const text = (typeof statement === 'string' ? statement : statement.text).toLowerCase().replace(/\s+/g, ' ');
      if (/^(begin|commit|rollback)/.test(text)) return { rows: [], rowCount: 0, fields: [] };
      statements.push({ text, values: typeof statement === 'string' ? (params ?? []) : (statement.values ?? params ?? []) });
      const rows = answers.shift() ?? [];
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

const event = (seq: number) => ({
  seq,
  sessionId: SESSION_ID,
  ts: '2026-10-14T10:00:00.000Z',
  type: 'assistant.message',
  payload: { messageId: `m${seq}` },
});

beforeEach(() => {
  statements = [];
  answers = [];
});

describe('contiguousAck', () => {
  it('stops at the first gap so the sender resends from there', () => {
    expect(contiguousAck({ from: 0, seqs: [1, 2, 3] })).toBe(3);
    expect(contiguousAck({ from: 3, seqs: [4, 5, 7, 8] })).toBe(5);
    expect(contiguousAck({ from: 0, seqs: [2, 3] })).toBe(0);
    expect(contiguousAck({ from: 6, seqs: [] })).toBe(6);
  });
});

describe('chat repository', () => {
  it('storeChatEvents overwrites a seq it already holds and moves the ack past what is now unbroken', async () => {
    answers = [[[SESSION_ID]], [], [[5], [6], [8]], []];
    const ack = await storeChatEvents(fakeDb(), {
      session: { workspaceId: 'w', id: SESSION_ID, lastSeq: 4 },
      events: [event(5), event(6), event(8)],
      state: { status: 'running' },
    });
    expect(ack).toBe(6);
    const [lock, insert, scan, update] = statements;
    expect(lock.text).toMatch(/from "madison_chat_sessions" where .* for update$/);
    expect(lock.values).toEqual(['w', SESSION_ID]);
    expect(insert.text).toContain('insert into "madison_chat_events"');
    expect(insert.text).toContain(
      'on conflict ("workspace_id","session_id","seq") do update set "type" = excluded.type, "payload" = excluded.payload, "ts" = excluded.ts',
    );
    expect(insert.values.filter((value) => value === 'w')).toHaveLength(3);
    expect(scan.text).toContain(
      '("madison_chat_events"."workspace_id" = $1 and "madison_chat_events"."session_id" = $2 and "madison_chat_events"."seq" > $3)',
    );
    expect(scan.values).toEqual(expect.arrayContaining(['w', SESSION_ID, 4]));
    expect(update.text).toContain('update "madison_chat_sessions" set "status" = $1, "last_seq" = $2');
    expect(update.values).toEqual(expect.arrayContaining(['running', 6, 'w', SESSION_ID]));
  });
  it('storeChatEvents with an empty batch only reports where the session stands', async () => {
    answers = [[[SESSION_ID]], [], []];
    expect(await storeChatEvents(fakeDb(), { session: { workspaceId: 'w', id: SESSION_ID, lastSeq: 9 }, events: [], state: {} })).toBe(9);
    expect(statements.some((statement) => statement.text.startsWith('insert'))).toBe(false);
  });
  it('storeChatEvents writes nothing for a chat that a purge removed meanwhile', async () => {
    const session = { workspaceId: 'w', id: SESSION_ID, lastSeq: 4 };
    expect(await storeChatEvents(fakeDb(), { session, events: [event(5)], state: { status: 'running' } })).toBeNull();
    expect(statements).toHaveLength(1);
  });
  it('listChatEvents reads forward from a seq, oldest first', async () => {
    await listChatEvents(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, after: 12, limit: 500 });
    expect(statements[0].text).toContain('order by "madison_chat_events"."seq" asc limit $4');
    expect(statements[0].values).toEqual(['w', SESSION_ID, 12, 500]);
  });
  it('listChatSessions puts the session with the newest activity first, with the name of the routine that opened it', async () => {
    await listChatSessions(fakeDb(), { workspaceId: 'w', limit: 50, offset: 0 });
    expect(statements[0].text).toContain(
      'left join "madison_chat_routines" on ("madison_chat_routines"."workspace_id" = "madison_chat_sessions"."workspace_id" and "madison_chat_routines"."id" = "madison_chat_sessions"."routine_id")',
    );
    expect(statements[0].text).toContain('order by "madison_chat_sessions"."updated_at" desc');
  });
  it('listChatSessions reads how the last turn ended from the last events of each chat, in its own workspace', async () => {
    await listChatSessions(fakeDb(), { workspaceId: 'w', limit: 50, offset: 0 });
    const text = statements[0].text;
    expect(text).toContain('"madison_chat_events"."workspace_id" = "madison_chat_sessions"."workspace_id"');
    expect(text).toContain('"madison_chat_events"."session_id" = "madison_chat_sessions"."id"');
    expect(text).toContain('"madison_chat_events"."seq" > "madison_chat_sessions"."last_seq" - 50');
    expect(text).toContain('order by "madison_chat_events"."seq" desc limit 1');
    // An open card is looked for only in a chat that runs, and in the same workspace.
    expect(text).toContain(`("madison_chat_sessions"."status" = 'running' and exists (`);
    expect(text).toContain('opened.workspace_id = "madison_chat_sessions"."workspace_id"');
    expect(text).toContain('later.workspace_id = opened.workspace_id');
  });
  it('listChatSessions narrows to the runs of one routine', async () => {
    await listChatSessions(fakeDb(), { workspaceId: 'w', limit: 50, offset: 0, routineId: '65f0000000000000000000d1' });
    expect(statements[0].text).toContain(
      'where ("madison_chat_sessions"."workspace_id" = $1 and "madison_chat_sessions"."deleted_at" is null and "madison_chat_sessions"."routine_id" = $2)',
    );
    expect(statements[0].values).toEqual(['w', '65f0000000000000000000d1', 50]);
  });
  it('leaves a deleted chat out of every staff read, while the callback still finds it', async () => {
    await listChatSessions(fakeDb(), { workspaceId: 'w', limit: 50, offset: 0 });
    await findChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID });
    await findChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, includeDeleted: true });
    expect(statements[0].text).toContain(
      'where ("madison_chat_sessions"."workspace_id" = $1 and "madison_chat_sessions"."deleted_at" is null)',
    );
    expect(statements[1].text).toContain('"madison_chat_sessions"."deleted_at" is null');
    expect(statements[2].text).not.toContain('deleted_at" is null');
    await findChatTitles(fakeDb(), { workspaceId: 'w', sessionIds: [SESSION_ID] });
    expect(statements[3].text).toContain('"madison_chat_sessions"."deleted_at" is null');
    expect(await findChatTitles(fakeDb(), { workspaceId: 'w', sessionIds: [] })).toEqual([]);
    expect(statements).toHaveLength(4);
  });
  it('marks a chat deleted and closed once, and renames only a chat that is still listed', async () => {
    const now = new Date('2026-10-14T10:00:00Z');
    answers = [[[SESSION_ID]], [], [[SESSION_ID]]];
    expect(await markChatSessionDeleted(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, now })).toBe(true);
    expect(await markChatSessionDeleted(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, now })).toBe(false);
    expect(statements[0].text).toContain('update "madison_chat_sessions" set "status" = $1, "deleted_at" = $2');
    expect(statements[0].text).toContain('"madison_chat_sessions"."deleted_at" is null');
    expect(await renameChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, title: 'Brand pause' })).toBe(true);
    expect(statements[2].text).toContain('set "title" = $1');
    expect(statements[2].text).toContain('"madison_chat_sessions"."deleted_at" is null');
  });

  it('lists the chats deleted since the window opened, last deleted first', async () => {
    const since = new Date('2026-09-14T10:00:00Z');
    await listDeletedChatSessions(fakeDb(), { workspaceId: 'w', since, limit: 100 });
    expect(statements[0].text).toContain('("madison_chat_sessions"."workspace_id" = $1 and "madison_chat_sessions"."deleted_at" >= $2)');
    expect(statements[0].text).toContain('order by "madison_chat_sessions"."deleted_at" desc');
    expect(statements[0].values).toEqual(expect.arrayContaining(['w', since.toISOString(), 100]));
  });
  it('restores only a chat deleted inside the window, back to idle', async () => {
    const since = new Date('2026-09-14T10:00:00Z');
    answers = [[[SESSION_ID]], []];
    expect(await restoreChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, since })).toBe(true);
    expect(await restoreChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, since })).toBe(false);
    expect(statements[0].text).toContain('update "madison_chat_sessions" set "status" = $1, "deleted_at" = $2');
    expect(statements[0].text).toContain('"madison_chat_sessions"."id" = $5 and "madison_chat_sessions"."deleted_at" >= $6');
    expect(statements[0].values).toEqual(expect.arrayContaining(['idle', null, 'w', SESSION_ID, since.toISOString()]));
  });
  it('purges one chat in Deleted: its row, then its events and follow-ups, in one transaction; nothing more when the row is not there', async () => {
    answers = [[[SESSION_ID]], [], [], []];
    expect(await purgeChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID })).toBe(true);
    expect(await purgeChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID })).toBe(false);
    expect(statements).toHaveLength(4);
    expect(statements[0].text).toContain(
      'delete from "madison_chat_sessions" where ("madison_chat_sessions"."workspace_id" = $1 and "madison_chat_sessions"."id" = $2 and "madison_chat_sessions"."deleted_at" is not null)',
    );
    expect(statements[1].text).toContain(
      'delete from "madison_chat_events" where ("madison_chat_events"."workspace_id" = $1 and "madison_chat_events"."session_id" = $2)',
    );
    expect(statements[2].text).toContain(
      'delete from "madison_chat_routines" where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."kind" = $2 and "madison_chat_routines"."thread_session_id" = $3)',
    );
    expect(statements[2].values).toEqual(['w', 'followup', SESSION_ID]);
    expect(statements[3].text).toContain('delete from "madison_chat_sessions"');
  });
  it('the daily purge removes a chat only while it is still deleted before the cut-off, checked by the delete itself', async () => {
    const expiredBefore = new Date('2026-09-14T10:00:00Z');
    answers = [[]];
    expect(await purgeChatSession(fakeDb(), { workspaceId: 'w', sessionId: SESSION_ID, expiredBefore })).toBe(false);
    expect(statements).toHaveLength(1);
    expect(statements[0].text).toContain('"madison_chat_sessions"."id" = $2 and "madison_chat_sessions"."deleted_at" < $3');
    expect(statements[0].values).toEqual(['w', SESSION_ID, expiredBefore.toISOString()]);
  });
  it('lists the chats deleted before the cut-off, oldest first, for the daily purge', async () => {
    const olderThan = new Date('2026-09-14T10:00:00Z');
    answers = [[[SESSION_ID]]];
    expect(await listExpiredDeletedChatIds(fakeDb(), { workspaceId: 'w', olderThan, limit: 100, skip: ['c7'] })).toEqual([SESSION_ID]);
    expect(statements[0].text).toContain(
      '("madison_chat_sessions"."workspace_id" = $1 and "madison_chat_sessions"."deleted_at" < $2 and "madison_chat_sessions"."id" not in ($3))',
    );
    expect(statements[0].text).toContain('order by "madison_chat_sessions"."deleted_at" asc');
    expect(statements[0].values).toEqual(['w', olderThan.toISOString(), 'c7', 100]);
  });
});

describe('findLastChatEvent', () => {
  it("reads the newest stored event of one type in the workspace's chat", async () => {
    answers = [[]];
    expect(await findLastChatEvent(fakeDb(), { workspaceId: 'zernio', sessionId: SESSION_ID, type: 'user.message' })).toBeNull();
    expect(statements[0]!.text).toContain(
      'where ("madison_chat_events"."workspace_id" = $1 and "madison_chat_events"."session_id" = $2 and "madison_chat_events"."type" = $3)',
    );
    expect(statements[0]!.text).toContain('order by "madison_chat_events"."seq" desc limit $4');
    expect(statements[0]!.values).toEqual(['zernio', SESSION_ID, 'user.message', 1]);
  });
  it('with a seq, reads only the event at that seq', async () => {
    answers = [[]];
    await findLastChatEvent(fakeDb(), { workspaceId: 'zernio', sessionId: SESSION_ID, type: 'user.message', seq: 7 });
    expect(statements[0]!.text).toContain('"madison_chat_events"."type" = $3 and "madison_chat_events"."seq" = $4)');
    expect(statements[0]!.values).toEqual(['zernio', SESSION_ID, 'user.message', 7, 1]);
  });
});
