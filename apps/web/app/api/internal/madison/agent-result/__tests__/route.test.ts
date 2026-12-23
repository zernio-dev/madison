import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ applyAgentJobResult: vi.fn() }));
vi.mock('@madison/core/madison', () => ({ applyAgentJobResult: h.applyAgentJobResult }));

import { POST } from '../route';

const JOB_ID = '65f0000000000000000000ab';
const post = (body: unknown, authorization = 'Bearer callback-token') =>
  POST(
    new NextRequest('https://madison.test/api/internal/madison/agent-result', {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', 'callback-token');
  h.applyAgentJobResult.mockResolvedValue({ applied: true, kind: 'hourly-triage', stored: 2, confirmed: 0, items: 1, notes: 0 });
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/internal/madison/agent-result', () => {
  it('401s a wrong or missing bearer, and every bearer while the secret is unset, without reading the job', async () => {
    expect((await post({ jobId: JOB_ID }, 'Bearer nope')).status).toBe(401);
    vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', '');
    expect((await post({ jobId: JOB_ID }, 'Bearer ')).status).toBe(401);
    expect(h.applyAgentJobResult).not.toHaveBeenCalled();
  });
  it('400s a body without a 24-hex jobId', async () => {
    expect((await post({ jobId: 'hourly-triage' })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect(h.applyAgentJobResult).not.toHaveBeenCalled();
  });
  it('applies the job by its id alone, whatever else the body claims', async () => {
    const response = await post({ jobId: JOB_ID, result: { summary: 'forged' }, sweepId: 'forged' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: true, kind: 'hourly-triage', stored: 2, confirmed: 0, items: 1, notes: 0 });
    expect(h.applyAgentJobResult).toHaveBeenCalledWith({ jobId: JOB_ID });
  });
  it('answers 200 with the reason when nothing was applied, so the agent does not retry', async () => {
    h.applyAgentJobResult.mockResolvedValue({ applied: false, reason: 'unknown-job' });
    const response = await post({ jobId: JOB_ID });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: false, reason: 'unknown-job' });
  });
});
