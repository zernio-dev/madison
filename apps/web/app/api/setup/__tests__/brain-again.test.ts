import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Try again" on a build of the brain that failed: the same chat goes on, or a new one when that chat cannot.
const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  requireChatSession: vi.fn(),
  brainRun: vi.fn(),
  findChat: vi.fn(),
  readRuntimes: vi.fn(),
  readStoryRecord: vi.fn(),
  readCompanySite: vi.fn(),
  readModelLogin: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  saveBrainRun: vi.fn(),
  replaceBrainRun: vi.fn(),
  deleteChat: vi.fn(),
  purge: vi.fn(),
  roleOf: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<typeof import('@madison/core/db/client')>()),
  withWorkspace: async (_id: string, run: (db: unknown) => Promise<unknown>) => run({}),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/members/members')>()),
  roleOf: h.roleOf,
}));
vi.mock('@madison/core/madison/workspaces', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@/libs/chat/params', async (original) => ({
  ...(await original<typeof import('@/libs/chat/params')>()),
  requireChatSession: h.requireChatSession,
}));
vi.mock('@madison/core/madison/services/require-model', () => ({ requireModel: vi.fn() }));
vi.mock('@madison/core/madison/setup/read-setup', () => ({ readModelLogin: h.readModelLogin }));
vi.mock('@madison/core/madison/repositories/company-site.repository', () => ({ readCompanySite: h.readCompanySite }));
vi.mock('@madison/core/madison', () => ({
  agentBackend: () => ({ brainRun: h.brainRun, readRuntimes: h.readRuntimes, purgeSession: h.purge }),
  readStoryRecord: h.readStoryRecord,
  createChatSession: h.create,
  sendChatMessage: h.send,
  saveBrainRun: h.saveBrainRun,
  replaceBrainRun: h.replaceBrainRun,
}));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({ deleteChatSession: h.deleteChat, findChatSession: h.findChat }));

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

import { GET, POST } from '../brain/[id]/route';

const SITE = 'http://127.0.0.1:3000';
const SESSION = '652f1c2e9b1e8a0012345678';
const NEXT = '652f1c2e9b1e8a00123456ff';
const press = async (origin = SITE) => {
  const headers = { host: '127.0.0.1:3000', origin };
  const request = new NextRequest(`${SITE}/api/setup/brain/${SESSION}`, { method: 'POST', headers, body: '{}' });
  const response = await POST(request, { params: Promise.resolve({ id: SESSION }) });
  return { status: response.status, body: (await response.json()) as { sessionId?: string; error?: unknown } };
};
const failed = { status: 'idle', staged: [], end: { text: 'No credit left.', error: true, failed: true } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'acme', email: 'owner@example.com' });
  h.readStoryRecord.mockResolvedValue({ outcomes: {}, brainRun: SESSION });
  h.readCompanySite.mockResolvedValue('https://danibikes.com/');
  h.brainRun.mockResolvedValue(failed);
  h.readRuntimes.mockResolvedValue({ runtime: 'gemini', newChats: 'gemini' });
  h.readModelLogin.mockResolvedValue({ model: null, claude: { state: 'ok' } });
  h.create.mockResolvedValue({ id: NEXT });
  h.send.mockResolvedValue({ messageId: 'm', seq: 1 });
  h.replaceBrainRun.mockImplementation(async (_from: string, to: string) => to);
  h.purge.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/setup/brain/[id]', () => {
  it('has the same chat go on, so what it wrote stays; an older run whose website nobody kept too', async () => {
    for (const website of ['https://danibikes.com/', null]) {
      h.send.mockClear();
      h.readCompanySite.mockResolvedValue(website);
      expect(await press()).toEqual({ status: 200, body: { sessionId: SESSION } });
      const [{ sessionId, text, userEmail }] = h.send.mock.calls[0] as [Record<string, string>];
      expect({ sessionId, userEmail }).toEqual({ sessionId: SESSION, userEmail: 'owner@example.com' });
      expect(text!.split('\n')[0]).toBe(website ? `/company-brain ${website}` : '/company-brain');
      expect(text).toContain('Keep the files that you wrote');
      expect(text).toContain('follow "From the set-up" in the skill');
    }
    expect(h.create).not.toHaveBeenCalled();
    expect(h.saveBrainRun).not.toHaveBeenCalled();
  });

  it('starts a new chat for the same website when Madison works with another provider now, or when the chat is too long', async () => {
    h.readRuntimes.mockResolvedValueOnce({ runtime: 'gemini', newChats: 'claude' });
    expect(await press()).toEqual({ status: 201, body: { sessionId: NEXT } });
    expect(h.replaceBrainRun).toHaveBeenCalledExactlyOnceWith(SESSION, NEXT);
    expect(h.saveBrainRun).not.toHaveBeenCalled();
    expect(h.send.mock.calls[0]![0]).toMatchObject({ sessionId: NEXT, text: expect.stringContaining('the website of the brand is') });
    h.brainRun.mockResolvedValueOnce({ ...failed, end: { ...failed.end, chatOver: true } });
    expect((await press()).body.sessionId).toBe(NEXT);
    h.brainRun.mockResolvedValueOnce({ ...failed, end: { ...failed.end, chatOver: true } });
    h.readCompanySite.mockResolvedValue(null);
    const none = await press();
    expect(none.status).toBe(409);
    expect(JSON.stringify(none.body)).toContain('with your website.');
    // Its files are in the old chat only.
    h.readCompanySite.mockResolvedValue('https://danibikes.com/');
    h.create.mockClear();
    h.brainRun.mockResolvedValueOnce({ ...failed, staged: [{}], end: { ...failed.end, chatOver: true } });
    const files = await press();
    expect(files.status).toBe(409);
    expect(JSON.stringify(files.body)).toContain('Publish or discard its brain files');
    expect(h.create).not.toHaveBeenCalled();
  });

  it('two presses at once give one new chat, and a start that is refused gives the old one back', async () => {
    const other = '652f1c2e9b1e8a00123456aa';
    h.brainRun.mockResolvedValue({ ...failed, end: { ...failed.end, chatOver: true } });
    h.replaceBrainRun.mockResolvedValueOnce(other);
    expect((await press()).body.sessionId).toBe(other);
    expect(h.deleteChat).toHaveBeenCalledExactlyOnceWith({}, { workspaceId: 'acme', sessionId: NEXT });
    // Started over in another window meanwhile: no build is kept.
    h.replaceBrainRun.mockResolvedValueOnce(null);
    expect((await press()).status).toBe(409);
    expect(h.send).not.toHaveBeenCalled();
    h.replaceBrainRun.mockClear();
    for (const status of [429, 503]) {
      h.replaceBrainRun.mockClear();
      h.deleteChat.mockClear();
      h.purge.mockClear();
      h.send.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status, message: 'Not now.' }));
      expect((await press()).status).toBe(status);
      expect(h.replaceBrainRun.mock.calls).toEqual([
        [SESSION, NEXT],
        [NEXT, SESSION],
      ]);
      expect(h.purge).toHaveBeenCalledExactlyOnceWith({ sessionId: NEXT });
      expect(h.deleteChat).toHaveBeenCalledOnce();
    }
    // No answer in time: Madison can be at work in the new chat, so that one stays.
    h.replaceBrainRun.mockClear();
    h.deleteChat.mockClear();
    h.send.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.TEMPORARILY_UNAVAILABLE, status: 504, message: 'No answer.' }));
    expect((await press()).status).toBe(504);
    expect(h.replaceBrainRun.mock.calls).toEqual([[SESSION, NEXT]]);
    expect(h.deleteChat).not.toHaveBeenCalled();
  });

  it('a hosted build whose message never came did not start, and the same chat starts it', async () => {
    h.brainRun.mockResolvedValue({ status: 'queued', staged: [], end: null });
    const read = async () =>
      (await (await GET(new NextRequest(`${SITE}/api/setup/brain/${SESSION}`), { params: Promise.resolve({ id: SESSION }) })).json()) as {
        status: string;
      };
    const minutesAgo = (n: number) => h.findChat.mockResolvedValue({ createdAt: new Date(Date.now() - n * 60_000) });
    minutesAgo(1);
    expect((await read()).status).toBe('queued');
    minutesAgo(5);
    // Self-hosted, a message can wait in the line for longer.
    expect((await read()).status).toBe('queued');
    vi.stubEnv('MADISON_MODE', 'cloud');
    expect(await read()).toMatchObject({ status: 'idle', end: { failed: true, text: 'The build did not start. Try again.' } });
    vi.unstubAllEnvs();
  });

  it('says that no model is logged in, with no word of a later build', async () => {
    h.readRuntimes.mockResolvedValue({ runtime: 'gemini', newChats: 'claude' });
    h.readModelLogin.mockResolvedValue({ model: null, claude: { state: 'needed' } });
    const refused = await press();
    expect([refused.status, refused.body.error]).toEqual([409, 'Madison is not logged in to Claude now.']);
  });

  it('goes on with a run that a person stopped, and starts nothing after one that ended well', async () => {
    h.brainRun.mockResolvedValueOnce({ ...failed, end: { text: 'The build was stopped.', error: false, failed: false, stopped: true } });
    expect((await press()).status).toBe(200);
    expect(h.send).toHaveBeenCalledOnce();
    for (const end of [{ text: 'Your brain is ready.', error: false, failed: false }, null]) {
      h.brainRun.mockResolvedValueOnce({ ...failed, end });
      expect(await press()).toEqual({ status: 200, body: { sessionId: SESSION } });
    }
    expect(h.send).toHaveBeenCalledOnce();
  });

  it('starts nothing in the cloud for a member who is no owner, or before a login', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    vi.stubEnv('MADISON_MODE', 'cloud');
    vi.stubEnv('BETTER_AUTH_URL', SITE);
    vi.stubEnv('BETTER_AUTH_SECRET', 'a-test-secret-of-at-least-32-characters-0000');
    for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY']) vi.stubEnv(name, 'test');
    h.requireStaffApi.mockResolvedValue({ workspaceId: 'acme', email: 'member@example.com', userId: 'u1' });
    h.roleOf.mockResolvedValue('member');
    expect((await press()).status).toBe(403);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 401, message: 'Log in.' }));
    expect((await press()).status).toBe(401);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('starts nothing twice: a run that works, a run that the set-up does not keep, a press from another page', async () => {
    h.brainRun.mockResolvedValueOnce({ ...failed, status: 'running' });
    expect(await press()).toEqual({ status: 200, body: { sessionId: SESSION } });
    h.readStoryRecord.mockResolvedValueOnce({ outcomes: {}, brainRun: NEXT });
    expect((await press()).status).toBe(409);
    expect((await press('https://other.example')).status).toBe(403);
    expect([h.send.mock.calls.length, h.create.mock.calls.length]).toEqual([0, 0]);
  });
});
