import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { findChatReport, publishChatReport, upsertChatReport } from '../repositories/chat-reports.repository';
import type { MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const SESSION_ID = '65f0000000000000000000ab';
const REPORT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
let statements: Statement[];

/** `rows`: the answer of each statement, in order; none after them. */
function fakeDb(rows: unknown[][][] = []): MadisonDb {
  const client = {
    query: async (statement: Statement | string, params?: unknown[]) => {
      const text = (typeof statement === 'string' ? statement : statement.text).toLowerCase().replace(/\s+/g, ' ');
      statements.push({ text, values: typeof statement === 'string' ? (params ?? []) : (statement.values ?? params ?? []) });
      const answer = rows.shift() ?? [];
      return { rows: answer, rowCount: answer.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

beforeEach(() => {
  statements = [];
});

describe('chat reports repository', () => {
  it('upserts by report id, replacing the row only with a higher revision from the same conversation', async () => {
    await upsertChatReport(fakeDb(), {
      workspaceId: 'zernio',
      sessionId: SESSION_ID,
      createdByEmail: 'mia@example.com',
      report: { reportId: REPORT_ID, revision: 3, title: 'Weekly report', blocks: [{ type: 'markdown', text: 'Hi' }] },
    });
    const [upsert] = statements;
    expect(upsert.text).toContain('insert into "madison_chat_reports"');
    expect(upsert.text).toContain('on conflict ("id") do update set');
    expect(upsert.text).toMatch(
      /where \("madison_chat_reports"\."workspace_id" = \$\d+ and "madison_chat_reports"\."revision" < \$\d+ and "madison_chat_reports"\."session_id" = \$\d+\)/,
    );
    expect(upsert.values).toEqual(expect.arrayContaining(['zernio', REPORT_ID, SESSION_ID, 'mia@example.com', 'Weekly report', 3]));
  });
  it('publishes a report of a cloud chat: a new row at revision 1, or the next revision of a report of the same chat', async () => {
    const content = { title: 'Weekly report', blocks: [{ type: 'markdown' as const, text: 'Hi' }] };
    const input = { workspaceId: 'zernio', sessionId: SESSION_ID, content };
    // No such chat, or a deleted one: nothing is written.
    expect(await publishChatReport(fakeDb(), input)).toBeNull();
    expect(statements).toHaveLength(1);
    expect(statements[0].text).toContain('"madison_chat_sessions"."deleted_at" is null');
    expect(statements[0].values).toEqual(expect.arrayContaining(['zernio', SESSION_ID]));

    const rows = [[['mia@example.com']], [[REPORT_ID, 1]], [['mia@example.com']], [[REPORT_ID, 2]]];
    statements = [];
    const db = fakeDb(rows);
    expect(await publishChatReport(db, input)).toEqual({ reportId: REPORT_ID, revision: 1 });
    expect(statements[1].text).toContain('insert into "madison_chat_reports"');
    expect(statements[1].values).toEqual(expect.arrayContaining(['zernio', SESSION_ID, 'mia@example.com', 'Weekly report']));
    expect(await publishChatReport(db, { ...input, reportId: REPORT_ID })).toEqual({ reportId: REPORT_ID, revision: 2 });
    expect(statements[3].text).toContain('"revision" = "madison_chat_reports"."revision" + 1');
    expect(statements[3].text).toMatch(
      /where \("madison_chat_reports"\."workspace_id" = \$\d+ and "madison_chat_reports"\."session_id" = \$\d+ and "madison_chat_reports"\."id" = \$\d+\)/,
    );
  });
  it('publishes no sign that the database refuses', async () => {
    const content = { title: 'A\0B \ud83d', blocks: [{ type: 'markdown' as const, text: 'cut \ud83d' }] };
    await publishChatReport(fakeDb([[['mia@example.com']], [[REPORT_ID, 1]]]), { workspaceId: 'zernio', sessionId: SESSION_ID, content });
    expect(statements[1].values).toContain('A\ufffdB \ufffd');
    expect(JSON.stringify(statements[1].values)).toContain('cut \ufffd');
  });
  it('reads a report only while its conversation is not deleted', async () => {
    expect(await findChatReport(fakeDb(), { workspaceId: 'zernio', reportId: REPORT_ID })).toBeNull();
    expect(statements[0].text).toContain('inner join "madison_chat_sessions"');
    expect(statements[0].text).toContain('"madison_chat_reports"."workspace_id" = $');
    expect(statements[0].text).toContain('"madison_chat_sessions"."deleted_at" is null');
  });
});
