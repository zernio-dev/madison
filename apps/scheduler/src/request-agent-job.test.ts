import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MadisonDb } from '@madison/core/madison/types';
import { agentEndpoint, requestAgentJob, type JobRequest } from './request-agent-job';

const h = vi.hoisted(() => ({ insertJob: vi.fn(), markJobNotAccepted: vi.fn() }));
vi.mock('@madison/core/madison/repositories/agent-jobs.repository', () => ({
  insertJob: h.insertJob,
  markJobNotAccepted: h.markJobNotAccepted,
}));

const NOW = new Date('2026-10-16T10:07:00Z');
const SWEEP_ID = '65f0000000000000000000ab';
const db = { fake: true } as unknown as MadisonDb;
const agent = { baseUrl: 'https://agent.test/', token: 'token' };
const logger = { info: vi.fn(), warn: vi.fn() };
const fetchMock = vi.fn<typeof fetch>();
const request: JobRequest = {
  kind: 'hourly-triage',
  params: { sweepId: SWEEP_ID },
  sweepId: SWEEP_ID,
  reason: 'opened',
  candidates: [{ findingId: 'f1', severity: 'warn', evidence: { ratio: 1.8 }, why: 'opened' }],
};
const ask = (overrides: Partial<Parameters<typeof requestAgentJob>[0]> = {}) =>
  requestAgentJob({ db, agent, request, workspaceId: 'zernio', customerId: 'c', now: NOW, logger, ...overrides });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('agentEndpoint', () => {
  it('is off unless both the URL and the token secrets are set', () => {
    expect(agentEndpoint({})).toBeNull();
    expect(agentEndpoint({ MADISON_AGENT_TOKEN: 'token' })).toBeNull();
    expect(agentEndpoint({ MADISON_AGENT_URL: 'https://agent.test' })).toBeNull();
    expect(agentEndpoint({ MADISON_AGENT_URL: 'https://agent.test', MADISON_AGENT_TOKEN: 'token' })).toMatchObject({
      baseUrl: 'https://agent.test',
      token: 'token',
    });
  });
});

describe('requestAgentJob', () => {
  it('records the job with its reason and candidates, then posts it under the same fresh 24-hex id with only the params', async () => {
    fetchMock.mockResolvedValue(Response.json({ job: {} }, { status: 202 }));
    await ask();
    expect(h.insertJob).toHaveBeenCalledWith(db, {
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
      workspaceId: 'zernio',
      customerId: 'c',
      kind: 'hourly-triage',
      sweepId: SWEEP_ID,
      params: { sweepId: SWEEP_ID },
      reason: 'opened',
      candidates: request.candidates,
      requestedAt: NOW,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://agent.test/jobs');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ Authorization: 'Bearer token', 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      id: h.insertJob.mock.calls[0][1].id,
      kind: 'hourly-triage',
      params: { sweepId: SWEEP_ID },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(h.insertJob.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
    expect(h.markJobNotAccepted).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Agent job requested',
      expect.objectContaining({ kind: 'hourly-triage', reason: 'opened', candidates: 1 }),
    );
  });
  it('names the callback app when the endpoint has one, so the job writes back to that app', async () => {
    fetchMock.mockResolvedValue(Response.json({ job: {} }, { status: 202 }));
    await ask({
      agent: agentEndpoint({
        MADISON_AGENT_URL: 'https://agent.test/',
        MADISON_AGENT_TOKEN: 'token',
        MADISON_AGENT_CALLBACK_APP: 'madison',
      })!,
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      id: h.insertJob.mock.calls[0][1].id,
      kind: 'hourly-triage',
      params: { sweepId: SWEEP_ID },
      app: 'madison',
    });
  });
  it("sends the endpoint's extra headers, for a proxy in front of the agent", async () => {
    fetchMock.mockResolvedValue(Response.json({}, { status: 202 }));
    await ask({
      agent: agentEndpoint({
        MADISON_AGENT_URL: 'https://agent.test/',
        MADISON_AGENT_TOKEN: 'token',
        MADISON_AGENT_HEADERS: '{"X-Proxy-Secret":"shh"}',
      })!,
    });
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer token', 'X-Proxy-Secret': 'shh' });
  });
  it('closes the job as not accepted, with a warning, when the agent is unreachable or refuses', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    await expect(ask()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('Agent job request failed', expect.objectContaining({ sweepId: SWEEP_ID }));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^error [A-Z0-9]{8} job .+ECONNREFUSED/));
    expect(h.markJobNotAccepted).toHaveBeenCalledWith(db, {
      workspaceId: 'zernio',
      jobId: h.insertJob.mock.calls[0][1].id,
      now: expect.any(Date),
      error: expect.stringMatching(/^The app could not reach the agent, so the job never ran\. \(Error ID: [A-Z0-9]{8}\)$/),
    });
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'busy', message: 'busy' } }, { status: 503 }));
    await expect(ask()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('Agent job not accepted', expect.objectContaining({ status: 503 }));
    expect(h.markJobNotAccepted).toHaveBeenLastCalledWith(db, {
      workspaceId: 'zernio',
      jobId: h.insertJob.mock.calls[1][1].id,
      now: expect.any(Date),
      error: expect.stringMatching(/^The agent did not take the job, .+ \(Error ID: [A-Z0-9]{8}\)$/),
    });
    expect(h.markJobNotAccepted).toHaveBeenCalledTimes(2);
  });
  it('names the missing setting in the log, not to the person, when a proxy in front of the agent refuses the job', async () => {
    fetchMock.mockResolvedValue(new Response('<html>Forbidden</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }));
    await ask();
    const { error } = h.markJobNotAccepted.mock.calls[0][1];
    expect(error).toMatch(/^The app could not reach the agent, so the job never ran\. \(Error ID: [A-Z0-9]{8}\)$/);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('MADISON_AGENT_HEADERS is not set'));
    // The id that the person sees is the one in the log.
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(error.slice(-9, -1)));
  });
});
