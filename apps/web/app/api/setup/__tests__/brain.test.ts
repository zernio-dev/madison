import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  readAgentState: vi.fn(),
  create: vi.fn(),
  send: vi.fn(),
  saveBrainRun: vi.fn(),
  requireModel: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison/services/agent-client', () => ({ readAgentState: h.readAgentState }));
vi.mock('@madison/core/madison/services/require-model', () => ({ requireModel: h.requireModel }));
vi.mock('@madison/core/madison', () => ({ createChatSession: h.create, sendChatMessage: h.send, saveBrainRun: h.saveBrainRun }));

import { POST } from '../brain/route';

const SITE = 'http://127.0.0.1:3000';
const SESSION = '652f1c2e9b1e8a0012345678';
const request = (body: unknown, origin = SITE) =>
  new Request(`${SITE}/api/setup/brain`, { method: 'POST', headers: { host: '127.0.0.1:3000', origin }, body: JSON.stringify(body) });
const signedIn = { login: { state: 'ok' }, claudeCode: null, zernioKey: true };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AUTH', 'local');
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'acme', email: 'owner@example.com' });
  h.readAgentState.mockResolvedValue(signedIn);
  h.create.mockResolvedValue({ id: SESSION });
  h.send.mockResolvedValue({ messageId: 'm', seq: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/setup/brain', () => {
  it('opens a chat of the owner that runs the company-brain skill on the brand and its website', async () => {
    const response = await POST(request({ brand: '  Dani Bikes ', website: 'danibikes.com/about' }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ sessionId: SESSION });
    // Every window of the set-up page shows the run.
    expect(h.saveBrainRun).toHaveBeenCalledExactlyOnceWith(SESSION, 'https://danibikes.com/about');
    expect(h.create).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'acme',
      userEmail: 'owner@example.com',
      permissionMode: 'default',
      title: 'Build my brain',
    });
    const [{ text, sessionId, messageId, userEmail, images }] = h.send.mock.calls[0] as [Record<string, unknown>];
    expect({ sessionId, userEmail, images }).toEqual({ sessionId: SESSION, userEmail: 'owner@example.com', images: [] });
    expect(messageId).toMatch(/^[a-f0-9]{24}$/);
    expect(String(text).split('\n')[0]).toBe('/company-brain https://danibikes.com/about');
    expect(text).toContain('the brand is "Dani Bikes" and its website is https://danibikes.com/about');
    expect(text).toContain('follow "From the set-up" in the skill');
  });

  it('asks for the model when Madison never had one, and starts nothing', async () => {
    h.requireModel.mockRejectedValue(
      new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'No model', details: { reason: 'model_needed' } }),
    );
    const response = await POST(request({ brand: 'Dani', website: 'danibikes.com' }));
    expect(response.status).toBe(409);
    expect(JSON.stringify(await response.json())).toContain('model_needed');
    expect(h.create).not.toHaveBeenCalled();
  });

  it('refuses a web address that website-url.ts does not take, and starts nothing', async () => {
    for (const website of [
      '',
      'foo',
      'javascript:alert(1)',
      'ftp://danibikes.com',
      'http://localhost:3000',
      'http://127.0.0.1/x',
      'http://169.254.169.254/latest',
      'https://user:pw@danibikes.com',
      'https://danibikes.com@evil.example',
      'danibikes .com',
      5,
    ]) {
      const response = await POST(request({ brand: 'Dani', website }));
      expect(response.status, String(website)).toBe(400);
    }
    expect(h.create).not.toHaveBeenCalled();
  });

  it('refuses a brand that is empty, too long, or has quotes or control characters', async () => {
    for (const brand of ['', '   ', 'x'.repeat(81), 'a\nb', 'say "hi"', 'a`b', null]) {
      const response = await POST(request({ brand, website: 'danibikes.com' }));
      expect(response.status, String(brand)).toBe(400);
    }
    expect(h.create).not.toHaveBeenCalled();
  });

  it('asks for the model when Claude is not logged in', async () => {
    h.readAgentState.mockResolvedValueOnce({ ...signedIn, login: { state: 'needed' } });
    const response = await POST(request({ brand: 'Dani', website: 'danibikes.com' }));
    expect(response.status).toBe(409);
    const body = JSON.stringify(await response.json());
    expect(body).toContain('not logged in to Claude now');
    expect(body).toContain('model_needed');
    expect(h.create).not.toHaveBeenCalled();
  });

  it('does not speak of a login when the agent service does not answer', async () => {
    const claude = { runtime: 'claude', needed: false, signedIn: false };
    for (const state of [
      Promise.resolve({ ...signedIn, login: null }),
      Promise.resolve({ ...signedIn, login: null, model: claude }),
      Promise.resolve({ ...signedIn, login: { state: 'unknown' }, model: claude }),
      Promise.resolve({ ...signedIn, model: { runtime: 'codex', needed: false, signedIn: false, how: null } }),
      Promise.reject(new Error('down')),
    ]) {
      h.readAgentState.mockReturnValueOnce(state);
      const response = await POST(request({ brand: 'Dani', website: 'danibikes.com' }));
      expect(response.status).toBe(503);
      const body = JSON.stringify(await response.json());
      expect(body).toContain('could not read which model it has');
      expect(body).not.toContain('model_needed');
    }
    expect(h.create).not.toHaveBeenCalled();
  });

  it('runs on a Codex or a Gemini install that is logged in (their chats read pages with web_fetch), and says which login is missing', async () => {
    for (const [model, name] of [
      [{ runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' }, 'OpenAI (Codex)'],
      [{ runtime: 'gemini', needed: false, signedIn: true, how: 'app_key' }, 'Gemini'],
    ] as const) {
      // Claude's own login does not matter there.
      h.readAgentState.mockResolvedValueOnce({ ...signedIn, login: { state: 'needed' }, model });
      expect((await POST(request({ brand: 'Dani', website: 'danibikes.com' }))).status).toBe(201);
      h.readAgentState.mockResolvedValueOnce({ ...signedIn, model: { ...model, needed: true, signedIn: false, how: null } });
      const response = await POST(request({ brand: 'Dani', website: 'danibikes.com' }));
      expect(response.status).toBe(409);
      expect(JSON.stringify(await response.json())).toContain(`not logged in to ${name} now`);
    }
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it('refuses a caller who is logged out, a request from another site, and the hosted Madison', async () => {
    h.requireStaffApi.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await POST(request({ brand: 'Dani', website: 'danibikes.com' }))).status).toBe(401);
    expect((await POST(request({ brand: 'Dani', website: 'danibikes.com' }, 'https://evil.example'))).status).toBe(403);
    vi.stubEnv('MADISON_AUTH', '');
    expect((await POST(request({ brand: 'Dani', website: 'danibikes.com' }))).status).toBe(404);
    expect(h.create).not.toHaveBeenCalled();
  });
});
