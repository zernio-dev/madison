import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  getAgentJob: vi.fn(),
  claimJob: vi.fn(),
  transaction: vi.fn(),
  findJob: vi.fn(),
  finishJob: vi.fn(),
  applyAuditReview: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
}));
// The database and its transaction are one object, so every repository call names it; h.transaction runs the callback.
const fakeDb = vi.hoisted(() => {
  const db = { fake: true, transaction: (run: (tx: unknown) => Promise<unknown>) => h.transaction(run) };
  return db;
});
vi.mock('@madison/core/db', () => ({ getDb: () => fakeDb }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: h.warn, info: h.info } }));
vi.mock('../services/agent-client', () => ({
  getAgentJob: h.getAgentJob,
  requireSignedInAgent: () => ({ url: 'http://agent', token: 't' }),
}));
vi.mock('../repositories/agent-jobs.repository', () => ({ findJob: h.findJob, finishJob: h.finishJob, claimJob: h.claimJob }));
vi.mock('../repositories/keyword-audits.repository', () => ({ applyAuditReview: h.applyAuditReview }));
vi.mock('../repositories/campaign-notes.repository', () => ({ upsertMadisonNote: vi.fn() }));

import type { AgentJob } from '../jobs/contract';
import { applyAgentJobOutcome } from '../services/apply-agent-job-result';

const NOW = new Date('2026-10-29T06:30:00Z');
const DB = fakeDb;
const CUSTOMER = '1234567890';
const JOB_ID = '65f0000000000000000000ab';
const OTHER = '65f0000000000000000000d2';
const AUDIT_ID = '65f0000000000000000000a1';
const ITEM_ID = '65f0000000000000000000c1';

const jobRow = (overrides: Record<string, unknown> = {}) => ({
  id: JOB_ID,
  workspaceId: 'zernio',
  customerId: CUSTOMER,
  kind: 'keyword-audit',
  sweepId: null,
  params: { auditId: AUDIT_ID },
  reason: 'scheduled',
  status: 'requested',
  costUsd: null,
  candidates: [],
  requestedAt: NOW,
  finishedAt: null,
  outcome: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const auditResult = (items: unknown[] = []) => ({ summary: 's', lostAmount: null, items, proposals: [], notes: [] });
const agentJob = (result: Record<string, unknown>): AgentJob => ({
  id: JOB_ID,
  kind: 'keyword-audit',
  params: { auditId: AUDIT_ID },
  status: 'succeeded',
  error: null,
  costUsd: 0.3,
  finishedAt: '2026-10-29T06:40:00.000Z',
  result,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.claimJob.mockResolvedValue(true);
  h.transaction.mockImplementation((run: (tx: unknown) => Promise<unknown>) => run(DB));
  h.findJob.mockResolvedValue(jobRow());
  h.applyAuditReview.mockResolvedValue({ updated: 1, skipped: 0 });
});

describe('applyAgentJobOutcome', () => {
  it('stores a finished job that the caller holds, without asking madison-agentd, from its workspace only', async () => {
    const item = { itemId: ITEM_ID, verdict: 'fine', reason: 'Converts.', lostAmount: null, action: null };
    const outcome = await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: agentJob(auditResult([item])), workspaceId: 'zernio', now: NOW });
    expect(outcome).toEqual({ applied: true, kind: 'keyword-audit', stored: 1, confirmed: 0, items: 0, notes: 0 });
    expect(h.getAgentJob).not.toHaveBeenCalled();
    expect(h.findJob).toHaveBeenCalledWith(DB, expect.objectContaining({ workspaceId: 'zernio', jobId: JOB_ID }));
    expect(h.findJob.mock.calls.every(([, query]) => query.workspaceId === 'zernio')).toBe(true);
    expect(h.applyAuditReview).toHaveBeenCalledWith(DB, expect.objectContaining({ workspaceId: 'zernio', auditId: AUDIT_ID }));
  });

  it('refuses a job that does not parse, names another job, or is of another kind than its row', async () => {
    const job = agentJob(auditResult());
    const refused = { applied: false, reason: 'invalid-job' };
    expect(await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: { ...job, costUsd: 'x' } as never, now: NOW })).toEqual(refused);
    expect(await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: { ...job, id: OTHER }, now: NOW })).toEqual(refused);
    const triage = { ...job, kind: 'hourly-triage', result: { summary: 's', findings: [], feedItems: [], notes: [] } };
    expect(await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: triage, now: NOW })).toEqual(refused);
    expect(h.claimJob).not.toHaveBeenCalled();
  });

  it('refuses a job of the removed proposals kind, and writes nothing', async () => {
    const proposals = { ...agentJob({ summary: 's', proposals: [], skipped: [] }), kind: 'proposals', params: { date: '2026-10-29' } };
    h.findJob.mockResolvedValue(jobRow({ kind: 'proposals', params: { date: '2026-10-29' } }));
    expect(await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: proposals as never, now: NOW })).toEqual({
      applied: false,
      reason: 'unknown-kind',
    });
    expect(h.claimJob).not.toHaveBeenCalled();
  });

  it('looks in the named workspace only, and a finishedAt that is not a date is stored as now', async () => {
    const job = agentJob(auditResult());
    await expect(applyAgentJobOutcome({ jobId: JOB_ID, agentJob: job, workspaceId: 'elsewhere', now: NOW })).rejects.toThrow(
      /no workspace/,
    );
    expect(h.findJob).not.toHaveBeenCalled();
    await applyAgentJobOutcome({ jobId: JOB_ID, agentJob: { ...job, finishedAt: 'soon' }, workspaceId: 'zernio', now: NOW });
    expect(h.finishJob).toHaveBeenCalledWith(DB, expect.objectContaining({ finishedAt: NOW }));
  });
});
