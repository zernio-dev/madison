import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

/**
 * Until the set-up of the workspace is finished, a route that changes something or starts a chat answers 409. This walks every route of
 * the app folder: a new one is closed, and must go on one of the two lists here.
 */

const h = vi.hoisted(() => ({ asked: 0, waits: true }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, has: () => false, getAll: () => [], set: () => {} }),
}));
vi.mock('@madison/core/madison/setup/setup-gate', () => ({ isAppOpen: async () => !h.waits }));
vi.mock('@madison/core/madison/workspaces', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@/libs/setup/build-chat', () => ({ isBuildChat: async () => false, isChatOfSetup: async () => false }));
/** The gate asks once for the person; the handler of the route asks again, and gets this answer: it ran. */
const RAN = 'the handler ran';
const person = async () => {
  h.asked += 1;
  if (h.asked > 1) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: RAN });
  return { userId: 'u1', email: 'ana@example.org', name: 'Ana', image: null, workspaceId: 'w1' };
};
vi.mock('@/libs/auth', async (original) => ({
  ...(await original<typeof import('@/libs/auth')>()),
  requireStaffApi: () => person(),
}));

const APP = join(__dirname, '../..');
const CHANGES = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Route = Partial<Record<(typeof CHANGES)[number], (request: Request, context: unknown) => Promise<Response>>>;
const source = (file: string) => readFileSync(join(APP, 'api', file), 'utf8');
const changing = readdirSync(join(APP, 'api'), { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => /(^|\/)route\.[jt]sx?$/.test(file))
  .filter(
    (file) =>
      CHANGES.some((method) => new RegExp(`export const ${method}\\b`).test(source(file))) && source(file).includes('withApiErrors('),
  )
  .map((file) => file.replace(/\/route\.[jt]sx?$/, ''))
  .sort();

/** What takes a right away or stops something: the set-up must not hold it back. */
const STOPS = ['rules/stop-automatic', 'workspace/invites/[id]', 'workspace/members/[userId]'];
/** What the set-up itself needs, and the stops. */
const OPEN = [
  'brain/import',
  'claude-login',
  'claude-login/api-key',
  'claude-login/sign-in',
  'rules',
  'rules/draft',
  'rules/suggestions',
  'settings/keys/[name]',
  'settings/model',
  'setup/ad-accounts',
  'setup/brain',
  'setup/brain/[id]',
  'setup/connect',
  'setup/done',
  'setup/earlier-data',
  'setup/model',
  'setup/model/codex-login',
  'setup/model/codex-login/device',
  'setup/model/codex-login/device/cancel',
  'setup/model/keys/[name]',
  'setup/model/openrouter',
  'setup/model/openrouter/sign-in',
  'setup/story',
  'setup/workspace',
  'setup/zernio-key',
  ...STOPS,
];
/** Everything else. The first seven are open for the chat that builds the brain (libs/setup/__tests__/setup-gate.test.ts). */
const CLOSED = [
  'chat/sessions/[id]/interrupt',
  'chat/sessions/[id]/messages',
  'chat/sessions/[id]/mode',
  'chat/sessions/[id]/model',
  'chat/sessions/[id]/respond',
  'chat/sessions/[id]/rewind',
  'chat/sessions/[id]/staged',
  'ad-changes/[changeId]',
  'ad-changes/[changeId]/dismiss',
  'ad-changes/confirmations',
  'ad-changes/stop',
  'alerts/[id]/review',
  'app-keys',
  'app-keys/[id]',
  'brain/storage',
  'campaigns/[id]/note',
  'chat/model',
  'chat/routines',
  'chat/routines/[id]',
  'chat/routines/[id]/restore',
  'chat/routines/[id]/run',
  'chat/sessions',
  'chat/sessions/[id]',
  'chat/sessions/[id]/followups',
  'chat/sessions/[id]/restore',
  'chat/uploads',
  'chat/uploads/[id]/complete',
  'findings/[id]/review',
  'findings/clear',
  'keyword-audits/[id]/review',
  'mcp-servers',
  'mcp-servers/[id]',
  'mcp-servers/[id]/check',
  'mcp-servers/[id]/key',
  'mcp-servers/tell',
  'rules/[id]',
  'rules/[id]/approvals/[approvalId]',
  'rules/[id]/follow',
  'rules/[id]/status',
  'rules/changes/[changeId]/undo',
  'settings/checks',
  'settings/checks/preview',
  'settings/checks/spend',
  'settings/member-model',
  'settings/zernio-login/bar',
  'stream/[id]/feedback',
  'stream/dismiss',
  'sweep',
  'updates',
  'updates/check',
  'workspace/invites',
];

const HOST = 'madison.example.com';
const FIRST = 'Finish the set-up of Madison first.';
const params = Promise.resolve({ id: '652f1c2e9b1e8a0012345678', kind: 'daily-review', name: 'openai', messageId: 'm', index: '0' });
async function answers(file: string) {
  const route = (await import(join(APP, 'api', file, 'route.ts'))) as Route;
  const methods = CHANGES.filter((method) => method in route);
  expect(methods.length).toBeGreaterThan(0);
  const out: { status: number; words: string }[] = [];
  for (const method of methods) {
    h.asked = 0;
    const headers = { host: HOST, origin: `https://${HOST}`, 'content-type': 'text/plain' };
    const request = new NextRequest(`https://${HOST}/api/${file}`, { method, headers, body: '{}' });
    const response = await route[method]!(request, { params });
    out.push({ status: response.status, words: JSON.stringify(await response.json().catch(() => null)) });
  }
  return out;
}

describe.each(['cloud', 'self-hosted'])('%s', (mode) => {
  beforeEach(() => {
    vi.stubEnv('MADISON_MODE', mode === 'cloud' ? 'cloud' : '');
    vi.stubEnv('MADISON_AUTH', mode === 'cloud' ? '' : 'local');
    vi.stubGlobal('fetch', async () => {
      throw new Error('no network here');
    });
    h.waits = true;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(changing.filter((file) => !OPEN.includes(file)))('%s refuses until the set-up is finished', async (file) => {
    expect(CLOSED).toContain(file);
    for (const { status, words } of await answers(file)) {
      expect([status, words.includes(FIRST)]).toEqual([409, true]);
    }
    h.waits = false;
    for (const { words } of await answers(file)) expect(words).not.toContain(FIRST);
  });

  it.each(OPEN)('%s works in the set-up', async (file) => {
    expect(changing).toContain(file);
    for (const { words } of await answers(file)) expect(words).not.toContain(FIRST);
  });

  it.each(STOPS)('%s, open in the set-up, asks itself who the person is, or is not there', async (file) => {
    // The people of a workspace are only in the cloud.
    const status = mode === 'cloud' || file.startsWith('rules/') ? 403 : 404;
    for (const answer of await answers(file)) {
      expect(answer.status).toBe(status);
      if (status === 403) expect(answer.words).toContain(RAN);
    }
  });
});
