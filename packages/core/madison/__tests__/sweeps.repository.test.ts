import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  findLastGoodSweeps,
  findLatestSweepsPerKind,
  findRunningSweep,
  finishSweep,
  insertRunningSweep,
  markAbandonedSweeps,
} from '../repositories/sweeps.repository';
import { findLatestSnapshot, saveSnapshot } from '../repositories/snapshots.repository';
import { listLiveFindings } from '../repositories/findings.repository';
import { listEvents, recordRunFailure } from '../repositories/events.repository';
import { findState, saveState } from '../repositories/state.repository';
import { saveSweepResults } from '../repositories/sweep-results.repository';
import type { ChangeEvent, MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const NOW = new Date('2026-10-08T10:07:00Z');
let statements: Statement[];
let rows: unknown[][];

function fakeDb(): MadisonDb {
  const client = {
    query: async (statement: Statement, params?: unknown[]) => {
      statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

const sqlOf = (index = 0) => statements[index].text.toLowerCase().replace(/\s+/g, ' ');
const scope = { workspaceId: 'w', kind: 'hourly' as const, customerId: '1234567890' };

beforeEach(() => {
  statements = [];
  rows = [];
});

describe('sweeps repository', () => {
  it('findLastGoodSweeps reads the newest end of a good sweep per ad account, of this workspace only', async () => {
    rows = [
      ['1234567890', '2026-10-08 09:07:00'],
      ['act_1', null],
    ];
    const found = await findLastGoodSweeps(fakeDb(), { workspaceId: 'w', customerId: ['1234567890', 'act_1'] });
    expect([...found]).toEqual([['1234567890', new Date('2026-10-08T09:07:00Z')]]);
    expect(sqlOf()).toContain('max("finished_at")');
    expect(sqlOf()).toContain('"madison_sweeps"."workspace_id" = $1');
    expect(sqlOf()).toContain('group by "madison_sweeps"."customer_id"');
    expect(statements[0].values).toEqual(['w', '1234567890', 'act_1', 'ok']);
  });
  it('insertRunningSweep returns the minted id', async () => {
    rows = [['sweep00000000000000000001']];
    const id = await insertRunningSweep(fakeDb(), { ...scope, trigger: 'manual', startedAt: NOW });
    expect(id).toBe('sweep00000000000000000001');
    expect(sqlOf()).toContain('insert into "madison_sweeps"');
    expect(statements[0].values).toEqual(expect.arrayContaining(['hourly', 'manual', 'running']));
    expect(sqlOf()).toContain(
      'on conflict ("workspace_id","customer_id","kind") where "madison_sweeps"."status" = \'running\' do nothing returning "id"',
    );
  });
  it('insertRunningSweep returns null when the lock refuses the row: a sweep of the kind runs on the account', async () => {
    expect(await insertRunningSweep(fakeDb(), { ...scope, trigger: 'cron', startedAt: NOW })).toBeNull();
  });
  it('insertRunningSweep falls back to a read and an insert on a database without the lock index', async () => {
    const answers: unknown[][][] = [[], [['sweep00000000000000000002']]];
    const client = {
      query: async (statement: Statement, params?: unknown[]) => {
        statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
        if (statements.length === 1)
          throw Object.assign(new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification'), {
            code: '42P10',
          });
        const next = answers.shift() ?? [];
        return { rows: next, rowCount: next.length, fields: [] };
      },
    };
    const db = drizzle(client as unknown as Client, { casing: 'snake_case' });
    expect(await insertRunningSweep(db, { ...scope, trigger: 'cron', startedAt: NOW })).toBe('sweep00000000000000000002');
    expect(statements.map((_, index) => sqlOf(index).split(' ')[0])).toEqual(['insert', 'select', 'insert']);
    expect(sqlOf(2)).not.toContain('on conflict');
  });
  it('insertRunningSweep skips in the fallback when a sweep of the kind runs, and throws any other error', async () => {
    let calls = 0;
    const failing = (code: string) =>
      drizzle(
        {
          query: async () => {
            calls += 1;
            if (calls === 1) throw Object.assign(new Error('refused'), { code });
            return { rows: [['running0000000000000000001']], rowCount: 1, fields: [] };
          },
        } as unknown as Client,
        { casing: 'snake_case' },
      );
    expect(await insertRunningSweep(failing('42P10'), { ...scope, trigger: 'cron', startedAt: NOW })).toBeNull();
    calls = 0;
    await expect(insertRunningSweep(failing('57P01'), { ...scope, trigger: 'cron', startedAt: NOW })).rejects.toThrow();
  });
  it('findRunningSweep reads the newest running row of the kind', async () => {
    expect(await findRunningSweep(fakeDb(), scope)).toBeNull();
    expect(statements[0].values).toEqual(['w', '1234567890', 'hourly', 'running', 1]);
    expect(sqlOf()).toContain('order by "madison_sweeps"."started_at" desc limit $5');
  });
  it('markAbandonedSweeps fails running rows older than the wall clock and hands them back', async () => {
    const olderThan = new Date('2026-10-08T09:47:00Z');
    rows = [['s0', 'hourly', 'abandoned']];
    expect(await markAbandonedSweeps(fakeDb(), { workspaceId: 'w', customerId: '1234567890', olderThan, now: NOW })).toEqual([
      { id: 's0', kind: 'hourly', error: 'abandoned' },
    ]);
    expect(sqlOf()).toContain('update "madison_sweeps" set "finished_at" = $1, "status" = $2, "error" = $3');
    expect(sqlOf()).toContain('"started_at" < $');
    expect(statements[0].values).toEqual(expect.arrayContaining(['failed', 'running', olderThan.toISOString()]));
  });
  it('finishSweep stores status, summary, report and error', async () => {
    await finishSweep(fakeDb(), {
      workspaceId: 'w',
      sweepId: 's1',
      status: 'parked',
      finishedAt: NOW,
      summary: null,
      report: null,
      error: 'every source failed',
    });
    expect(sqlOf()).toContain('update "madison_sweeps" set "finished_at" = $1, "status" = $2, "summary" = $3, "report" = $4, "error" = $5');
    expect(statements[0].values).toEqual(expect.arrayContaining(['parked', 'every source failed', 's1']));
  });
  it('findLatestSweepsPerKind keeps the newest of each kind', async () => {
    expect(await findLatestSweepsPerKind(fakeDb(), { workspaceId: 'w', customerId: '1234567890' })).toEqual({ latest: {}, finished: {} });
  });
});

describe('snapshots repository', () => {
  it('reads the snapshot off the state and writes it back there', async () => {
    expect(await findLatestSnapshot(fakeDb(), { workspaceId: 'w', customerId: 'c' })).toBeNull();
    expect(sqlOf(0)).toContain('from "madison_state"');
    await saveSnapshot(fakeDb(), { workspaceId: 'w', customerId: 'c', takenAt: NOW, payload: { campaigns: [] } });
    expect(sqlOf(1)).toContain('insert into "madison_state"');
    expect(sqlOf(1)).toContain('"snapshot"');
  });
});

describe('findings reads', () => {
  it('listLiveFindings excludes resolved rows', async () => {
    expect(await listLiveFindings(fakeDb(), { workspaceId: 'w', customerId: 'c' })).toEqual([]);
    expect(sqlOf(0)).toContain(
      '("madison_findings"."workspace_id" = $1 and "madison_findings"."customer_id" = $2 and "madison_findings"."state" <> $3)',
    );
  });
});

const change = (overrides: Partial<ChangeEvent>): ChangeEvent => ({
  eventTime: '2026-10-08 12:00:00.000001',
  at: NOW,
  actor: 'mia@example.com',
  campaignId: '11',
  adGroupId: null,
  changedFields: ['name'],
  severity: 'info',
  change: {
    operation: 'UPDATE',
    resourceType: 'CAMPAIGN',
    resourceName: 'customers/1/campaigns/11',
    client: 'GOOGLE_ADS_API',
    old: { name: 'a' },
    new: { name: 'b' },
  },
  ...overrides,
});

describe('events repository', () => {
  it('lists newest first with only the date bound when nothing else is asked', async () => {
    await listEvents(fakeDb(), { workspaceId: 'w', customerId: 'c', since: NOW, limit: 5 });
    expect(sqlOf()).toContain(
      'where ("madison_events"."workspace_id" = $1 and "madison_events"."customer_id" = $2 and "madison_events"."at" >= $3) order by "madison_events"."at" desc, "madison_events"."id" desc limit $4',
    );
  });
  it('narrows by severity, type, campaign and ad group on their own columns, and pages', async () => {
    await listEvents(fakeDb(), {
      workspaceId: 'w',
      customerId: 'c',
      since: null,
      severity: 'warn',
      type: 'change',
      campaignId: '11',
      adGroupId: '22',
      limit: 25,
      offset: 50,
    });
    expect(sqlOf()).toContain(
      '"madison_events"."workspace_id" = $1 and "madison_events"."customer_id" = $2 and "madison_events"."severity" = $3 and "madison_events"."type" = $4 and "madison_events"."campaign_id" = $5 and "madison_events"."ad_group_id" = $6',
    );
    expect(sqlOf()).not.toContain('"at" >=');
    expect(statements[0].values).toEqual(['w', 'c', 'warn', 'change', '11', '22', 25, 50]);
  });
  it('goes on after an event: the older ones, and at the same time the ones with a lower id', async () => {
    await listEvents(fakeDb(), { workspaceId: 'w', customerId: 'c', since: null, limit: 5, after: { at: NOW, id: 'e9' } });
    expect(sqlOf()).toContain(
      'and ("madison_events"."at" < $3 or ("madison_events"."at" = $4 and "madison_events"."id" < $5))) order by "madison_events"."at" desc, "madison_events"."id" desc limit $6',
    );
    expect(statements[0].values).toEqual(['w', 'c', NOW.toISOString(), NOW.toISOString(), 'e9', 5]);
  });
  it('records a broken run as critical and a parked one as warn', async () => {
    await recordRunFailure(fakeDb(), {
      workspaceId: 'w',
      customerId: 'c',
      sweepId: 's1',
      kind: 'daily',
      status: 'failed',
      error: 'db down',
      at: NOW,
    });
    await recordRunFailure(fakeDb(), {
      workspaceId: 'w',
      customerId: 'c',
      sweepId: 's2',
      kind: 'hourly',
      status: 'parked',
      error: 'every source failed',
      at: NOW,
    });
    expect(statements[0].values).toEqual(
      expect.arrayContaining(['run-failed', 'critical', JSON.stringify({ run: { kind: 'daily', status: 'failed', error: 'db down' } })]),
    );
    expect(statements[1].values).toEqual(expect.arrayContaining(['run-failed', 'warn']));
  });
});

describe('state repository', () => {
  it('reads the one row of the account and writes only the fields given', async () => {
    expect(await findState(fakeDb(), { workspaceId: 'w', customerId: 'c' })).toBeNull();
    await saveState(fakeDb(), { workspaceId: 'w', customerId: 'c', state: { pendingFindings: { k: 'v' } } });
    expect(sqlOf(1)).toContain('do update set "pending_findings" = $');
    expect(sqlOf(1)).not.toContain('"change_event_cursor" = $');
  });
});

const EMPTY_PLAN = {
  inserts: [],
  updates: [],
  events: [],
  counts: { opened: 0, escalated: 0, resolved: 0, refreshed: 0, unsnoozed: 0 },
  pending: {},
};
const steps = () => statements.map((_, index) => sqlOf(index).split(' (')[0]);

describe('saveSweepResults', () => {
  const save = (changes: Parameters<typeof saveSweepResults>[1]['changes']) =>
    saveSweepResults(fakeDb(), { workspaceId: 'w', plan: EMPTY_PLAN, changes, sweepId: 's1', customerId: 'c', now: NOW });

  it('moves the cursor only from where the sweep read, then stores the changes, all in one transaction', async () => {
    rows = [['c']];
    await save({
      events: [change({}), change({ severity: 'warn', campaignId: null })],
      readFrom: '2026-10-08 11:00:00',
      cursor: '2026-10-08 12:00:00.000001',
    });
    expect(steps()).toEqual([
      'begin',
      'insert into "madison_state"',
      'delete from "madison_events" where',
      'insert into "madison_events"',
      'commit',
    ]);
    expect(sqlOf(1)).toContain('on conflict ("workspace_id","customer_id") do update set "change_event_cursor" = $');
    expect(sqlOf(1)).toContain('where "madison_state"."change_event_cursor" is not distinct from $');
    expect(statements[1].values).toEqual(expect.arrayContaining(['2026-10-08 12:00:00.000001', '2026-10-08 11:00:00']));
    expect(statements[3].values).toEqual(expect.arrayContaining(['change', 'info', 'warn', '11', 'mia@example.com', NOW.toISOString()]));
  });
  it('replaces the rows imported from an export for the same action: same person, within three seconds of each API change', async () => {
    rows = [['c']];
    const at = new Date('2026-10-08T10:07:00.600Z');
    await save({
      events: [change({ at }), change({ at, campaignId: '12' }), change({ actor: null })],
      readFrom: '2026-10-08 11:00:00',
      cursor: '2026-10-08 12:00:00.000001',
    });
    const deletion = statements[2];
    expect(sqlOf(2)).toContain(
      '"madison_events"."workspace_id" = $1 and "madison_events"."customer_id" = $2 and "madison_events"."type" = $3 and "madison_events"."details"->\'change\'->>\'client\' = $4',
    );
    expect(sqlOf(2)).toContain(
      '("madison_events"."actor" = $5 and "madison_events"."at" between $6 and $7) or ("madison_events"."actor" = $8 and "madison_events"."at" between $9 and $10)',
    );
    expect(sqlOf(2)).not.toContain('$11');
    expect(deletion.values).toEqual([
      'w',
      'c',
      'change',
      'CHANGE_HISTORY_REPORT',
      'mia@example.com',
      '2026-10-08T10:06:57.000Z',
      '2026-10-08T10:07:03.000Z',
      'mia@example.com',
      '2026-10-08T10:06:57.000Z',
      '2026-10-08T10:07:03.000Z',
    ]);
    expect(statements[3].values.filter((value) => value === 'change')).toHaveLength(3);
  });
  it('stores nothing and fails when another sweep moved the cursor first', async () => {
    await expect(save({ events: [change({})], readFrom: '2026-10-08 11:00:00', cursor: '2026-10-08 12:00:00.000001' })).rejects.toThrow(
      'Another sweep already stored these account changes',
    );
    expect(steps()).toEqual(['begin', 'insert into "madison_state"', 'rollback']);
  });
  it('deletes nothing when no change it read names who made it', async () => {
    rows = [['c']];
    await save({ events: [change({ actor: null })], readFrom: null, cursor: '2026-10-08 12:00:00.000001' });
    expect(steps()).toEqual(['begin', 'insert into "madison_state"', 'insert into "madison_events"', 'commit']);
  });
  it('still moves the cursor when the sweep read no change', async () => {
    rows = [['c']];
    await save({ events: [], readFrom: null, cursor: '2026-10-08 12:07:00' });
    expect(steps()).toEqual(['begin', 'insert into "madison_state"', 'commit']);
  });
  it('touches the database only when the sweep has something to write', async () => {
    await save(null);
    expect(statements).toEqual([]);
  });
});
