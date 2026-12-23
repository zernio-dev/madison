import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { setFindingsCleared } from '../repositories/findings.repository';
import { saveSweepResults } from '../repositories/sweep-results.repository';
import type { MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const NOW = new Date('2026-10-08T10:07:00Z');
let statements: Statement[];
let answers: Array<(statement: Statement) => unknown[][]>;

function fakeDb(): MadisonDb {
  const client = {
    query: async (statement: Statement, params?: unknown[]) => {
      const recorded = { text: statement.text, values: statement.values ?? params ?? [] };
      statements.push(recorded);
      const answer = answers.find((candidate) => candidate(recorded).length > 0);
      return { rows: answer ? answer(recorded) : [], rowCount: 0, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

beforeEach(() => {
  statements = [];
  answers = [];
});

const sqlOf = (statement: Statement) => statement.text.toLowerCase().replace(/\s+/g, ' ');

describe('saveSweepResults, findings', () => {
  it('inserts, updates and links opened events to the ids the inserts received, inside one transaction', async () => {
    answers.push((s) =>
      sqlOf(s).startsWith('insert into "madison_findings"') ? [['new-id-000000000000000000', 'spend-pace:campaign:c1']] : [],
    );
    await saveSweepResults(fakeDb(), {
      workspaceId: 'w',
      sweepId: 'sweep000000000000000000a',
      customerId: '1234567890',
      now: NOW,
      changes: null,
      plan: {
        inserts: [
          {
            key: 'spend-pace:campaign:c1',
            checkKey: 'spend-pace',
            lifecycle: 'condition',
            strength: 'open',
            severity: 'warn',
            title: 't',
            scope: { campaignId: 'c1' },
            evidence: { ratio: 1.7 },
            baseline: null,
          },
        ],
        updates: [{ id: 'existing00000000000000001', set: { state: 'resolved', resolvedAt: NOW, snoozedUntil: null } }],
        events: [
          { findingKey: 'spend-pace:campaign:c1', type: 'opened', severity: 'warn', campaignId: 'c1', adGroupId: null, details: null },
          {
            findingId: 'existing00000000000000001',
            type: 'resolved',
            severity: 'warn',
            campaignId: 'c9',
            adGroupId: 'g9',
            details: { reason: 'no longer detected' },
          },
        ],
        counts: { opened: 1, escalated: 0, resolved: 1, refreshed: 0 },
        pending: {},
      },
    });
    const sql = statements.map(sqlOf);
    expect(sql[0]).toBe('begin');
    expect(sql[1]).toContain('insert into "madison_findings"');
    expect(sql[1]).toContain('returning "id", "key"');
    expect(sql[2]).toContain('update "madison_findings" set');
    expect(sql[3]).toContain('insert into "madison_events"');
    expect(statements[3].values).toEqual(
      expect.arrayContaining(['new-id-000000000000000000', 'existing00000000000000001', 'c1', 'c9', 'g9', 'sweep000000000000000000a']),
    );
    expect(sql[4]).toBe('commit');
  });
});

describe('setFindingsCleared', () => {
  const ID = 'f00000000000000000000001';

  it('clears only live problems, records who did it, and puts an acked event in the history', async () => {
    answers.push((s) => (sqlOf(s).startsWith('update "madison_findings"') ? [[ID, '1234567890', 'warn', { campaignId: 'c1' }]] : []));
    const ids = await setFindingsCleared(fakeDb(), {
      workspaceId: 'w',
      ids: [ID],
      customerId: '1234567890',
      cleared: true,
      actor: 'mia@example.com',
      now: NOW,
    });

    expect(ids).toEqual([ID]);
    const update = statements.find((s) => sqlOf(s).startsWith('update "madison_findings"'));
    expect(sqlOf(update as Statement)).toContain('"state" in ($');
    expect(update?.values).toEqual(expect.arrayContaining(['acked', 'mia@example.com', 'open', 'snoozed']));
    const event = statements.find((s) => sqlOf(s).startsWith('insert into "madison_events"'));
    expect(event?.values).toEqual(expect.arrayContaining(['1234567890', ID, 'acked', 'mia@example.com', 'warn', 'c1']));
  });

  it('brings a cleared problem back to open without a history line', async () => {
    answers.push((s) => (sqlOf(s).startsWith('update "madison_findings"') ? [[ID, '1234567890', 'warn', {}]] : []));
    await setFindingsCleared(fakeDb(), {
      workspaceId: 'w',
      ids: [ID],
      customerId: '1234567890',
      cleared: false,
      actor: 'mia@example.com',
      now: NOW,
    });

    expect(statements.find((s) => sqlOf(s).startsWith('update "madison_findings"'))?.values).toEqual(
      expect.arrayContaining(['open', null, 'acked']),
    );
    expect(statements.some((s) => sqlOf(s).startsWith('insert into "madison_events"'))).toBe(false);
  });
});
