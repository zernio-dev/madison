import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What each route does with the accounts. `reads` is the order of the calls: the accounts must be new before anything uses them.
const h = vi.hoisted(() => ({ reads: [] as string[], refreshAccounts: vi.fn(), error: vi.fn(), getSession: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: h.error } }));
vi.mock('@madison/core/madison/config', async (original) => ({ ...(await original<object>()), refreshAccounts: h.refreshAccounts }));
vi.mock('@madison/core/madison', async () => {
  const jobs = await vi.importActual<typeof import('@madison/core/madison/jobs/contract')>('@madison/core/madison/jobs/contract');
  const actions = await vi.importActual<typeof import('@madison/core/madison/agent-actions/contract')>(
    '@madison/core/madison/agent-actions/contract',
  );
  const used = (answer: unknown) => async () => {
    h.reads.push('used');
    return answer;
  };
  return {
    agentJobKindSchema: jobs.agentJobKindSchema,
    jobParamsSchemas: jobs.jobParamsSchemas,
    JOB_INPUT_MAX_CHARS: jobs.JOB_INPUT_MAX_CHARS,
    fitJobInput: ({ input }: { input: unknown }) => input,
    AGENT_ACTION_WRITES: actions.AGENT_ACTION_WRITES,
    agentActionRequestSchema: actions.agentActionRequestSchema,
    logAgentActionRefused: vi.fn(),
    claimAgentApproval: vi.fn(),
    runAgentAction: vi.fn(),
    readHourlyTriageInput: used({ findings: [] }),
    applyAgentJobResult: used({ applied: true }),
    findAgentActionChat: used(null),
  };
});
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}), liveDatabase: (resolve: () => unknown) => resolve() }));
vi.mock('../../auth/config', async (original) => ({ ...(await original<object>()), readAuthConfig: () => ({}) }));
vi.mock('../../auth/madison-auth', () => ({ createMadisonAuth: () => ({ api: { getSession: h.getSession } }) }));

import { POST as ACTION } from '@/app/api/internal/madison/agent-actions/route';
import { POST as RESULT } from '@/app/api/internal/madison/agent-result/route';
import { GET as INPUT } from '@/app/api/internal/madison/jobs/[kind]/input/route';
import { requireStaff, requireStaffApi } from '@/libs/auth';

const ID = '65f0000000000000000000ab';
const request = (path: string, token: string, body?: string) =>
  new NextRequest(`https://madison.test/api/internal/madison/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}` },
    body,
  });

/** Every internal route that works with the ad accounts. */
const ROUTES: Record<string, (token?: string) => Promise<Response>> = {
  'job-input': (token = 'callback-token') =>
    INPUT(request(`jobs/hourly-triage/input?jobId=${ID}&findingIds=${ID}`, token), { params: Promise.resolve({ kind: 'hourly-triage' }) }),
  'agent-result': (token = 'callback-token') => RESULT(request('agent-result', token, JSON.stringify({ jobId: ID }))),
  'agent-actions': (token = 'callback-token') =>
    ACTION(request('agent-actions', token, JSON.stringify({ sessionId: ID, tool: 'list_routines' }))),
};

beforeEach(() => {
  h.reads.length = 0;
  h.error.mockReset();
  h.refreshAccounts.mockReset().mockImplementation(() => {
    h.reads.push('refreshed');
  });
  h.getSession.mockReset().mockImplementation(async () => {
    h.reads.push('used');
    return null;
  });
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', 'callback-token');
});
afterEach(() => vi.unstubAllEnvs());

describe('an ad account chosen while Madison runs', () => {
  it.each(Object.keys(ROUTES))('%s takes it in before the work, with no restart', async (name) => {
    await ROUTES[name]();
    expect(h.reads).toEqual(['refreshed', 'used']);
  });
  it.each(Object.keys(ROUTES))('%s reads no file for a caller with a wrong token', async (name) => {
    expect((await ROUTES[name]('nope')).status).toBe(401);
    expect(h.reads).toEqual([]);
  });
  it.each([
    ['a route', requireStaffApi],
    ['a page', requireStaff],
  ])('%s for a person takes it in too', async (_name, caller) => {
    await caller().catch(() => {});
    expect(h.reads).toEqual(['refreshed', 'used']);
  });
  it('a wrong madison.yaml is logged, and the request goes on', async () => {
    const wrong = new Error('accounts: not a list');
    h.refreshAccounts.mockImplementation(() => {
      throw wrong;
    });
    expect((await ROUTES['agent-result']()).status).toBe(200);
    expect(h.reads).toEqual(['used']);
    expect(h.error).toHaveBeenCalledWith('[settings] the changed madison.yaml is not used', { error: wrong });
  });
});
