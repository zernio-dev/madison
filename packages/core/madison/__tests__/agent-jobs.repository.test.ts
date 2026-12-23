import { beforeEach, describe, expect, it } from 'vitest';
import {
  claimJob,
  findJob,
  findLastFailedJob,
  findLatestSweepJob,
  finishJob,
  hadHourlyReview,
  insertJob,
  listAskedJobs,
  listJobCosts,
  listJobsBySweeps,
  listRecentJobs,
  listReviewJobs,
  markJobNotAccepted,
  pruneJobs,
} from '../repositories/agent-jobs.repository';
import { fakeDb, normalize, type Statement } from './fake-db';

const NOW = new Date('2026-10-16T10:07:00Z');
const JOB_ID = '65f0000000000000000000ab';
let statements: Statement[];
const sqlOf = (index = 0) => normalize(statements[index].text);

beforeEach(() => {
  statements = [];
});

describe('agent jobs', () => {
  it('insertJob records the request before agentd answers', async () => {
    await insertJob(fakeDb({ statements }), {
      workspaceId: 'w',
      id: JOB_ID,
      customerId: 'c',
      kind: 'hourly-triage',
      sweepId: 's1',
      params: { sweepId: 's1' },
      reason: 'opened',
      candidates: [],
      requestedAt: NOW,
    });
    expect(sqlOf()).toContain('insert into "madison_agent_jobs"');
    expect(statements[0].values).toEqual(expect.arrayContaining(['w', JOB_ID, 'hourly-triage', 'opened', 'requested', NOW.toISOString()]));
  });
  it('hadHourlyReview looks at all time for one review that a sweep asked for and that started', async () => {
    expect(await hadHourlyReview(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c' })).toBe(false);
    expect(sqlOf()).not.toContain('requested_at');
    expect(sqlOf()).toContain('"madison_agent_jobs"."reason" <> $4 and "madison_agent_jobs"."status" <> $5) limit $6');
    expect(statements[0].values).toEqual(['w', 'c', 'hourly-triage', 'requested', 'not-accepted', 1]);
    expect(await hadHourlyReview(fakeDb({ statements, rows: [[[JOB_ID]]] }), { workspaceId: 'w', customerId: 'c' })).toBe(true);
  });
  it('listAskedJobs reads a page of the open jobs that people asked for, and the next one after the last', async () => {
    const after = { id: JOB_ID, customerId: 'c', kind: 'hourly-triage' as const, params: {}, requestedAt: NOW };
    await listAskedJobs(fakeDb({ statements }), { workspaceId: 'w', since: NOW, before: NOW, after, limit: 50 });
    expect(sqlOf()).toMatch(/^select "id", "customer_id", "kind", "params", "requested_at" from "madison_agent_jobs"/);
    expect(sqlOf()).toContain('"madison_agent_jobs"."requested_at" >= $4 and "madison_agent_jobs"."requested_at" < $5');
    expect(sqlOf()).toContain(
      '("madison_agent_jobs"."requested_at" > $6 or ("madison_agent_jobs"."requested_at" = $7 and "madison_agent_jobs"."id" > $8))',
    );
    expect(sqlOf()).toContain('order by "madison_agent_jobs"."requested_at" asc, "madison_agent_jobs"."id" asc limit $9');
    expect(statements[0].values.slice(0, 3)).toEqual(['w', 'requested', 'requested']);
  });
  it('markJobNotAccepted closes a job agentd refused, only while it is still requested', async () => {
    await markJobNotAccepted(fakeDb({ statements }), {
      workspaceId: 'w',
      jobId: JOB_ID,
      now: NOW,
      error: 'madison-agentd refused the job (HTTP 503)',
    });
    expect(sqlOf()).toContain('update "madison_agent_jobs" set "status" = $1, "finished_at" = $2, "outcome" = $3');
    expect(sqlOf()).toContain(
      'where ("madison_agent_jobs"."workspace_id" = $5 and "madison_agent_jobs"."id" = $6 and "madison_agent_jobs"."status" = $7)',
    );
    expect(statements[0].values).toEqual([
      'not-accepted',
      NOW.toISOString(),
      '{"stored":0,"items":0,"skipped":0,"error":"madison-agentd refused the job (HTTP 503)"}',
      expect.any(String),
      'w',
      JOB_ID,
      'requested',
    ]);
  });
  it('finishJob stores how the job ended and what was kept of its result', async () => {
    await finishJob(fakeDb({ statements }), {
      workspaceId: 'w',
      jobId: JOB_ID,
      status: 'succeeded',
      costUsd: 0.04,
      finishedAt: NOW,
      outcome: { stored: 2, items: 1, skipped: 0 },
    });
    expect(sqlOf()).toContain('"status" = $1, "cost_usd" = $2, "finished_at" = $3, "outcome" = $4');
    expect(sqlOf()).toContain('returning');
    expect(statements[0].values.slice(0, 4)).toEqual(['succeeded', 0.04, NOW.toISOString(), '{"stored":2,"items":1,"skipped":0}']);
  });
  it('claimJob closes the job only while it is still open, and says whether it did', async () => {
    expect(await claimJob(fakeDb({ statements, rows: [[[JOB_ID]]] }), { workspaceId: 'w', jobId: JOB_ID, status: 'succeeded' })).toBe(true);
    expect(sqlOf()).toContain('update "madison_agent_jobs" set "status" = $1');
    expect(sqlOf()).toContain(
      'where ("madison_agent_jobs"."workspace_id" = $3 and "madison_agent_jobs"."id" = $4 and "madison_agent_jobs"."status" in ($5, $6)) returning "id"',
    );
    expect(statements[0].values).toEqual(['succeeded', expect.any(String), 'w', JOB_ID, 'requested', 'not-accepted']);
    expect(await claimJob(fakeDb({ statements }), { workspaceId: 'w', jobId: JOB_ID, status: 'failed' })).toBe(false);
  });
  it('listRecentJobs reads the newest first since a date', async () => {
    await listRecentJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', since: NOW, limit: 50 });
    expect(sqlOf()).toContain(
      '("madison_agent_jobs"."workspace_id" = $1 and "madison_agent_jobs"."customer_id" = $2 and "madison_agent_jobs"."requested_at" >= $3) order by "madison_agent_jobs"."requested_at" desc, "madison_agent_jobs"."id" desc limit $4',
    );
  });
  it('listRecentJobs can narrow to one kind', async () => {
    await listRecentJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', since: NOW, limit: 30, kind: 'hourly-triage' });
    expect(sqlOf()).toContain('"madison_agent_jobs"."requested_at" >= $3 and "madison_agent_jobs"."kind" = $4) order by');
    expect(statements[0].values).toEqual(['w', 'c', NOW.toISOString(), 'hourly-triage', 30]);
  });
  it('listReviewJobs reads the reviews staff asked for since a date, newest first', async () => {
    await listReviewJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', since: NOW });
    expect(sqlOf()).toContain(
      '"madison_agent_jobs"."requested_at" >= $5) order by "madison_agent_jobs"."requested_at" desc, "madison_agent_jobs"."id" desc',
    );
    expect(statements[0].values).toEqual(['w', 'c', 'hourly-triage', 'requested', NOW.toISOString()]);
  });
  it("findJob reads the customer's job by id, null when there is none", async () => {
    expect(await findJob(fakeDb({ statements }), { workspaceId: 'w', jobId: JOB_ID, customerId: 'c' })).toBeNull();
    expect(sqlOf()).toContain(
      'where ("madison_agent_jobs"."workspace_id" = $1 and "madison_agent_jobs"."id" = $2 and "madison_agent_jobs"."customer_id" = $3) limit $4',
    );
  });
  it('findLastFailedJob takes the newest job that was refused, failed or answered badly', async () => {
    await findLastFailedJob(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', since: NOW });
    expect(sqlOf()).toContain(
      '"madison_agent_jobs"."status" in ($4, $5, $6)) order by "madison_agent_jobs"."requested_at" desc, "madison_agent_jobs"."id" desc limit $7',
    );
    expect(statements[0].values).toEqual(['w', 'c', NOW.toISOString(), 'not-accepted', 'failed', 'invalid-result', 1]);
  });
  it('findLatestSweepJob takes the newest job of a kind that a sweep asked for', async () => {
    expect(await findLatestSweepJob(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', kind: 'daily-review' })).toBeNull();
    expect(sqlOf()).toContain(
      '"madison_agent_jobs"."kind" = $3 and "madison_agent_jobs"."sweep_id" is not null) order by "madison_agent_jobs"."requested_at" desc, "madison_agent_jobs"."id" desc limit $4',
    );
    expect(statements[0].values).toEqual(['w', 'c', 'daily-review', 1]);
  });
  it('listJobsBySweeps reads the jobs the sweeps asked for and nothing for no sweeps', async () => {
    expect(await listJobsBySweeps(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', sweepIds: [] })).toEqual([]);
    expect(statements).toHaveLength(0);
    await listJobsBySweeps(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', sweepIds: ['s1', 's2'] });
    expect(sqlOf()).toContain(
      '("madison_agent_jobs"."workspace_id" = $1 and "madison_agent_jobs"."customer_id" = $2 and "madison_agent_jobs"."sweep_id" in ($3, $4)) order by "madison_agent_jobs"."requested_at" desc',
    );
  });
  it('listJobCosts sums dollars per kind, zero for jobs without a cost yet', async () => {
    const costs = await listJobCosts(
      fakeDb({
        statements,
        rows: [
          [
            ['daily-review', 3, '0.3'],
            ['hourly-triage', 2, null],
          ],
        ],
      }),
      { workspaceId: 'w', customerId: 'c', since: NOW },
    );
    expect(costs).toEqual([
      { kind: 'daily-review', jobs: 3, costUsd: 0.3 },
      { kind: 'hourly-triage', jobs: 2, costUsd: 0 },
    ]);
    expect(sqlOf()).toContain('group by "madison_agent_jobs"."kind"');
  });
  it('pruneJobs deletes requests older than the cutoff and counts them', async () => {
    expect(await pruneJobs(fakeDb({ statements, rows: [[['a'], ['b']]] }), { workspaceId: 'w', customerId: 'c', olderThan: NOW })).toBe(2);
    expect(sqlOf()).toContain(
      'delete from "madison_agent_jobs" where ("madison_agent_jobs"."workspace_id" = $1 and "madison_agent_jobs"."customer_id" = $2 and "madison_agent_jobs"."requested_at" < $3) returning "id"',
    );
  });
});
