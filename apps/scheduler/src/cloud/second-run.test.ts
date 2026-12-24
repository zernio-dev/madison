import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { madisonAgentJobs } from '@madison/core/db/schema/madison-agent-jobs';
import { madisonSecrets } from '@madison/core/db/schema/madison-secrets';
import { insertJob } from '@madison/core/madison/repositories/agent-jobs.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { mayRunAgain } from './second-run';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const at = (minutes: number) => new Date(Date.parse('2026-12-24T06:20:00Z') + minutes * 60_000);
const job = { workspaceId: 'acme', customerId: '111', jobId: 'job000000000000000000001', kind: 'daily-review' as const, params: {} };
const model = { provider: 'gemini', model: null } as const;

const add = (id: string, minutes: number, more: object = {}) =>
  insertJob(db, {
    id,
    workspaceId: 'acme',
    customerId: '111',
    kind: 'daily-review',
    sweepId: null,
    params: {},
    reason: 'scheduled',
    candidates: [],
    requestedAt: at(minutes),
    ...more,
  });
const ask = (accounts = [{ customerId: '111', enabled: true }], now = at(40)) => mayRunAgain(db, { job, model, accounts, now });
const key = (name: string, minutes: number) =>
  db.insert(madisonSecrets).values({ workspaceId: 'acme', name, sealed: 'x', last4: 'abcd', updatedAt: at(minutes) });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_agent_jobs`);
  await pg.execute(sql`delete from madison_secrets`);
  await add(job.jobId, 0);
  await key('gemini-api-key', -60);
});

describe('mayRunAgain', () => {
  it('says yes for a job that still waits, with the same key', async () => {
    // Another kind, another account, and an older one of the kind are not in the way.
    await add('job000000000000000000002', 5, { kind: 'hourly-triage' });
    await add('job000000000000000000003', 5, { customerId: '222' });
    await add('job000000000000000000004', -5);
    expect(await ask()).toBe(true);
  });

  it('says no when the ad account is off or gone', async () => {
    expect(await ask([{ customerId: '111', enabled: false }])).toBe(false);
    expect(await ask([])).toBe(false);
  });

  it('says no when the page says no more that the report comes', async () => {
    expect(await ask(undefined, at(105))).toBe(true);
    expect(await ask(undefined, at(106))).toBe(false);
  });

  it('says no when the job has ended or its row is gone', async () => {
    await db.update(madisonAgentJobs).set({ status: 'succeeded' }).where(eq(madisonAgentJobs.id, job.jobId));
    expect(await ask()).toBe(false);
    await pg.execute(sql`delete from madison_agent_jobs`);
    expect(await ask()).toBe(false);
  });

  it('says no when a newer job of the kind came for the account: there is one report', async () => {
    await add('job000000000000000000002', 5);
    expect(await ask()).toBe(false);
  });

  it('says no when the key was changed or removed after the job was asked for', async () => {
    await db.update(madisonSecrets).set({ updatedAt: at(10) });
    expect(await ask()).toBe(false);
    await pg.execute(sql`delete from madison_secrets`);
    expect(await ask()).toBe(false);
  });
});
