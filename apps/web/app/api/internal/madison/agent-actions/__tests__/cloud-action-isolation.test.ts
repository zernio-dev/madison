import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as unknown, log: vi.fn() }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));

import { withRequestWorkspace } from '@madison/core/db/client';
import { tenantStatements } from '@madison/core/db/roles';
import { madisonEvents } from '@madison/core/db/schema/madison-events';
import { madisonFeedItems } from '@madison/core/db/schema/madison-feed-items';
import { madisonFindings } from '@madison/core/db/schema/madison-findings';
import { madisonKeywordAuditItems } from '@madison/core/db/schema/madison-keyword-audit-items';
import { madisonKeywordAudits } from '@madison/core/db/schema/madison-keyword-audits';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { type CloudAction, runCloudAction } from '@madison/core/madison/agent-actions/run-cloud-action';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import { parseCompanyConfig } from '@madison/core/madison/company-schema';
import { runInWorkspaceContext } from '@madison/core/madison/workspace-context-store';

// The routine, alert and chat tools of the cloud chats of two workspaces, A and B, on the real migrations, run by a login that
// row-level security holds (a member of madison_tenant), as the hosted Madison's login is.

const MIGRATIONS = fileURLToPath(new URL('../../../../../../../../packages/core/drizzle', import.meta.url));
const CHAT_A = '65f00000000000000000000a';
const CHAT_B = '65f00000000000000000000b';
const DELETED_A = '65f00000000000000000000c';
const ROUTINE = {
  name: 'Weekly CPA',
  prompt: 'Report the cost per sale',
  schedule: { every: 'week', weekdays: [1], hour: 8, timeZone: 'Europe/Madrid' },
};

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

/** One call of a chat of this workspace, in its transaction, as the workspace's object runs it. */
const run = (workspaceId: string, action: Partial<CloudAction> & Pick<CloudAction, 'tool' | 'input'>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    h.db = tx;
    return runCloudAction(tx as unknown as Parameters<typeof runCloudAction>[0], workspaceId, {
      chatId: workspaceId === 'a' ? CHAT_A : CHAT_B,
      staffEmail: `member@${workspaceId}.example`,
      approvedBy: `owner@${workspaceId}.example`,
      ...action,
    });
  });

/** The routines of both workspaces, as the tables' owner sees them. */
const routines = async () => {
  await client.query('reset role');
  try {
    return (await db.execute(sql`select workspace_id, name, user_email, deleted_at is not null as deleted from madison_chat_routines`))
      .rows;
  } finally {
    await client.query('set role madison_app');
  }
};
const createIn = async (workspaceId: string) => {
  const made = await run(workspaceId, { tool: 'create_routine', input: ROUTINE });
  if (!made.ok) throw new Error(made.message);
  return (made.result as { routine: { id: string } }).routine.id;
};

beforeAll(async () => {
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  for (const id of ['a', 'b'])
    await client.exec(`
      insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('${id}', '${id}', '${id}', now(), now());
      insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at) values
        ('owner-${id}', 'o', 'owner@${id}.example', true, now(), now()), ('member-${id}', 'm', 'Member@${id}.example', true, now(), now());
      insert into madison_secrets (workspace_id, name, sealed, last4, created_at, updated_at) values ('${id}', 'anthropic-api-key', 'made-up', '', now(), now());
      insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values
        ('mo-${id}', '${id}', 'owner-${id}', 'owner', now(), now()), ('mm-${id}', '${id}', 'member-${id}', 'member', now(), now());`);
  await client.exec(`
    insert into madison_chat_sessions (id, user_email, created_at, updated_at, deleted_at, workspace_id) values
      ('${CHAT_A}', 'owner@a.example', now(), now(), null, 'a'), ('${CHAT_B}', 'owner@b.example', now(), now(), null, 'b'),
      ('${DELETED_A}', 'owner@a.example', now(), now(), now(), 'a');`);
  await client.query('set role madison_app');
}, 60_000);

beforeEach(async () => {
  await client.query('reset role');
  await client.exec('delete from madison_chat_routines');
  await client.query('set role madison_app');
});

describe('the routine, alert and chat tools of cloud chats, held by row-level security', () => {
  it('saves a routine for the member who asked, in their workspace only', async () => {
    await createIn('a');
    expect(await routines()).toEqual([{ workspace_id: 'a', name: 'Weekly CPA', user_email: 'member@a.example', deleted: false }]);
    expect(await run('a', { tool: 'list_routines', input: {}, approvedBy: null })).toMatchObject({ ok: true, result: { total: 1 } });
    expect(await run('b', { tool: 'list_routines', input: {}, approvedBy: null })).toMatchObject({ ok: true, result: { total: 0 } });
  });

  it("changes and deletes nothing of another workspace, by a routine's or a chat's id", async () => {
    const id = await createIn('a');
    for (const action of [
      { tool: 'edit_routine', input: { routineId: id, enabled: false } },
      { tool: 'delete_routine', input: { routineId: id, name: ROUTINE.name } },
      { tool: 'delete_chat', input: { sessionId: CHAT_A } },
    ] as const)
      expect(await run('b', action)).toMatchObject({ ok: false });
    expect(await routines()).toMatchObject([{ workspace_id: 'a', deleted: false }]);
    expect(await run('a', { tool: 'delete_routine', input: { routineId: id, name: ROUTINE.name } })).toMatchObject({ ok: true });
    expect(await routines()).toMatchObject([{ workspace_id: 'a', deleted: true }]);
  });

  it("refuses a change without an Allow, a person who is not in the workspace, a deleted chat and another workspace's chat", async () => {
    const create = { tool: 'create_routine', input: ROUTINE } as const;
    expect(await run('a', { ...create, approvedBy: null })).toMatchObject({ ok: false });
    expect(await run('a', { ...create, staffEmail: 'member@b.example' })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no longer in this workspace/),
    });
    for (const chatId of [DELETED_A, CHAT_B])
      expect(await run('a', { ...create, chatId })).toEqual({ ok: false, message: 'This chat was deleted.' });
    expect(await routines()).toEqual([]);
  });

  it('runs nothing for a person who may only view the workspace now, not even a read', async () => {
    const setRole = async (role: string) => {
      await client.query('reset role');
      await client.query(`update madison_members set role = $1 where id = 'mm-a'`, [role]);
      await client.query('set role madison_app');
    };
    await setRole('viewer');
    try {
      for (const action of [
        { tool: 'create_routine', input: ROUTINE },
        { tool: 'list_routines', input: {}, approvedBy: null },
      ] as const)
        expect(await run('a', action)).toMatchObject({ ok: false, message: expect.stringMatching(/can only view this workspace now/) });
      expect(await routines()).toEqual([]);
      await setRole('approver');
      expect(await run('a', { tool: 'create_routine', input: ROUTINE })).toMatchObject({ ok: true });
    } finally {
      await setRole('member');
    }
  });

  it("saves a colleague's routine as theirs in the chat of the owner, and none once they are out of the workspace", async () => {
    const create = { tool: 'create_routine', input: ROUTINE, staffEmail: 'member@a.example' } as const;
    expect(await run('a', create)).toMatchObject({ ok: true });
    expect(await routines()).toEqual([{ workspace_id: 'a', name: 'Weekly CPA', user_email: 'member@a.example', deleted: false }]);
    await client.query('reset role');
    await client.exec(`delete from madison_members where id = 'mm-a'`);
    await client.query('set role madison_app');
    try {
      expect(await run('a', { ...create, input: { ...ROUTINE, name: 'Second' } })).toMatchObject({
        ok: false,
        message: expect.stringMatching(/no longer in this workspace/),
      });
      expect(await routines()).toHaveLength(1);
    } finally {
      await client.query('reset role');
      await client.exec(
        `insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('mm-a', 'a', 'member-a', 'member', now(), now())`,
      );
      await client.query('set role madison_app');
    }
  });

  it('logs who did what by ids: no name, no text and no email of the workspace', async () => {
    h.log.mockClear();
    const id = await createIn('a');
    await run('a', { tool: 'edit_routine', input: { routineId: id, prompt: 'Compare our secret offer' } });
    await run('a', { tool: 'delete_routine', input: { routineId: id, name: 'Secret offer' } });
    await run('a', { tool: 'create_routine', input: { ...ROUTINE, schedule: { ...ROUTINE.schedule, timeZone: 'Secret/Offer' } } });
    expect(h.log).toHaveBeenCalledTimes(4);
    expect(h.log.mock.calls[1]).toEqual([
      '[madison/agent-actions] done',
      { tool: 'edit_routine', sessionId: CHAT_A, workspaceId: 'a', target: `routine/${id}`, fields: ['prompt'] },
    ]);
    const lines = JSON.stringify(h.log.mock.calls);
    for (const text of [/secret/i, /@/, /Weekly/, /cost per sale/]) expect(lines).not.toMatch(text);
  });

  it("tells the app's own refusal in its words", async () => {
    const id = await createIn('a');
    expect(await run('a', { tool: 'delete_routine', input: { routineId: id, name: 'Another name' } })).toEqual({
      ok: false,
      message: expect.stringMatching(/name/i),
    });
    expect(await routines()).toMatchObject([{ deleted: false }]);
  });

  it('saves no routine more than a workspace can have, and says what to do; another workspace has its own places', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      await client.query('reset role');
      await client.exec(`insert into madison_chat_routines (id, workspace_id, name, prompt, user_email, created_at, updated_at)
        select lpad(n::text, 24, '0'), 'a', 'r' || n, 'p', 'owner@a.example', now(), now() from generate_series(1, 49) n`);
      await client.query('set role madison_app');
      const create = { tool: 'create_routine', input: ROUTINE } as const;
      expect(await run('a', create)).toMatchObject({ ok: true });
      expect(await run('a', create)).toEqual({ ok: false, message: expect.stringMatching(/50 routines and follow-ups.* Delete one/) });
      expect(await run('b', create)).toMatchObject({ ok: true });
      expect((await routines()).length).toBe(51);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('read_records', () => {
    /** The ad account that a workspace watches, and one that it had before. */
    const ACCOUNT = { a: '1111111111', b: '2222222222' } as const;
    const OLD_ACCOUNT = '3333333333';
    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000);
    /** The id of the `n`th record of a kind: the same number in both workspaces ends in another letter. */
    const recordId = (workspaceId: string, n: number) => `65f0000000000000000${String(n).padStart(4, '0')}${workspaceId}`;
    const REFS = ['alert', 'brief', 'weekly', 'digest', 'report', 'signal', 'keyword', 'change'].map((kind, n) => [kind, n] as const);
    const refOf = (workspaceId: string, kind: string) => `${kind}/${recordId(workspaceId, REFS.find(([name]) => name === kind)![1])}`;

    /** One record of each kind, on the workspace's own ad account. */
    const seed = async (workspaceId: 'a' | 'b') => {
      const customerId = ACCOUNT[workspaceId];
      const of = (kind: string) => refOf(workspaceId, kind).split('/')[1]!;
      const item = {
        workspaceId,
        customerId,
        actions: [],
        importance: 'high' as const,
        findingIds: [],
        period: '2026-12-21',
        sourceJobId: 'f'.repeat(24),
      };
      await db.insert(madisonFindings).values({
        workspaceId,
        customerId,
        id: of('signal'),
        key: 'cpc-drift:7001',
        checkKey: 'cpc-drift',
        lifecycle: 'condition',
        title: `Signal of ${workspaceId}`,
        scope: { campaignId: '7001', campaignName: `Campaign of ${workspaceId}` },
        severity: 'warn',
        firstSeenAt: at(5),
        lastSeenAt: at(1),
        evidence: { cpc: 3.1, usualCpc: 1.2 },
      });
      await db.insert(madisonFeedItems).values([
        {
          ...item,
          id: of('alert'),
          kind: 'alert',
          dedupeKey: 'alert:1',
          title: `Alert of ${workspaceId}`,
          body: 'Clicks cost more.',
          findingIds: [of('signal')],
          publishedAt: at(3),
        },
        {
          ...item,
          id: of('brief'),
          kind: 'brief',
          dedupeKey: 'brief:1',
          title: `Brief of ${workspaceId}`,
          body: 'A steady day.',
          publishedAt: at(6),
        },
        {
          ...item,
          id: of('weekly'),
          kind: 'weekly',
          dedupeKey: 'weekly:1',
          title: `Week of ${workspaceId}`,
          body: 'A steady week.',
          publishedAt: at(30),
        },
        {
          ...item,
          id: of('digest'),
          kind: 'digest',
          dedupeKey: 'digest:1',
          title: `Digest of ${workspaceId}`,
          body: 'Three changes.',
          publishedAt: at(7),
        },
      ]);
      await db.insert(madisonSweeps).values({
        workspaceId,
        customerId,
        id: of('report'),
        kind: 'daily',
        trigger: 'cron',
        startedAt: at(200),
        finishedAt: at(200),
        status: 'ok',
        report: { kind: 'daily', date: '2026-12-13' } as never,
      });
      await db.insert(madisonKeywordAudits).values({
        workspaceId,
        customerId,
        id: '65f00000000000000000ad0' + workspaceId,
        weekEnding: '2026-12-20',
        fromDate: '2026-11-23',
        toDate: '2026-12-20',
        totals: {} as never,
        campaigns: [],
      });
      await db.insert(madisonKeywordAuditItems).values({
        workspaceId,
        id: of('keyword'),
        auditId: '65f00000000000000000ad0' + workspaceId,
        kind: 'keyword',
        campaignId: '7001',
        text: `keyword of ${workspaceId}`,
        impressions: 100,
        clicks: 10,
        costMicros: 5_000_000,
        conversions: 1,
      });
      await db.insert(madisonEvents).values({
        workspaceId,
        customerId,
        id: of('change'),
        type: 'change',
        at: at(2),
        severity: 'info',
        details: {
          change: {
            actor: `mia@${workspaceId}.example`,
            resourceType: 'CAMPAIGN_BUDGET',
            operation: 'UPDATE',
            client: 'GOOGLE_ADS_WEB_CLIENT',
            changedFields: [],
            old: {},
            new: {},
          },
        } as never,
      });
    };
    /** A call as the cloud runs it: in the workspace's transaction, with its settings. */
    const read = (workspaceId: 'a' | 'b', input: Record<string, unknown> = {}, action: Partial<CloudAction> = {}) =>
      runInWorkspaceContext(
        {
          workspaceId,
          company: parseCompanyConfig({
            raw: {
              accounts: [
                {
                  platform: 'google',
                  customerId: ACCOUNT[workspaceId],
                  socialAccountId: '1'.repeat(24),
                  profileId: '2'.repeat(24),
                  currency: 'EUR',
                  timeZone: 'Europe/Madrid',
                },
              ],
            },
            source: 'the test',
          }),
          zernioKey: null,
        },
        () => run(workspaceId, { tool: 'read_records', input, approvedBy: null, ...action }),
      );
    const resultOf = async (...args: Parameters<typeof read>) => {
      const done = await read(...args);
      if (!done.ok) throw new Error(done.message);
      return done.result as Record<string, any>;
    };
    const asOwner = async (work: () => Promise<unknown>) => {
      await client.query('reset role');
      try {
        await work();
      } finally {
        await client.query('set role madison_app');
      }
    };

    beforeEach(() =>
      asOwner(async () => {
        for (const table of ['feed_items', 'findings', 'sweeps', 'keyword_audit_items', 'keyword_audits', 'events'])
          await client.exec(`delete from madison_${table}`);
        await seed('a');
        await seed('b');
      }),
    );

    it.each(REFS.map(([kind]) => kind))('reads the %s that the message names, and one of another workspace is not found', async (kind) => {
      const own = await resultOf('a', { ref: refOf('a', kind) });
      expect(own).toMatchObject({ ref: refOf('a', kind), kind });
      expect(JSON.stringify(own)).not.toMatch(/ of b|b\.example|2222222222/);
      expect(await read('a', { ref: refOf('b', kind) })).toEqual({ ok: false, message: 'No such record in this workspace' });
      // An id that no workspace has: the same words, so an answer never says that a record exists.
      expect(await read('a', { ref: `${kind}/${'0'.repeat(24)}` })).toEqual({ ok: false, message: 'No such record in this workspace' });
    });

    it('gives an alert with the finding behind it, its evidence and its campaign', async () => {
      expect(await resultOf('a', { ref: `@${refOf('a', 'alert')}` })).toMatchObject({
        title: 'Alert of a',
        text: 'Clicks cost more.',
        importance: 'high',
        cleared: false,
        findings: [
          { ref: refOf('a', 'signal'), check: 'cpc-drift', severity: 'warn', evidence: { cpc: 3.1, usualCpc: 1.2 }, review: null },
        ],
      });
      // A reference of one kind does not open a record of another.
      expect(await read('a', { ref: refOf('a', 'alert').replace('alert', 'brief') })).toMatchObject({ ok: false });
    });

    it('finds no record of an ad account that the workspace does not watch, also behind its own alert', async () => {
      await asOwner(() => client.exec(`update madison_findings set customer_id = '${OLD_ACCOUNT}' where workspace_id = 'a'`));
      expect(await read('a', { ref: refOf('a', 'signal') })).toMatchObject({ ok: false });
      expect(await resultOf('a', { ref: refOf('a', 'alert') })).toMatchObject({ findings: [] });
      await asOwner(() =>
        client.exec(
          ['feed_items', 'sweeps', 'keyword_audits', 'events']
            .map((table) => `update madison_${table} set customer_id = '${OLD_ACCOUNT}' where workspace_id = 'a'`)
            .join(';'),
        ),
      );
      for (const [kind] of REFS) expect(await read('a', { ref: refOf('a', kind) }), kind).toMatchObject({ ok: false });
      expect(await resultOf('a')).toEqual({ records: [], openAlerts: 0, moreAlerts: 0 });
    });

    it('lists the open alerts and the last brief and weekly review, newest first, without what a person cleared', async () => {
      const list = await resultOf('a');
      expect(list.records.map(({ ref }: { ref: string }) => ref)).toEqual(['alert', 'brief', 'weekly'].map((kind) => refOf('a', kind)));
      expect(list).toMatchObject({ openAlerts: 1, moreAlerts: 0 });
      await asOwner(() =>
        client.exec(`update madison_feed_items set dismissed_at = now(), dismissed_by = 'x' where kind = 'alert' and workspace_id = 'a'`),
      );
      expect(await resultOf('a')).toMatchObject({ openAlerts: 0, records: [{ kind: 'brief' }, { kind: 'weekly' }] });
      expect(await resultOf('a', { ref: refOf('a', 'alert') })).toMatchObject({ cleared: true });
    });

    it('lists at most `limit` records, and says how many alerts are left out', async () => {
      await asOwner(() =>
        client.exec(`insert into madison_feed_items
          (id, workspace_id, customer_id, kind, dedupe_key, title, body, actions, importance, finding_ids, period, source_job_id, published_at, created_at, updated_at)
          select lpad(n::text, 24, '0'), 'a', '${ACCOUNT.a}', 'alert', 'more:' || n, 'More ' || n, repeat('x', 2000), '[]', 'normal', '[]', '2026-12-20', lpad('1', 24, '0'), now(), now(), now()
          from generate_series(1, 40) n`),
      );
      const list = await resultOf('a');
      expect(list.records).toHaveLength(20);
      expect(list).toMatchObject({ openAlerts: 41, moreAlerts: 23 });
      expect(list.records[0].text.length).toBeLessThan(420);
      expect((await resultOf('a', { limit: 3 })).records).toHaveLength(3);
    });

    it('keeps a long record under the limit, and says that it is shortened', async () => {
      await asOwner(() => client.exec(`update madison_feed_items set body = repeat('long ', 40000) where workspace_id = 'a'`));
      const alert = await resultOf('a', { ref: refOf('a', 'alert') });
      expect(alert).toMatchObject({ title: 'Alert of a', shortened: true, findings: [{ check: 'cpc-drift' }] });
      expect(JSON.stringify(alert).length).toBeLessThanOrEqual(30_000);
    });

    it('takes no workspace, no account and no wrong reference from the call', async () => {
      for (const input of [
        { ref: refOf('b', 'alert'), workspaceId: 'b' },
        { customerId: ACCOUNT.b },
        { ref: 'alert/1 or true' },
        { ref: 'routine/65f0000000000000000000a1' },
        { limit: 21 },
        { limit: 0 },
      ])
        expect(await read('a', input), JSON.stringify(input)).toMatchObject({ ok: false });
      expect(await read('a', {}, { staffEmail: 'member@b.example' })).toMatchObject({ ok: false });
      expect(await read('a', {}, { chatId: CHAT_B })).toMatchObject({ ok: false });
    });
  });

  describe('launch_chat', () => {
    const sent = vi.fn();
    const object = {
      sendMessage: sent,
      setChatMode: vi.fn(async () => ({ ok: true })),
      closeChat: vi.fn(async () => {}),
      writeTitle: vi.fn(async () => ({ ok: true, title: 'Budget check' })),
    };
    /** The chats of both workspaces that are not from the start, as the tables' owner sees them. */
    const chats = async () => {
      await client.query('reset role');
      const { rows } = await client.query(
        `select id, workspace_id, user_email, title, deleted_at is not null as deleted from madison_chat_sessions where id not in ($1, $2, $3)`,
        [CHAT_A, CHAT_B, DELETED_A],
      );
      await client.query('set role madison_app');
      return rows as { id: string; workspace_id: string; user_email: string; title: string | null; deleted: boolean }[];
    };
    /** As the object runs it: with no transaction around the call. `{}`: the scope only names the workspace, and the database stays this test's. */
    const launch = async (workspaceId: string, action: Partial<CloudAction> = {}, more: Parameters<typeof runCloudAction>[3] = {}) => {
      await client.query(`select set_config('app.workspace_id', $1, false)`, [workspaceId]);
      h.db = db;
      return withRequestWorkspace(
        workspaceId,
        () =>
          runCloudAction(
            db as unknown as Parameters<typeof runCloudAction>[0],
            workspaceId,
            {
              chatId: workspaceId === 'a' ? CHAT_A : CHAT_B,
              staffEmail: `member@${workspaceId}.example`,
              approvedBy: `owner@${workspaceId}.example`,
              tool: 'launch_chat',
              input: { message: 'Check the budget of Summer Sale' },
              ...action,
            },
            more,
          ),
        {},
      );
    };

    beforeEach(async () => {
      vi.stubEnv('MADISON_MODE', 'cloud');
      vi.clearAllMocks();
      sent.mockResolvedValue({ ok: true, seq: 1 });
      setCloudChatObjects(() => object as unknown as WorkspaceChatObject);
      await client.query('reset role');
      await client.query('delete from madison_chat_sessions where id not in ($1, $2, $3)', [CHAT_A, CHAT_B, DELETED_A]);
      await client.query('set role madison_app');
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      setCloudChatObjects(null);
      await client.query(`select set_config('app.workspace_id', '', false)`);
    });

    it('opens a chat of the member who asked, in their workspace, that is there before its first message', async () => {
      const there: unknown[] = [];
      sent.mockImplementation(async () => {
        there.push(...(await chats()));
        return { ok: true, seq: 1 };
      });
      const later: (() => Promise<void>)[] = [];
      const done = await launch('a', {}, { later: (task) => later.push(task) });
      const [chat] = await chats();
      expect(done).toMatchObject({ ok: true, result: { sessionId: chat!.id, link: `/chat?conversation=${chat!.id}` } });
      expect(there).toMatchObject([{ id: chat!.id, deleted: false }]);
      expect(chat).toMatchObject({
        workspace_id: 'a',
        user_email: 'member@a.example',
        title: 'Check the budget of Summer Sale',
        deleted: false,
      });
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        'a',
        expect.objectContaining({ chatId: chat!.id, text: 'Check the budget of Summer Sale', userEmail: 'member@a.example', images: [] }),
      );
      // The model writes the title after the answer.
      expect(object.writeTitle).not.toHaveBeenCalled();
      await withRequestWorkspace('a', () => later[0]!(), {});
      expect((await chats())[0]!.title).toBe('Budget check');
      // Another workspace cannot touch it.
      expect(await run('b', { tool: 'delete_chat', input: { sessionId: chat!.id } })).toMatchObject({ ok: false });
      expect((await chats())[0]!.deleted).toBe(false);
    });

    it('sets plan mode before the first message', async () => {
      await launch('a', { input: { message: 'Go', permissionMode: 'plan' } });
      expect(object.setChatMode).toHaveBeenCalledWith('a', expect.objectContaining({ permissionMode: 'plan' }));
      expect(object.setChatMode.mock.invocationCallOrder[0]!).toBeLessThan(sent.mock.invocationCallOrder[0]!);
    });

    it.each([409, 503])('says why when no chat can start now (%i), and moves the new chat to Deleted', async (status) => {
      sent.mockResolvedValue({ ok: false, status, message: 'Madison is busy with another turn in this workspace.' });
      const done = await launch('a');
      const [chat] = await chats();
      expect(chat).toMatchObject({ workspace_id: 'a', deleted: true });
      expect(done).toEqual({
        ok: false,
        message: `The new chat ${chat!.id} was opened, but its first message failed (Madison is busy with another turn in this workspace.); it was moved to Deleted.`,
      });
    });

    it('gives up in the time that the cloud gives it', async () => {
      sent.mockReturnValue(new Promise(() => {}));
      await expect(launch('a', {}, { launchMs: 20 })).rejects.toThrow(/no answer within 0\.02 s\); it was moved to Deleted/);
      expect(await chats()).toMatchObject([{ deleted: true }]);
      expect(object.closeChat).toHaveBeenCalledOnce();
    });

    it('sends nothing when the time was over before the send: it could run in the deleted chat', async () => {
      await expect(launch('a', {}, { launchMs: 0 })).rejects.toThrow(/it was moved to Deleted/);
      expect(sent).not.toHaveBeenCalled();
      expect(await chats()).toMatchObject([{ deleted: true }]);
    });

    it('opens nothing without an Allow, or for a person who is not in the workspace', async () => {
      expect(await launch('a', { approvedBy: null })).toMatchObject({ ok: false });
      expect(await launch('a', { staffEmail: 'member@b.example' })).toMatchObject({ ok: false });
      expect(await launch('a', { chatId: CHAT_B })).toMatchObject({ ok: false });
      expect(await chats()).toEqual([]);
      expect(sent).not.toHaveBeenCalled();
    });
  });
});
