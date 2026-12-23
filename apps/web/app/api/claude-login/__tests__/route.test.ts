import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), readAgentState: vi.fn(), checkAgentLogin: vi.fn(), proveAgentLogin: vi.fn() }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/madison/workspaces', async (actual) => ({
  ...(await actual<typeof import('@madison/core/madison/workspaces')>()),
  withMadisonRequest: (_id: string, run: () => unknown) => run(),
}));
vi.mock('@madison/core/madison', () => ({ checkAgentLogin: h.checkAgentLogin, proveAgentLogin: h.proveAgentLogin }));
vi.mock('@madison/core/madison/services/agent-client', () => ({ readAgentState: h.readAgentState }));

import { GET, POST } from '../route';

const request = (query = '') => new Request(`http://127.0.0.1:3000/api/claude-login${query}`);

const login = { state: 'needed', setup: 'docker', kind: null, setting: null };

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
});

describe('/api/claude-login', () => {
  it('reads the state, and checks it on POST', async () => {
    h.readAgentState.mockResolvedValue({ login, model: { runtime: 'claude', needed: true } });
    h.checkAgentLogin.mockResolvedValue({ ...login, state: 'ok' });
    expect(await (await GET(request())).json()).toEqual({ login, command: 'scripts/setup --claude-login' });
    expect(h.checkAgentLogin).not.toHaveBeenCalled();
    expect(await (await POST(request())).json()).toEqual({ login: { ...login, state: 'ok' }, command: 'scripts/setup --claude-login' });
    expect(h.proveAgentLogin).not.toHaveBeenCalled();
    h.proveAgentLogin.mockResolvedValue({ login, proof: 'refused' });
    expect(await (await POST(request('?prove=1'))).json()).toEqual({ login, command: 'scripts/setup --claude-login', proof: 'refused' });
    expect(h.checkAgentLogin).toHaveBeenCalledOnce();
  });
  it('gives the command that scripts/setup wrote for this install, and Claude Code\u2019s own without Docker', async () => {
    vi.stubEnv('MADISON_LOGIN_COMMAND', 'npx @zernio/madison claude-login');
    h.readAgentState.mockResolvedValue({ login, model: { runtime: 'claude', needed: true } });
    expect((await (await GET(request())).json()).command).toBe('npx @zernio/madison claude-login');
    h.readAgentState.mockResolvedValue({ login: { ...login, setup: 'computer' }, model: { runtime: 'claude', needed: true } });
    expect((await (await GET(request())).json()).command).toBe('claude auth login');
    vi.unstubAllEnvs();
  });
  it('asks for no Claude sign-in on a Codex install, which runs nothing on Claude', async () => {
    h.readAgentState.mockResolvedValue({ login, model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' } });
    expect(await (await GET(request())).json()).toEqual({ login: null, command: null });
    h.readAgentState.mockResolvedValue({ login, model: { runtime: 'gemini', needed: true, signedIn: false, how: null } });
    expect(await (await GET(request())).json()).toEqual({ login: null, command: null });
  });
  it('gives the login of Claude on a Codex install to the card of a chat that stays on Claude', async () => {
    h.readAgentState.mockResolvedValue({ login, model: { runtime: 'codex', needed: false, signedIn: true, how: 'chatgpt' } });
    expect(await (await GET(request('?of=claude'))).json()).toEqual({ login, command: 'scripts/setup --claude-login' });
  });
  it('needs no Claude sign-in in the cloud, which has no agent service to ask', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const response = await GET(request());
    vi.unstubAllEnvs();
    expect([response.status, await response.json()]).toEqual([200, { login: null, command: null }]);
    expect(h.readAgentState).not.toHaveBeenCalled();
  });
  it('asks the agent service nothing for a caller who is signed out', async () => {
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Sign in first' }));
    expect((await GET(request())).status).toBe(401);
    expect((await POST(request())).status).toBe(401);
    expect(h.readAgentState).not.toHaveBeenCalled();
    expect(h.checkAgentLogin).not.toHaveBeenCalled();
  });
});
