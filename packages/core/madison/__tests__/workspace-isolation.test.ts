import { beforeEach, describe, expect, it } from 'vitest';
import { madisonConfig } from '../config';
import { findJob, listRecentJobs } from '../repositories/agent-jobs.repository';
import { listNotes, upsertMadisonNote } from '../repositories/campaign-notes.repository';
import { findChatReport } from '../repositories/chat-reports.repository';
import { countLiveChatRoutines, hasDueChatRoutine, listChatRoutines, listDueChatRoutines } from '../repositories/chat-routines.repository';
import { findChatSession, findChatTitles, insertChatSession, listChatEvents, listChatSessions } from '../repositories/chat.repository';
import { countEvents, listEvents } from '../repositories/events.repository';
import { countFeedItems, listFeedItems, upsertFeedItems } from '../repositories/feed-items.repository';
import { findFindingsByIds, listFindings, listLiveFindings } from '../repositories/findings.repository';
import { listAuditItems, listAudits } from '../repositories/keyword-audits.repository';
import { addOwnRuleId, findOwnRuleIds, insertOwnRuleIds } from '../repositories/own-rules.repository';
import { listRuleFollows } from '../repositories/rule-follows.repository';
import { pruneHistory } from '../repositories/retention.repository';
import { listJobReviews } from '../repositories/reviews.repository';
import { listLatestScorecards } from '../repositories/scorecards.repository';
import { listSearchIntents, saveSearchIntents } from '../repositories/search-intents.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { findState, saveState } from '../repositories/state.repository';
import { findSweep, listReportSweeps } from '../repositories/sweeps.repository';
import type { MadisonDb } from '../types';
import { fakeDb, normalize, type Statement } from './fake-db';

/** Two workspaces that share an ad account id: only the workspace keeps their rows apart. */
const WORKSPACES = ['zernio', 'acme'] as const;
const CUSTOMER = '1234567890';
const ID = '65f0000000000000000000a1';
const NOW = new Date('2026-12-02T10:00:00Z');
let statements: Statement[];

const other = (workspaceId: string) => WORKSPACES.find((id) => id !== workspaceId)!;

/** Each `"<table>"."workspace_id" = $n` binds the caller's workspace, and the other workspace is never sent. */
function expectOnlyWorkspace(workspaceId: string, table: string) {
  expect(statements.length).toBeGreaterThan(0);
  let filters = 0;
  for (const statement of statements) {
    const sql = normalize(statement.text);
    for (const match of sql.matchAll(/"(madison_\w+)"\."workspace_id" = \$(\d+)/g)) {
      expect({ sql, value: statement.values[Number(match[2]) - 1] }).toEqual({ sql, value: workspaceId });
      if (match[1] === table) filters += 1;
    }
    expect(statement.values).not.toContain(other(workspaceId));
  }
  expect({ table, filters: filters > 0 }).toEqual({ table, filters: true });
}

/** An insert writes the caller's workspace on every row, and never the other one. */
function expectWritesWorkspace(workspaceId: string, table: string) {
  const insert = statements.find((statement) => normalize(statement.text).startsWith(`insert into "${table}"`));
  expect(insert).toBeDefined();
  expect(insert!.values).toContain(workspaceId);
  expect(insert!.values).not.toContain(other(workspaceId));
}

const reads: Array<[table: string, read: (db: MadisonDb, workspaceId: string) => Promise<unknown>]> = [
  ['madison_agent_jobs', (db, workspaceId) => listRecentJobs(db, { workspaceId, customerId: CUSTOMER, since: NOW, limit: 10 })],
  ['madison_agent_jobs', (db, workspaceId) => findJob(db, { workspaceId, jobId: ID, customerId: CUSTOMER })],
  ['madison_campaign_notes', (db, workspaceId) => listNotes(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_campaign_scorecards', (db, workspaceId) => listLatestScorecards(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_chat_events', (db, workspaceId) => listChatEvents(db, { workspaceId, sessionId: ID, after: 0, limit: 10 })],
  ['madison_chat_reports', (db, workspaceId) => findChatReport(db, { workspaceId, reportId: ID })],
  ['madison_chat_routines', (db, workspaceId) => listChatRoutines(db, { workspaceId })],
  ['madison_chat_routines', (db, workspaceId) => listDueChatRoutines(db, { workspaceId, now: NOW, limit: 10 })],
  ['madison_chat_routines', (db, workspaceId) => hasDueChatRoutine(db, { workspaceId, now: NOW })],
  ['madison_chat_routines', (db, workspaceId) => countLiveChatRoutines(db, { workspaceId })],
  ['madison_chat_sessions', (db, workspaceId) => listChatSessions(db, { workspaceId, limit: 10, offset: 0 })],
  ['madison_chat_sessions', (db, workspaceId) => findChatSession(db, { workspaceId, sessionId: ID })],
  ['madison_chat_sessions', (db, workspaceId) => findChatTitles(db, { workspaceId, sessionIds: [ID] })],
  ['madison_events', (db, workspaceId) => listEvents(db, { workspaceId, customerId: CUSTOMER, since: null, limit: 10 })],
  ['madison_events', (db, workspaceId) => countEvents(db, { workspaceId, customerId: CUSTOMER, since: null, withoutChanges: true })],
  ['madison_feed_items', (db, workspaceId) => listFeedItems(db, { workspaceId, customerId: CUSTOMER, since: null, limit: 10, offset: 0 })],
  ['madison_feed_items', (db, workspaceId) => countFeedItems(db, { workspaceId, customerId: CUSTOMER, since: null })],
  ['madison_finding_reviews', (db, workspaceId) => listJobReviews(db, { workspaceId, jobIds: [ID] })],
  [
    'madison_findings',
    (db, workspaceId) => listFindings(db, { workspaceId, customerId: CUSTOMER, since: null, important: true, limit: 10, offset: 0 }),
  ],
  ['madison_findings', (db, workspaceId) => listLiveFindings(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_findings', (db, workspaceId) => findFindingsByIds(db, { workspaceId, ids: [ID] })],
  ['madison_keyword_audits', (db, workspaceId) => listAudits(db, { workspaceId, customerId: CUSTOMER, limit: 10 })],
  ['madison_keyword_audit_items', (db, workspaceId) => listAuditItems(db, { workspaceId, auditId: ID, limit: 10 })],
  ['madison_own_rules', (db, workspaceId) => findOwnRuleIds(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_rule_follows', (db, workspaceId) => listRuleFollows(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_rule_follows', (db, workspaceId) => listRuleFollows(db, { workspaceId })],
  ['madison_search_intents', (db, workspaceId) => listSearchIntents(db, { workspaceId, texts: ['bike bell'] })],
  ['madison_state', (db, workspaceId) => findState(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_state', (db, workspaceId) => findLatestSnapshot(db, { workspaceId, customerId: CUSTOMER })],
  ['madison_sweeps', (db, workspaceId) => findSweep(db, { workspaceId, sweepId: ID, customerId: CUSTOMER })],
  ['madison_sweeps', (db, workspaceId) => listReportSweeps(db, { workspaceId, customerId: CUSTOMER, since: null, limit: 10 })],
];

beforeEach(() => {
  statements = [];
});

describe('two workspaces on the same ad account', () => {
  for (const workspaceId of WORKSPACES) {
    for (const [table, read] of reads) {
      it(`${workspaceId} reads only its own ${table} rows (${read.toString().match(/=> (\w+)\(/)?.[1]})`, async () => {
        await read(fakeDb({ statements }), workspaceId);
        expectOnlyWorkspace(workspaceId, table);
      });
    }

    it(`${workspaceId} prunes only its own history`, async () => {
      await pruneHistory(fakeDb({ statements }), { workspaceId, customerId: CUSTOMER, now: NOW, retention: madisonConfig().retention });
      for (const statement of statements) {
        const sql = normalize(statement.text);
        for (const table of sql.matchAll(/delete from "(madison_\w+)"/g)) expect(sql).toContain(`"${table[1]}"."workspace_id" = $`);
      }
      expectOnlyWorkspace(workspaceId, 'madison_events');
    });

    it(`${workspaceId} writes rows under its own workspace, keyed by it`, async () => {
      await upsertFeedItems(fakeDb({ statements, rows: [[[ID]]] }), [
        {
          workspaceId,
          customerId: CUSTOMER,
          kind: 'alert',
          dedupeKey: 'alert:f1',
          campaignId: null,
          title: 't',
          body: 'b',
          actions: [],
          importance: 'high',
          findingIds: [],
          period: '2026-12-02',
          sourceJobId: ID,
          publishedAt: NOW,
        },
      ]);
      expectWritesWorkspace(workspaceId, 'madison_feed_items');
      expect(normalize(statements[0].text)).toContain('on conflict ("workspace_id","customer_id","dedupe_key")');

      statements = [];
      await saveState(fakeDb({ statements }), { workspaceId, customerId: CUSTOMER, state: { pendingFindings: {} } });
      expectWritesWorkspace(workspaceId, 'madison_state');
      expect(normalize(statements[0].text)).toContain('on conflict ("workspace_id","customer_id")');

      for (const write of [
        insertOwnRuleIds(fakeDb({ statements: (statements = []) }), { workspaceId, customerId: CUSTOMER, ruleIds: { r1: 'cpc-drift' } }),
        addOwnRuleId(fakeDb({ statements }), { workspaceId, customerId: CUSTOMER, ruleId: 'r2', check: 'cpc-drift' }),
      ])
        await write;
      expectWritesWorkspace(workspaceId, 'madison_own_rules');
      for (const statement of statements) expect(normalize(statement.text)).toContain('on conflict ("workspace_id","customer_id")');

      statements = [];
      await saveSearchIntents(fakeDb({ statements }), [
        { workspaceId, text: 'bike bell', intent: 'buyer', confidence: 0.9, probabilities: { buyer: 0.9 }, model: 'model-test' },
      ]);
      expectWritesWorkspace(workspaceId, 'madison_search_intents');
      expect(normalize(statements[0].text)).toContain('on conflict ("workspace_id","text")');

      statements = [];
      await upsertMadisonNote(fakeDb({ statements }), {
        workspaceId,
        customerId: CUSTOMER,
        campaignId: '111',
        campaignName: 'Brand',
        note: 'n',
        now: NOW,
      });
      expectWritesWorkspace(workspaceId, 'madison_campaign_notes');

      statements = [];
      await insertChatSession(fakeDb({ statements, rows: [[[ID]]] }), {
        workspaceId,
        userEmail: 'staff@example.com',
        permissionMode: 'default',
        model: 'm',
        title: 't',
      });
      expectWritesWorkspace(workspaceId, 'madison_chat_sessions');
    });
  }
});
