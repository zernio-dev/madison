import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimChatRoutine,
  deleteChatFollowup,
  findChatRoutine,
  insertChatRoutine,
  listChatFollowups,
  listChatRoutines,
  listDeletedChatRoutines,
  countLiveChatRoutines,
  hasDueChatRoutine,
  listDueChatRoutines,
  markChatRoutineDeleted,
  purgeChatRoutine,
  purgeExpiredChatRoutines,
  restoreChatRoutine,
  updateChatRoutine,
} from '../repositories/chat-routines.repository';
import { ROUTINE_WAITS } from '../stored-errors';
import type { MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const ROUTINE_ID = '65f0000000000000000000ab';
const NOW = new Date('2026-10-17T10:00:00Z');
let statements: Statement[];
let answers: unknown[][][];

function fakeDb(): MadisonDb {
  const client = {
    query: async (statement: Statement | string, params?: unknown[]) => {
      const text = (typeof statement === 'string' ? statement : statement.text).toLowerCase().replace(/\s+/g, ' ');
      statements.push({ text, values: typeof statement === 'string' ? (params ?? []) : (statement.values ?? params ?? []) });
      const rows = answers.shift() ?? [];
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

const row = [ROUTINE_ID, 'Weekly CPA report', 'Report CPA by campaign', 'mia@example.com', NOW, NOW];

beforeEach(() => {
  statements = [];
  answers = [];
});

describe('chat routines repository', () => {
  it('lists every routine by name, leaving the follow-ups to their chats', async () => {
    await listChatRoutines(fakeDb(), { workspaceId: 'w' });
    expect(statements[0].text).toContain(
      'from "madison_chat_routines" where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."kind" = $2 and "madison_chat_routines"."deleted_at" is null) order by "madison_chat_routines"."name" asc',
    );
    expect(statements[0].values).toEqual(['w', 'routine']);
  });
  it('lists the follow-ups still to run in one chat, soonest first, with those that did not run at their time', async () => {
    await listChatFollowups(fakeDb(), { workspaceId: 'w', sessionId: '65f0000000000000000000cd' });
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."kind" = $2 and "madison_chat_routines"."thread_session_id" = $3 and ("madison_chat_routines"."enabled" = $4 or "madison_chat_routines"."last_error" in ($5, $6, $7)) and "madison_chat_routines"."deleted_at" is null)',
    );
    expect(statements[0].text).toContain('order by "madison_chat_routines"."next_run_at" asc');
    expect(statements[0].values).toEqual([
      'w',
      'followup',
      '65f0000000000000000000cd',
      true,
      ROUTINE_WAITS.missed,
      ROUTINE_WAITS.makerGone,
      ROUTINE_WAITS.makerViewsOnce,
    ]);
  });
  it('picks the enabled routines whose next run is due', async () => {
    await listDueChatRoutines(fakeDb(), { workspaceId: 'w', now: NOW, limit: 10 });
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."enabled" = $2 and "madison_chat_routines"."next_run_at" <= $3 and "madison_chat_routines"."deleted_at" is null)',
    );
  });
  it('reads a page of due routines without their text, and the next page after the last one', async () => {
    const after = { id: ROUTINE_ID, nextRunAt: NOW };
    await listDueChatRoutines(fakeDb(), { workspaceId: 'w', now: NOW, after, limit: 10 });
    expect(statements[0].text).toMatch(/^select "id", "kind", "schedule", "next_run_at", "last_error" from "madison_chat_routines"/);
    expect(statements[0].text).toContain(
      '("madison_chat_routines"."next_run_at" > $4 or ("madison_chat_routines"."next_run_at" = $5 and "madison_chat_routines"."id" > $6))',
    );
    expect(statements[0].text).toContain('limit $7');
    expect(statements[0].values.at(-1)).toBe(10);
  });
  it('reads one id to know whether a routine is due', async () => {
    answers = [[[ROUTINE_ID]], []];
    expect(await hasDueChatRoutine(fakeDb(), { workspaceId: 'w', now: NOW })).toBe(true);
    expect(await hasDueChatRoutine(fakeDb(), { workspaceId: 'w', now: NOW })).toBe(false);
    expect(statements[0].text).toMatch(/^select "id" from "madison_chat_routines" .* limit \$4$/);
    expect(statements[0].values.at(-1)).toBe(1);
  });
  it('counts the routines outside Deleted, paused ones too, and the follow-ups still to run', async () => {
    await countLiveChatRoutines(fakeDb(), { workspaceId: 'w' });
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $1 and ("madison_chat_routines"."kind" = $2 or "madison_chat_routines"."enabled" = $3) and "madison_chat_routines"."deleted_at" is null)',
    );
    expect(statements[0].values).toEqual(['w', 'routine', true]);
  });
  it('claims a run only while the routine still holds the due time this caller read', async () => {
    const next = new Date('2026-10-18T10:00:00Z');
    answers = [[row], []];
    expect(await claimChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, dueAt: NOW, nextRunAt: next })).toMatchObject({
      id: ROUTINE_ID,
    });
    expect(await claimChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, dueAt: NOW, nextRunAt: next })).toBeNull();
    expect(statements[0].text).toContain('update "madison_chat_routines" set "updated_at" = $1, "next_run_at" = $2');
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $3 and "madison_chat_routines"."id" = $4 and "madison_chat_routines"."enabled" = $5 and "madison_chat_routines"."next_run_at" = $6 and "madison_chat_routines"."deleted_at" is null)',
    );
  });
  it('writes the end of a run only while the routine runs in the name of the same person', async () => {
    const mine = { workspaceId: 'w', routineId: ROUTINE_ID, userEmail: 'mia@example.com' };
    expect(await claimChatRoutine(fakeDb(), { ...mine, dueAt: NOW, nextRunAt: NOW })).toBeNull();
    expect(await updateChatRoutine(fakeDb(), { ...mine, change: { lastError: null } })).toBeNull();
    for (const { text, values } of statements) {
      expect(text).toMatch(/where .*"madison_chat_routines"\."user_email" = \$\d+/);
      expect(values).toContain('mia@example.com');
    }
  });
  it('inserts a routine under whoever wrote it and reads the row back', async () => {
    answers = [[row]];
    const inserted = await insertChatRoutine(fakeDb(), {
      workspaceId: 'w',
      name: 'Weekly CPA report',
      prompt: 'Report CPA by campaign',
      userEmail: 'mia@example.com',
    });
    expect(inserted).toMatchObject({ id: ROUTINE_ID, name: 'Weekly CPA report', userEmail: 'mia@example.com' });
    expect(statements[0].text).toContain('insert into "madison_chat_routines"');
    expect(statements[0].values).toEqual(expect.arrayContaining(['w', 'Weekly CPA report', 'Report CPA by campaign', 'mia@example.com']));
  });
  it('updates name and prompt together and answers null for a routine that is not there', async () => {
    answers = [[row], []];
    const change = { name: 'Weekly CPA report', prompt: 'Report CPA by campaign' };
    expect(await updateChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, change })).toMatchObject({ id: ROUTINE_ID });
    expect(await updateChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, change })).toBeNull();
    expect(statements[0].text).toContain('update "madison_chat_routines" set "name" = $1, "prompt" = $2');
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $4 and "madison_chat_routines"."id" = $5 and "madison_chat_routines"."deleted_at" is null)',
    );
  });
  it('finds a routine in Deleted only when asked to', async () => {
    await findChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID });
    await findChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, includeDeleted: true });
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."id" = $2 and "madison_chat_routines"."deleted_at" is null)',
    );
    expect(statements[1].text).not.toContain(
      'where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."id" = $2 and "madison_chat_routines"."deleted_at"',
    );
    expect(statements[1].text).toContain('where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."id" = $2)');
  });
  it('moves a routine to Deleted paused with no next run, once, and never a follow-up', async () => {
    answers = [[row], []];
    expect(await markChatRoutineDeleted(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, now: NOW })).toMatchObject({ id: ROUTINE_ID });
    expect(await markChatRoutineDeleted(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, now: NOW })).toBeNull();
    expect(statements[0].text).toContain(
      'update "madison_chat_routines" set "updated_at" = $1, "enabled" = $2, "next_run_at" = $3, "deleted_at" = $4',
    );
    expect(statements[0].text).toContain(
      'where ("madison_chat_routines"."workspace_id" = $5 and "madison_chat_routines"."id" = $6 and "madison_chat_routines"."kind" = $7 and "madison_chat_routines"."deleted_at" is null)',
    );
    expect(statements[0].values.slice(1)).toEqual([false, null, NOW.toISOString(), 'w', ROUTINE_ID, 'routine']);
  });
  it('lists the routines deleted since a date, last deleted first', async () => {
    await listDeletedChatRoutines(fakeDb(), { workspaceId: 'w', since: NOW, limit: 500 });
    expect(statements[0].text).toContain(
      '"madison_chat_routines"."kind" = $2 and "madison_chat_routines"."deleted_at" >= $3) order by "madison_chat_routines"."deleted_at" desc',
    );
  });
  it('restores a routine deleted since a date, still paused', async () => {
    answers = [[[ROUTINE_ID]], []];
    expect(await restoreChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, since: NOW })).toBe(true);
    expect(await restoreChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID, since: NOW })).toBe(false);
    expect(statements[0].text).toContain('set "updated_at" = $1, "enabled" = $2, "next_run_at" = $3, "deleted_at" = $4');
    expect(statements[0].text).toContain('"madison_chat_routines"."deleted_at" >= $7)');
    expect(statements[0].values.slice(1, 4)).toEqual([false, null, null]);
  });
  it('purges for good only a routine in Deleted; the daily purge checks the date in the DELETE itself', async () => {
    answers = [[[ROUTINE_ID]], [], [[ROUTINE_ID], ['65f0000000000000000000cd']]];
    expect(await purgeChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID })).toBe(true);
    expect(await purgeChatRoutine(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID })).toBe(false);
    expect(await purgeExpiredChatRoutines(fakeDb(), { workspaceId: 'w', olderThan: NOW })).toBe(2);
    expect(statements[0].text).toContain(
      'delete from "madison_chat_routines" where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."id" = $2 and "madison_chat_routines"."deleted_at" is not null)',
    );
    expect(statements[2].text).toContain(
      'delete from "madison_chat_routines" where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."kind" = $2 and "madison_chat_routines"."deleted_at" < $3)',
    );
    expect(statements[2].values).toEqual(['w', 'routine', NOW.toISOString()]);
  });
  it('cancels a follow-up for good, once, and never a routine', async () => {
    answers = [[[ROUTINE_ID]], []];
    expect(await deleteChatFollowup(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID })).toBe(true);
    expect(await deleteChatFollowup(fakeDb(), { workspaceId: 'w', routineId: ROUTINE_ID })).toBe(false);
    expect(statements[0].text).toContain(
      'delete from "madison_chat_routines" where ("madison_chat_routines"."workspace_id" = $1 and "madison_chat_routines"."id" = $2 and "madison_chat_routines"."kind" = $3)',
    );
    expect(statements[0].values).toEqual(['w', ROUTINE_ID, 'followup']);
  });
});
