import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  readHourlyTriageInput: vi.fn(),
  readReportSnapshotInput: vi.fn(),
  readKeywordAuditInput: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn, info: vi.fn(), error: vi.fn() } }));
vi.mock('@madison/core/madison', async () => {
  const contract = await vi.importActual<typeof import('@madison/core/madison/jobs/contract')>('@madison/core/madison/jobs/contract');
  const fit = await vi.importActual<typeof import('@madison/core/madison/jobs/fit-input')>('@madison/core/madison/jobs/fit-input');
  return {
    readHourlyTriageInput: h.readHourlyTriageInput,
    readReportSnapshotInput: h.readReportSnapshotInput,
    readKeywordAuditInput: h.readKeywordAuditInput,
    agentJobKindSchema: contract.agentJobKindSchema,
    jobParamsSchemas: contract.jobParamsSchemas,
    JOB_INPUT_MAX_CHARS: contract.JOB_INPUT_MAX_CHARS,
    fitJobInput: fit.fitJobInput,
  };
});

import { GET } from '../route';

const JOB_ID = '65f0000000000000000000ab';
const SWEEP_ID = '65f0000000000000000000cd';
const FINDING_ID = '65f0000000000000000000ef';
const get = (kind: string, query: string, authorization = 'Bearer callback-token') =>
  GET(new NextRequest(`https://madison.test/api/internal/madison/jobs/${kind}/input${query}`, { headers: { authorization } }), {
    params: Promise.resolve({ kind }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', 'callback-token');
  h.readHourlyTriageInput.mockResolvedValue({ findings: [{ id: FINDING_ID }] });
  h.readReportSnapshotInput.mockResolvedValue({ date: '2026-10-16' });
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /api/internal/madison/jobs/:kind/input', () => {
  it('401s a wrong bearer without reading anything', async () => {
    expect((await get('hourly-triage', `?jobId=${JOB_ID}&findingIds=${FINDING_ID}`, 'Bearer nope')).status).toBe(401);
    expect(h.readHourlyTriageInput).not.toHaveBeenCalled();
  });
  it('answers the input of a requested review: the job and its findings', async () => {
    const response = await get('hourly-triage', `?jobId=${JOB_ID}&findingIds=${FINDING_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ findings: [{ id: FINDING_ID }] });
    expect(h.readHourlyTriageInput).toHaveBeenCalledWith({ jobId: JOB_ID, findingIds: [FINDING_ID] });
  });
  it('reads the daily and weekly inputs from their own params', async () => {
    await get('daily-review', `?jobId=${JOB_ID}&date=2026-10-16`);
    expect(h.readReportSnapshotInput).toHaveBeenCalledWith({ kind: 'daily', jobId: JOB_ID, date: '2026-10-16' });
    await get('weekly-review', `?jobId=${JOB_ID}&weekEnding=2026-10-18`);
    expect(h.readReportSnapshotInput).toHaveBeenLastCalledWith({
      kind: 'weekly',
      jobId: JOB_ID,
      date: '2026-10-18',
      customerId: undefined,
    });
  });
  it('400s an unknown kind, a missing or malformed job id, and malformed params', async () => {
    expect((await get('sweep-review', `?jobId=${JOB_ID}&sweepId=${SWEEP_ID}`)).status).toBe(400);
    expect((await get('hourly-triage', `?sweepId=${SWEEP_ID}`)).status).toBe(400);
    expect((await get('hourly-triage', `?jobId=latest&sweepId=${SWEEP_ID}`)).status).toBe(400);
    expect((await get('hourly-triage', `?jobId=${JOB_ID}&findingIds=latest`)).status).toBe(400);
    expect((await get('daily-review', `?jobId=${JOB_ID}&date=yesterday`)).status).toBe(400);
    expect(h.readHourlyTriageInput).not.toHaveBeenCalled();
    expect(h.readReportSnapshotInput).not.toHaveBeenCalled();
  });
  it("404s a job or sweep Madison's database does not have", async () => {
    h.readHourlyTriageInput.mockResolvedValue(null);
    expect((await get('hourly-triage', `?jobId=${JOB_ID}&sweepId=${SWEEP_ID}`)).status).toBe(404);
  });
  it("trims an input over the kind's cap and logs what went", async () => {
    h.readHourlyTriageInput.mockResolvedValue({ findings: Array.from({ length: 200 }, (_, id) => ({ id, detail: 'x'.repeat(2_000) })) });
    const body = await (await get('hourly-triage', `?jobId=${JOB_ID}&sweepId=${SWEEP_ID}`)).json();
    expect(body.findings.length).toBeLessThan(200);
    expect(h.warn).toHaveBeenCalledWith(
      '[internal/madison/job-input] trimmed',
      expect.objectContaining({ kind: 'hourly-triage', jobId: JOB_ID }),
    );
  });
});

describe('GET /api/internal/madison/jobs/proposals/input', () => {
  it('is a 400 on every install: the proposals job is gone, and the other kinds still answer', async () => {
    expect((await get('proposals', `?jobId=${JOB_ID}&date=2026-10-16`)).status).toBe(400);
    vi.stubEnv('MADISON_AUTH', 'local');
    expect((await get('proposals', `?jobId=${JOB_ID}&date=2026-10-16`)).status).toBe(400);
    expect((await get('daily-review', `?jobId=${JOB_ID}&date=2026-10-16`)).status).toBe(200);
  });
});
