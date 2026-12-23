import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The list "Pushed" of a chat, from the decision to the screen's route: the real routes on the real migrations, by a login that row-level
// security holds, as the hosted app's login is. Only the workspace's object, which asks Zernio, is a fake.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite, requireStaffApi: vi.fn(), failInsert: false }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, ...rest } = typeof config === 'string' ? { text: config } : config;
    if (h.failInsert && text.startsWith('insert into "madison_audit"')) throw new Error('disk full');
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
vi.mock('@/libs/auth', () => ({
  requireStaffApi: h.requireStaffApi,
  staffWorkspaceId: ({ workspaceId }: { workspaceId: string }) => workspaceId,
}));

import { tenantStatements } from '@madison/core/db/roles';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import { POST as decide } from '../../ad-changes/[changeId]/route';
import { DELETE as deleteSession } from '../sessions/[id]/route';
import { GET as pushedChanges } from '../sessions/[id]/pushed-changes/route';

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const BASE = 'https://cloud.madison.test/api';
const PAGE = { host: 'cloud.madison.test', origin: 'https://cloud.madison.test' };
const CHAT = 'a'.repeat(24);
const OTHER_CHAT = 'b'.repeat(24);
const idOf = (n: number) => n.toString(16).padStart(24, '0');

const decideAdChange = vi.fn();
const as = (name: 'owner' | 'member' | 'other') =>
  h.requireStaffApi.mockResolvedValue({
    userId: `u-${name}`,
    email: `${name}@example.com`,
    name,
    image: null,
    workspaceId: name === 'other' ? 'b' : 'a',
  });

/** The change as the workspace's object read it right before the confirm. */
const changeOf = (n: number, more: object = {}) => ({
  id: idOf(n),
  type: 'campaign_update',
  platform: 'google',
  accountId: 'c'.repeat(24),
  adAccountId: '1234567890',
  targetId: '20000000001',
  targetName: 'Search',
  creates: false,
  createdAt: '2026-01-01T10:00:00.000Z',
  createdBy: 'api',
  campaignIds: ['20000000001'],
  version: 'v1',
  diff: [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }],
  ...more,
});

type Answer = { status: number; body?: unknown; change?: unknown; asked?: boolean };
async function answered(n: number, answer: Answer, decision: 'approve' | 'reject' = 'approve', sessionId = CHAT) {
  decideAdChange.mockResolvedValue({ body: { ok: true }, asked: true, ...answer });
  const body = JSON.stringify({ decision, sessionId, ...(decision === 'approve' ? { seen: 'v1' } : {}) });
  const request = new NextRequest(`${BASE}/ad-changes/${idOf(n)}`, {
    method: 'POST',
    body,
    headers: { ...PAGE, 'content-type': 'application/json' },
  });
  return (await decide(request, { params: Promise.resolve({ changeId: idOf(n) }) })).status;
}

interface Row {
  changeId: string;
  outcome: string;
  by: string;
  valuesLeftOut: number;
  change: { targetName: string; diff: { field: string; before: unknown; after: unknown }[] } | null;
}
async function list(sessionId = CHAT, offset = 0): Promise<{ status: number; changes: Row[]; more?: boolean }> {
  const url = `${BASE}/chat/sessions/${sessionId}/pushed-changes?offset=${offset}`;
  const response = await pushedChanges(new NextRequest(url), { params: Promise.resolve({ id: sessionId }) });
  const body = (await response.json()) as { changes?: Row[]; more?: boolean };
  return { status: response.status, changes: body.changes ?? [], more: body.more };
}
const asOwnerOfTables = async <T>(run: () => Promise<T>): Promise<T> => {
  await h.client.exec('reset role');
  try {
    return await run();
  } finally {
    await h.client.exec('set role madison_app');
  }
};
const auditRows = () =>
  asOwnerOfTables(async () => (await h.client.query<{ detail: Record<string, unknown> }>('select detail from madison_audit')).rows);
/** A row as an older version wrote it, or at a time of its own. */
const oldRow = (n: number, detail: object, at = '2026-01-01', workspace = 'a', action = 'ad_change.decided') =>
  asOwnerOfTables(() =>
    h.client.query(
      `insert into madison_audit (id, action, actor_user_id, detail, created_at, updated_at, workspace_id) values ($1, $2, 'u-owner', $3, $4, $4, $5)`,
      [`f${idOf(n).slice(1)}`, action, JSON.stringify(detail), at, workspace],
    ),
  );

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', 'zernio');
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
  await h.client.exec(`
    insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      select 'u-' || n, n, n || '@example.com', true, now(), now() from unnest(array['owner', 'member', 'other']) n;
    insert into madison_workspaces (id, name, slug, status, created_at, updated_at)
      select w, w, w, 'active', now(), now() from unnest(array['a', 'b']) w;
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values
      ('m-1', 'a', 'u-owner', 'owner', now(), now()), ('m-2', 'a', 'u-member', 'member', now(), now()),
      ('m-3', 'b', 'u-other', 'owner', now(), now());
    insert into madison_state (customer_id, created_at, updated_at, workspace_id)
      select 'install:setup-done', now(), now(), w from unnest(array['a', 'b']) w;`);
  setCloudChatObjects(() => ({ decideAdChange, purgeChat: async () => ({ ok: true, value: null }) }) as unknown as WorkspaceChatObject);
  await h.client.exec('set role madison_app');
}, 120_000);
afterAll(async () => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
  await h.client.close();
});
beforeEach(async () => {
  h.failInsert = false;
  as('owner');
  await asOwnerOfTables(() =>
    h.client.exec(`
      delete from madison_audit; delete from madison_chat_sessions;
      insert into madison_chat_sessions (id, workspace_id, user_email, status, created_at, updated_at)
        values ('${CHAT}', 'a', 'owner@example.com', 'idle', now(), now()), ('${OTHER_CHAT}', 'b', 'other@example.com', 'idle', now(), now());`),
  );
});

describe('the pushed ad changes of a chat', () => {
  it('has a confirmed change with its name, its old and new values, the person and the time, also for a member', async () => {
    expect(await answered(1, { status: 200, change: changeOf(1) })).toBe(200);
    as('member');
    const { changes, more } = await list();
    expect(more).toBe(false);
    expect(changes).toEqual([
      {
        id: expect.any(String),
        changeId: idOf(1),
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        by: 'owner@example.com',
        outcome: 'pushed',
        currency: null,
        valuesLeftOut: 0,
        change: {
          id: idOf(1),
          type: 'campaign_update',
          platform: 'google',
          adAccountId: '1234567890',
          targetId: '20000000001',
          targetName: 'Search',
          creates: false,
          createdAt: '2026-01-01T10:00:00.000Z',
          diff: [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }],
        },
      },
    ]);
  });

  it('never has a refused, a failed or a discarded one', async () => {
    const change = changeOf(1);
    expect(await answered(1, { status: 409, body: { error: 'Not confirmed. Its values changed.', code: 'invalid_resource_state' } })).toBe(
      409,
    );
    await answered(2, { status: 502, body: { error: 'The ad network write failed.', details: { jobId: 'job_1' } }, change });
    await answered(3, { status: 502, body: { error: 'The network refused it.', code: 'platform_api_error' }, change });
    // An edit that was refused names its object, and a create that was refused took back what it made.
    const refused = { error: 'The network refused it.', code: 'platform_api_error' };
    await answered(4, { status: 422, body: { ...refused, details: { campaignId: '1' } }, change });
    const took = { createdObjects: [{ type: 'campaign', id: '1', cleanup: 'deleted' }], campaignId: '1', removed: true };
    await answered(7, { status: 502, body: { ...refused, details: took }, change: { ...changeOf(7), creates: true } });
    await answered(5, { status: 503, body: { error: 'Not confirmed. Another confirm still runs.', code: 'temporarily_unavailable' } });
    await answered(6, { status: 200 }, 'reject');
    expect((await auditRows()).length).toBe(7);
    expect((await list()).changes).toEqual([]);
  });

  it('says that the result is not known when a part of the change is on the ad network, or may be', async () => {
    const said = { error: 'The network refused it.', code: 'platform_api_error' };
    const create = { creates: true };
    const left = { createdObjects: [{ type: 'campaign', id: '1', cleanup: 'left_behind' }] };
    await answered(1, { status: 409, body: { error: '1 of 2 failed.', code: 'change_partly_applied' }, change: changeOf(1) });
    await answered(2, { status: 400, body: { ...said, details: { appliedFields: ['name'] } }, change: changeOf(2) });
    await answered(3, { status: 422, body: { ...said, details: left }, change: { ...changeOf(3), ...create } });
    await answered(4, { status: 502, body: { ...said, details: { unconfirmedWrite: { type: 'ad' } } }, change: changeOf(4) });
    await answered(5, { status: 422, body: { ...said, details: { campaignId: '1' } }, change: { ...changeOf(5), ...create } });
    await answered(6, { status: 502, body: { error: 'It failed.', details: { ...left, jobId: 'job_1' } }, change: changeOf(6) });
    // A page of a proxy, with no words of Madison.
    await answered(7, { status: 503, body: null });
    const { changes } = await list();
    expect(changes.map(({ outcome }) => outcome)).toEqual(Array.from({ length: 7 }, () => 'unknown'));
  });

  it('says that the result is not known when Zernio gave no clear answer, until a later decision that worked', async () => {
    await answered(1, { status: 504, body: { error: 'Zernio is still writing it.', details: { jobId: 'job_1' } }, change: changeOf(1) });
    await answered(2, { status: 502, body: { error: 'Zernio did not answer.' } });
    await answered(3, { status: 503, body: { error: 'No answer.' }, change: changeOf(3) });
    await answered(4, { status: 409, body: { error: 'It may be there.', code: 'change_outcome_unknown' }, change: changeOf(4) });
    await answered(5, { status: 408, body: { error: 'Too late.' }, change: changeOf(5) });
    // A discard with no clear answer changes nothing.
    await answered(2, { status: 502, body: { error: 'Zernio did not answer.' } }, 'reject');
    const outcomes = async () => Object.fromEntries((await list()).changes.map((row) => [row.changeId, row.outcome]));
    const later = { [idOf(4)]: 'unknown', [idOf(5)]: 'unknown' };
    expect(await outcomes()).toEqual({ [idOf(1)]: 'unknown', [idOf(2)]: 'unknown', [idOf(3)]: 'unknown', ...later });
    await answered(1, { status: 200, change: changeOf(1) });
    await answered(3, { status: 200 }, 'reject');
    expect(await outcomes()).toEqual({ [idOf(1)]: 'pushed', [idOf(2)]: 'unknown', ...later });
  });

  it('shows only its own chat, and to its own workspace', async () => {
    await answered(1, { status: 200, change: changeOf(1) });
    await oldRow(2, { changeId: idOf(2), decision: 'approve', chatId: 'd'.repeat(24), status: 200 });
    await oldRow(3, { changeId: idOf(3), decision: 'approve', chatId: CHAT, status: 200 }, '2026-01-01', 'b');
    expect((await list()).changes.map(({ changeId }) => changeId)).toEqual([idOf(1)]);
    expect((await list(OTHER_CHAT)).status).toBe(404);
    as('other');
    expect((await list()).status).toBe(404);
    expect((await list(OTHER_CHAT)).changes).toEqual([]);
  });

  it('has the rows of an older version with the date, the person and the id only, next to rows of other actions', async () => {
    await oldRow(1, { changeId: idOf(1), decision: 'approve', chatId: CHAT, status: 200 });
    await oldRow(2, { changeId: idOf(2), decision: 'approve', chatId: CHAT, status: 502 }, '2026-01-02');
    await oldRow(3, { changeId: idOf(3), decision: 'approve', chatId: CHAT, status: 409 }, '2026-01-03');
    await oldRow(4, { status: 'on', chatId: CHAT }, '2026-01-04', 'a', 'settings.changed');
    const { changes } = await list();
    expect(changes.map(({ changeId, outcome, change, by }) => ({ changeId, outcome, change, by }))).toEqual([
      { changeId: idOf(2), outcome: 'unknown', change: null, by: 'owner@example.com' },
      { changeId: idOf(1), outcome: 'pushed', change: null, by: 'owner@example.com' },
    ]);
  });

  it('gives the newest first, 50 at a time', async () => {
    for (let n = 1; n <= 51; n += 1)
      await oldRow(n, { changeId: idOf(n), decision: 'approve', chatId: CHAT, status: 200 }, new Date(Date.UTC(2026, 0, n)).toISOString());
    const first = await list();
    expect([first.changes.length, first.changes[0]!.changeId, first.more]).toEqual([50, idOf(51), true]);
    const second = await list(CHAT, 50);
    expect([second.changes.map(({ changeId }) => changeId), second.more]).toEqual([[idOf(1)], false]);
  });

  it('keeps a normal change whole: 1,000 keywords, 200 values, a full ad', async () => {
    const entry = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: before !== null });
    const keywords = Array.from({ length: 1_000 }, (_, n) => ({ text: `buy running shoes online ${n}`, matchType: 'PHRASE' }));
    const values = Array.from({ length: 200 }, (_, n) => entry(`keywords.${n}.bid`, n, n + 1));
    const texts = (count: number, size: number) => Array.from({ length: count }, (_, n) => `${n} `.padEnd(size, 'x'));
    const ad = [
      entry('headlines', texts(15, 30), texts(15, 30).toReversed()),
      entry('descriptions', texts(4, 90), texts(4, 90).toReversed()),
      entry('finalUrl', 'https://shop.example/a', `https://shop.example/${'p'.repeat(2_000)}`),
      entry('primaryText', 'x'.repeat(5_000), 'y'.repeat(5_000)),
    ];
    for (const [n, diff] of [[entry('add', null, keywords)], values, ad].entries()) {
      await answered(n + 1, { status: 200, change: changeOf(n + 1, { diff }) });
      const row = (await list()).changes.find(({ changeId }) => changeId === idOf(n + 1))!;
      expect(row.valuesLeftOut).toBe(0);
      const kept = row.change!.diff;
      // The sizes and one sample: a failed comparison of the whole lists would print them.
      expect([kept.length, JSON.stringify(kept).length]).toEqual([diff.length, JSON.stringify(diff).length]);
      expect(kept.at(-1)!.field).toBe(diff.at(-1)!.field);
    }
  });

  it('keeps a very long value in part, says how many values it left out, and stores text that Postgres refuses', async () => {
    const long = { field: 'description', before: 'a\0b', after: `${'x'.repeat(4_999)}😀${'y'.repeat(50_000)}`, beforeAvailable: true };
    const tooLarge = { ...long, field: 'list', after: Array.from({ length: 40 }, () => 'z'.repeat(4_000)) };
    const many = [tooLarge, ...Array.from({ length: 29 }, (_, n) => ({ ...long, field: `text${n}` }))];
    expect(await answered(1, { status: 200, change: changeOf(1, { diff: many }) })).toBe(200);
    const [row] = (await list()).changes;
    const { diff } = row!.change!;
    expect(diff[0]).toMatchObject({ before: 'ab', after: `${'x'.repeat(4_999)}…` });
    expect(diff.length).toBeGreaterThan(5);
    expect(diff.length + row!.valuesLeftOut).toBe(30);
    expect(JSON.stringify(await auditRows()).length).toBeLessThan(105_000);
  });

  it('keeps no credential and nothing of the chat', async () => {
    const diff = [
      { field: 'body.access_token', before: null, after: 'made-up-value-1234567890', beforeAvailable: false },
      { field: 'tracking', before: null, after: { apiKey: 'made-up-value-0987654321', name: 'Pixel' }, beforeAvailable: false },
      { field: 'keywords', before: null, after: ['reset password', 'windows 11'], beforeAvailable: false },
    ];
    await answered(1, {
      status: 200,
      body: { message: 'the words of the answer' },
      change: { ...changeOf(1, { diff }), reason: 'the words of the chat' },
    });
    const stored = JSON.stringify(await auditRows());
    expect(stored).toContain('Pixel');
    // Two keywords are no name with its value.
    expect(stored).toContain('windows 11');
    expect(stored).not.toMatch(/made-up-value|the words of/);
  });

  it('answers a confirm that worked as confirmed, also when its row cannot be written', async () => {
    h.failInsert = true;
    expect(await answered(1, { status: 200, change: changeOf(1) })).toBe(200);
    h.failInsert = false;
    expect(await list()).toEqual({ status: 200, changes: [], more: false });
  });

  it('goes with a chat that is deleted for good; the record of the ad account stays', async () => {
    await answered(1, { status: 200, change: changeOf(1) });
    await asOwnerOfTables(() => h.client.exec(`update madison_chat_sessions set deleted_at = now() where id = '${CHAT}'`));
    expect((await list()).status).toBe(404);
    const request = new NextRequest(`${BASE}/chat/sessions/${CHAT}?permanent=true`, { method: 'DELETE', headers: PAGE });
    expect((await deleteSession(request, { params: Promise.resolve({ id: CHAT }) })).status).toBe(200);
    expect((await list()).status).toBe(404);
    expect(await auditRows()).toHaveLength(1);
  });
});
