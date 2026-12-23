import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  findFeedItem: vi.fn(),
  findFindingsByIds: vi.fn(),
  listReviewJobs: vi.fn(),
  insertJob: vi.fn(),
  execute: vi.fn(),
  sendAgentJob: vi.fn(),
  requireSignedInAgent: vi.fn(),
  requireModel: vi.fn(),
}));
vi.mock('@madison/core/db', () => {
  const db = { fake: true, execute: h.execute, transaction: async (run: (tx: unknown) => unknown) => run(db) };
  return { getDb: () => db };
});
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('../repositories/feed-items.repository', () => ({ findFeedItem: h.findFeedItem }));
vi.mock('../repositories/findings.repository', () => ({ findFindingsByIds: h.findFindingsByIds }));
vi.mock('../repositories/agent-jobs.repository', () => ({ listReviewJobs: h.listReviewJobs, insertJob: h.insertJob }));
vi.mock('../jobs/send-job', () => ({ sendAgentJob: h.sendAgentJob }));
vi.mock('../services/require-model', () => ({ requireModel: h.requireModel }));
vi.mock('../services/agent-client', () => ({ requireSignedInAgent: h.requireSignedInAgent }));

import { parseCompanyConfig } from '../company-schema';
import { requestReview, requestSignalReview } from '../services/request-review';
import { runInWorkspaceContext } from '../workspace-context-store';

const NOW = new Date('2026-10-14T10:00:00Z');
const CUSTOMER = '1234567890';
const ITEM_ID = '65f0000000000000000000a1';
const FINDING_ID = '65f0000000000000000000ef';
const OTHER_FINDING_ID = '65f00000000000000000ffff';
const JOB_ID = '65f0000000000000000000ab';
const AGENT = { baseUrl: 'https://agent.test', token: 'token' };
const alert = { id: ITEM_ID, kind: 'alert', findingIds: [FINDING_ID, OTHER_FINDING_ID], publishedAt: new Date('2026-10-14T08:00:00Z') };
const finding = (id: string, overrides: object = {}) => ({
  id,
  customerId: CUSTOMER,
  severity: 'warn',
  evidence: { ratio: 1.8 },
  ...overrides,
});
const runningJob = (overrides: object = {}) => ({
  id: 'j1',
  status: 'requested',
  params: { findingIds: FINDING_ID },
  requestedAt: new Date('2026-10-14T09:50:00Z'),
  ...overrides,
});
const rejection = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: ApiError) => error,
  );

beforeEach(() => {
  vi.resetAllMocks();
  h.findFeedItem.mockResolvedValue(alert);
  h.findFindingsByIds.mockResolvedValue([finding(FINDING_ID), finding(OTHER_FINDING_ID, { severity: 'critical' })]);
  h.listReviewJobs.mockResolvedValue([]);
  h.requireSignedInAgent.mockResolvedValue(AGENT);
  h.sendAgentJob.mockResolvedValue({ jobId: JOB_ID, error: null });
});

describe('requestReview', () => {
  it("asks for an hourly-triage job on exactly the alert's findings, reason requested, and answers its id", async () => {
    expect(await requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW })).toEqual({ jobId: JOB_ID });
    expect(h.sendAgentJob).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: AGENT,
        customerId: CUSTOMER,
        now: NOW,
        request: {
          kind: 'hourly-triage',
          params: { findingIds: `${FINDING_ID},${OTHER_FINDING_ID}` },
          sweepId: null,
          reason: 'requested',
          candidates: [
            { findingId: FINDING_ID, severity: 'warn', evidence: { ratio: 1.8 }, why: 'requested' },
            { findingId: OTHER_FINDING_ID, severity: 'critical', evidence: { ratio: 1.8 }, why: 'requested' },
          ],
        },
      }),
    );
  });
  it('writes and sends nothing with no model', async () => {
    const none = new Error('Madison needs a model first.');
    h.requireModel.mockRejectedValueOnce(none);
    await expect(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW })).rejects.toBe(none);
    expect(h.requireModel).toHaveBeenCalledWith({ workspaceId: 'zernio' });
    expect(h.sendAgentJob).not.toHaveBeenCalled();
    expect(h.insertJob).not.toHaveBeenCalled();
  });
  it('in the cloud, writes the row only: the scheduler starts the job, and no agent service is asked', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    try {
      const company = parseCompanyConfig({
        raw: {
          workspace: { id: 'acme' },
          accounts: [
            {
              platform: 'google',
              customerId: CUSTOMER,
              socialAccountId: 'a'.repeat(24),
              profileId: 'b'.repeat(24),
              currency: 'EUR',
              timeZone: 'UTC',
            },
          ],
        },
        source: 'test',
      });
      const { jobId } = await runInWorkspaceContext({ workspaceId: 'acme', company, zernioKey: null }, () =>
        requestReview({ workspaceId: 'acme', itemId: ITEM_ID, now: NOW }),
      );
      // Under the lock, and a review that waits since yesterday still counts as running: the scheduler or its Workflow closes its row.
      expect(h.execute).toHaveBeenCalledTimes(1);
      h.listReviewJobs.mockResolvedValue([runningJob({ requestedAt: new Date('2026-10-13T11:00:00Z') })]);
      const again = runInWorkspaceContext({ workspaceId: 'acme', company, zernioKey: null }, () =>
        requestReview({ workspaceId: 'acme', itemId: ITEM_ID, now: NOW }),
      );
      expect((await rejection(again)).status).toBe(409);
      expect(h.insertJob).toHaveBeenCalledTimes(1);
      expect(h.insertJob).toHaveBeenCalledWith(
        expect.objectContaining({ fake: true }),
        expect.objectContaining({
          id: jobId,
          workspaceId: 'acme',
          customerId: CUSTOMER,
          kind: 'hourly-triage',
          params: { findingIds: `${FINDING_ID},${OTHER_FINDING_ID}` },
          reason: 'requested',
          sweepId: null,
          requestedAt: NOW,
        }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(h.requireSignedInAgent).not.toHaveBeenCalled();
    expect(h.sendAgentJob).not.toHaveBeenCalled();
  });
  it('404s an item that is missing or is not an alert', async () => {
    h.findFeedItem.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect((await rejection(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW }))).status).toBe(404);
    h.findFeedItem.mockResolvedValueOnce({ ...alert, kind: 'brief' });
    expect((await rejection(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW }))).status).toBe(404);
    expect(h.sendAgentJob).not.toHaveBeenCalled();
  });
  it('409s while a review of any of its findings is running', async () => {
    h.listReviewJobs.mockResolvedValue([runningJob()]);
    expect((await rejection(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW }))).status).toBe(409);
    expect(h.sendAgentJob).not.toHaveBeenCalled();
  });
  it('does not count a review that finished, was never answered for too long, or is about other findings', async () => {
    h.listReviewJobs.mockResolvedValue([
      runningJob({ status: 'succeeded' }),
      runningJob({ requestedAt: new Date('2026-10-14T08:00:00Z') }),
      runningJob({ params: { findingIds: '65f00000000000000000aaaa' } }),
    ]);
    expect(await requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW })).toEqual({ jobId: JOB_ID });
  });
  it('409s an alert whose findings are gone, and ignores findings of another customer', async () => {
    h.findFindingsByIds.mockResolvedValue([finding(FINDING_ID, { customerId: 'other' })]);
    expect((await rejection(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW }))).status).toBe(409);
  });
  it('502s with the reason when madison-agentd does not take the job', async () => {
    h.sendAgentJob.mockResolvedValue({ jobId: JOB_ID, error: 'The agent did not take the job, so it never ran. (Error ID: ABCD2345)' });
    const error = await rejection(requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW }));
    expect(error.status).toBe(502);
    expect(error.message).toContain('(Error ID: ABCD2345)');
  });
});

describe('reviews of a Meta alert or signal', () => {
  const META = 'act_1234567890';
  it("asks for one job on the Meta account carrying only the Meta alert's findings", async () => {
    h.findFeedItem.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) => (customerId === META ? alert : null));
    h.findFindingsByIds.mockResolvedValue([finding(FINDING_ID, { customerId: META }), finding(OTHER_FINDING_ID)]);
    await requestReview({ workspaceId: 'zernio', itemId: ITEM_ID, now: NOW });
    expect(h.sendAgentJob).toHaveBeenCalledTimes(1);
    expect(h.sendAgentJob).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: META, request: expect.objectContaining({ params: { findingIds: FINDING_ID } }) }),
    );
  });
  it('reviews a Meta signal on the Meta account, and 404s a finding of an account Madison does not watch', async () => {
    h.findFindingsByIds.mockResolvedValue([finding(FINDING_ID, { customerId: META })]);
    await requestSignalReview({ workspaceId: 'zernio', findingId: FINDING_ID, now: NOW });
    expect(h.sendAgentJob).toHaveBeenCalledWith(expect.objectContaining({ customerId: META }));
    h.findFindingsByIds.mockResolvedValue([finding(FINDING_ID, { customerId: 'other' })]);
    expect((await rejection(requestSignalReview({ workspaceId: 'zernio', findingId: FINDING_ID, now: NOW }))).status).toBe(404);
  });
});
