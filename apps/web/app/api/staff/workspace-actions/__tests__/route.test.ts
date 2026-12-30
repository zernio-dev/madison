import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { tenantStatements } from '@madison/core/db/roles';

// The way in of Zernio's admin, on the real migrations and with a login that row-level security holds.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite, sent: 0, failOn: null as string | null }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    h.sent += 1;
    const { text, values: own, rowMode } = typeof config === 'string' ? { text: config, values: undefined, rowMode: undefined } : config;
    if (h.failOn && text.includes(h.failOn)) throw new Error('the database is away');
    const { rows, affectedRows } = await h.client.query(text, values ?? own ?? [], { rowMode });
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
const logged = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: logged }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

import { POST } from '../route';

const SECRET = 'only-for-this-test-and-no-real-secret';
const ANA = '0123456789abcdef01234567';
const MIGRATIONS = fileURLToPath(new URL('../../../../../../../packages/core/drizzle', import.meta.url));

beforeAll(async () => {
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
}, 60_000);

/** As the owner of the tables, whom row-level security does not hold. */
async function asOwner<T extends Record<string, unknown>>(query: string): Promise<T[]> {
  await h.client.query('reset role');
  try {
    return (await h.client.query<T>(query)).rows;
  } finally {
    await h.client.query('set role madison_app');
  }
}
type Row = { workspace_id: string; action: string; actor_user_id: string; detail: Record<string, unknown> };
const auditRows = () =>
  asOwner<Row>('select workspace_id, action, actor_user_id, detail from madison_audit order by created_at, action desc');
const statusOf = async (id: string) =>
  (await asOwner<{ status: string }>(`select status from madison_workspaces where id = '${id}'`))[0]?.status;

let address = 0;
beforeEach(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_STAFF_ACTIONS_SECRET', SECRET);
  address += 1;
  h.failOn = null;
  vi.clearAllMocks();
  for (const table of ['madison_audit', 'madison_workspace_limits', 'madison_workspaces']) await asOwner(`delete from ${table}`);
  for (const [id, status] of [
    ['acme', 'active'],
    ['beta', 'active'],
    ['gone', 'deleting'],
  ])
    await asOwner(
      `insert into madison_workspaces (id, name, slug, status, created_at, updated_at) values ('${id}', '${id}', '${id}', '${status}', now(), now())`,
    );
  await asOwner(
    `insert into madison_workspace_limits (workspace_id, caps, flagged_at, flag_reason, created_at, updated_at) values ('acme', '{"jobRunsPerDay": 7}', now(), 'cpu', now(), now())`,
  );
  h.sent = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Fields = Record<string, unknown>;
const pause = (more: Fields = {}): Fields => ({
  requestId: randomUUID(),
  workspaceId: 'acme',
  staffZernioId: ANA,
  reason: 'A test',
  action: 'pause',
  ...more,
});
type How = { secret?: string; at?: number; from?: string; sentBody?: string; headers?: Record<string, string> };
/** Signs as the contract says, without the code of the app. */
function signed(body: Fields | string, { secret = SECRET, at = Date.now(), from = `10.0.0.${address}`, sentBody, headers }: How = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const timestamp = String(Math.floor(at / 1000));
  return new Request('https://madison.example.com/api/staff/workspace-actions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': from,
      'x-madison-timestamp': timestamp,
      'x-madison-signature': `v1=${createHmac('sha256', secret).update(`v1.${timestamp}.${text}`).digest('hex')}`,
      ...headers,
    },
    body: sentBody ?? text,
  });
}
async function send(body: Fields | string, how?: How) {
  const response = await POST(signed(body, how));
  expect(response.headers.get('cache-control')).toContain('no-store');
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const refused = (status: number, error: string, more: Fields = {}) => ({ status, body: { ok: false, error, ...more } });

describe('the way in is off', () => {
  it.each<[string, string, string]>([
    ['in a self-hosted install', '', SECRET],
    ['without a secret', 'cloud', ''],
    ['with the value of a deploy that has no secret', 'cloud', '-'],
    ['with a short secret', 'cloud', 'x'.repeat(31)],
  ])('%s: a 404, also for a right signature, and nothing is read', async (_name, mode, secret) => {
    vi.stubEnv('MADISON_MODE', mode);
    vi.stubEnv('MADISON_STAFF_ACTIONS_SECRET', secret);
    expect(await send(pause(), { secret: secret || SECRET })).toEqual(refused(404, 'not_found'));
    expect(h.sent).toBe(0);
  });

  it('after a deploy without the secret: the deploy sends `-`, so the Worker does not keep the earlier one', () => {
    const deploy = readFileSync(new URL('../../../../../../../.github/workflows/cloud-deploy.yml', import.meta.url), 'utf8');
    expect(deploy).toContain("WORKER_SECRET_MADISON_STAFF_ACTIONS_SECRET: ${{ secrets.MADISON_STAFF_ACTIONS_SECRET || '-' }}");
  });
});

describe('who may ask', () => {
  const now = Date.now();
  it.each<[string, How]>([
    ['another secret', { secret: `${SECRET}x` }],
    ['another body than the signed one', { sentBody: JSON.stringify(pause({ workspaceId: 'beta' })) }],
    ['a time more than five minutes ago', { at: now - 310_000 }],
    ['a time more than five minutes ahead', { at: now + 360_000 }],
    ['a changed time', { headers: { 'x-madison-timestamp': String(Math.floor(now / 1000) - 5) } }],
    ['no signature', { headers: { 'x-madison-signature': '' } }],
    ['the secret as a bearer token', { headers: { 'x-madison-signature': '', authorization: `Bearer ${SECRET}` } }],
  ])('refuses %s, and reads nothing', async (_name, how) => {
    expect(await send(pause(), how)).toEqual(refused(401, 'not_signed'));
    expect(h.sent).toBe(0);
  });

  it('takes the signature of the example in the contract', async () => {
    vi.useFakeTimers({ now: 1_767_225_600_000, toFake: ['Date'] });
    vi.stubEnv('MADISON_STAFF_ACTIONS_SECRET', 'x'.repeat(32));
    const text =
      '{"requestId":"3f0c5a52-6a0e-4c53-9d0b-0c8f2f1f7a11","workspaceId":"example","staffZernioId":"0123456789abcdef01234567","reason":"Test","action":"pause"}';
    const signature = 'v1=aadf32e9ffc9cd45640de8682fa38a61fae242210c5a47610ab10a7e3f7bb5e6';
    expect(await send(text, { headers: { 'x-madison-signature': signature } })).toEqual(refused(404, 'no_workspace'));
  });

  it('stops an address after ten wrong tries until the next minute, also with a right signature; another address goes on', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T10:00:05Z'), toFake: ['Date'] });
    for (let i = 0; i < 10; i++) expect((await send(pause(), { secret: `wrong-${SECRET}` })).status).toBe(401);
    expect(await send(pause())).toEqual(refused(429, 'too_many_tries'));
    expect((await send(pause(), { from: '10.9.9.9' })).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-30T10:01:00Z'));
    expect((await send(pause())).status).toBe(200);
  });

  it('counts a body that stops in the middle as a wrong try, with no error in the log', async () => {
    const cut = () =>
      POST(
        new Request('https://madison.example.com/api/staff/workspace-actions', {
          method: 'POST',
          headers: { 'cf-connecting-ip': '10.8.8.8' },
          body: new ReadableStream({ start: (controller) => controller.error(new Error('the caller is gone')) }),
          duplex: 'half',
        } as RequestInit),
      );
    vi.useFakeTimers({ now: new Date('2026-12-30T11:00:05Z'), toFake: ['Date'] });
    for (let i = 0; i < 10; i++) expect((await cut()).status).toBe(400);
    expect((await cut()).status).toBe(429);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it('writes no secret, signature or reason to the log', async () => {
    await send(pause({ reason: 'words of staff' }), { secret: `wrong-${SECRET}` });
    h.failOn = 'madison_audit';
    await send(pause({ reason: 'words of staff' }));
    expect(logged.warn).toHaveBeenCalledTimes(1);
    expect(logged.error).toHaveBeenCalled();
    expect(JSON.stringify([logged.warn.mock.calls, logged.error.mock.calls])).not.toMatch(/words of staff|only-for-this-test|v1=/);
  });
});

describe('the actions', () => {
  it('pauses and resumes one workspace, with who and why in the audit log', async () => {
    const first = pause({ reason: '  Too much use  ' });
    expect(await send(first)).toEqual({
      status: 200,
      body: { ok: true, workspace: { id: 'acme', status: 'suspended', caps: { jobRunsPerDay: 7 }, flagged: true } },
    });
    expect([await statusOf('acme'), await statusOf('beta')]).toEqual(['suspended', 'active']);
    const rows = await auditRows();
    expect(rows.map((row) => row.action).sort()).toEqual(['limits.staff_request', 'limits.suspended']);
    for (const row of rows)
      expect(row).toMatchObject({ workspace_id: 'acme', actor_user_id: `zernio:${ANA}`, detail: { reason: 'Too much use' } });
    expect(rows.find((row) => row.action === 'limits.staff_request')?.detail).toEqual({
      action: 'pause',
      reason: 'Too much use',
      requestId: first.requestId,
    });
    expect((await send(pause({ action: 'resume' }))).body).toMatchObject({ workspace: { status: 'active' } });
  });

  it('clears the flag', async () => {
    expect((await send(pause({ action: 'clear_flag' }))).body).toMatchObject({ workspace: { flagged: false, status: 'active' } });
    expect((await auditRows()).map((row) => row.action)).toContain('limits.flag_cleared');
  });

  it('sets and clears the named caps, keeps the others, and takes 0', async () => {
    const set = async (more: Fields) => (await send(pause({ action: 'set_caps', ...more }))).body.workspace;
    expect(await set({ caps: { turnsPerDay: 500 } })).toMatchObject({ caps: { jobRunsPerDay: 7, turnsPerDay: 500 } });
    expect(await set({ caps: { turnsPerDay: 0 }, clear: ['jobRunsPerDay'] })).toEqual({
      id: 'acme',
      status: 'active',
      caps: { turnsPerDay: 0 },
      flagged: true,
    });
  });

  it('an action that changes nothing is done too, and the log keeps who asked', async () => {
    await send(pause());
    expect((await send(pause())).status).toBe(200);
    expect((await auditRows()).map((row) => row.action).sort()).toEqual([
      'limits.staff_request',
      'limits.staff_request',
      'limits.suspended',
    ]);
  });
});

describe('a request is done once', () => {
  it('refuses the same id again: as it was, signed anew, for another workspace, in other letters', async () => {
    const first = pause();
    await send(first);
    await send(pause({ action: 'resume' }));
    const before = await auditRows();
    for (const body of [first, { ...first, workspaceId: 'beta' }, { ...first, requestId: String(first.requestId).toUpperCase() }])
      expect(await send(body)).toEqual(refused(409, 'already_received'));
    expect([await statusOf('acme'), await statusOf('beta')]).toEqual(['active', 'active']);
    expect(await auditRows()).toEqual(before);
  });

  it('a request that failed leaves nothing, and its id can come again', async () => {
    const body = pause();
    h.failOn = 'update "madison_workspaces"';
    expect(await send(body)).toEqual(refused(500, 'failed'));
    h.failOn = null;
    expect([await statusOf('acme'), await auditRows()]).toEqual(['active', []]);
    expect((await send(body)).status).toBe(200);
  });
});

describe('what it refuses, with nothing written', () => {
  const caps = (more: Fields) => pause({ action: 'set_caps', ...more });
  it.each<[string, Fields | string, ReturnType<typeof refused>]>([
    ['text that is no JSON', 'pause', refused(400, 'bad_request')],
    ['another action', pause({ action: 'delete' }), refused(400, 'bad_request')],
    ['an empty reason', pause({ reason: '  ' }), refused(400, 'bad_request')],
    ['a long reason', pause({ reason: 'x'.repeat(501) }), refused(400, 'bad_request')],
    ['a reason with a NUL character', pause({ reason: 'a\0b' }), refused(400, 'bad_request')],
    ['a reason with half an emoji', pause({ reason: 'a\ud83d' }), refused(400, 'bad_request')],
    ['no staff member', pause({ staffZernioId: undefined }), refused(400, 'bad_request')],
    ['an address as the staff member', pause({ staffZernioId: 'ana@example.com' }), refused(400, 'bad_request')],
    ['an id that is no UUID', pause({ requestId: '1' }), refused(400, 'bad_request')],
    ['a field that it does not know', pause({ status: 'active' }), refused(400, 'bad_request')],
    ['caps of a pause', pause({ caps: { turnsPerDay: 1 } }), refused(400, 'bad_request')],
    ['no cap', caps({}), refused(400, 'bad_request')],
    ['a cap that is set and cleared', caps({ caps: { turnsPerDay: 1 }, clear: ['turnsPerDay'] }), refused(400, 'bad_request')],
    ['a cap of the whole service', caps({ caps: { signUpsPerDay: 1 } }), refused(400, 'bad_cap', { cap: 'signUpsPerDay' })],
    ['a cap below 0', caps({ caps: { turnsPerDay: -1 } }), refused(400, 'bad_cap', { cap: 'turnsPerDay' })],
    ['a cap as text', caps({ caps: { turnsPerDay: '5' } }), refused(400, 'bad_cap', { cap: 'turnsPerDay' })],
    ['an unknown cap to clear', caps({ clear: ['nothing'] }), refused(400, 'bad_cap', { cap: 'nothing' })],
    ['a workspace that is not there', pause({ workspaceId: 'nobody' }), refused(404, 'no_workspace')],
    ['caps of a workspace that is being deleted', caps({ workspaceId: 'gone', caps: { turnsPerDay: 1 } }), refused(409, 'deleting')],
    ['a big body', pause({ reason: 'x'.repeat(17_000) }), refused(413, 'too_large')],
  ])('%s', async (_name, body, expected) => {
    expect(await send(body)).toEqual(expected);
    expect(await auditRows()).toEqual([]);
  });

  it('the id of the whole service is no workspace: the emergency stop is not here', async () => {
    const answer = await send(pause({ workspaceId: '_global' }));
    expect([400, 404]).toContain(answer.status);
    expect(await auditRows()).toEqual([]);
  });

  it('a workspace that is being deleted stays so', async () => {
    await send(pause({ workspaceId: 'gone', action: 'resume' }));
    expect(await statusOf('gone')).toBe('deleting');
  });
});
