import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import {
  claimRulesSetup,
  findRulesSetup,
  finishRulesSetup,
  holdRulesLonger,
  markMakingRules,
} from '@madison/core/madison/repositories/rules-setup.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

/** The lock of the ad account in `madison_rules_setup`, which the web app and the scheduler share: the SQL itself, on a real Postgres. */
describe.skipIf(!SERVER_URL && !process.env.CI)("the lock of Madison's rules on an ad account", () => {
  const name = `madison_test_${randomUUID().replaceAll('-', '')}`;
  const databaseUrl = () => Object.assign(new URL(SERVER_URL!), { pathname: `/${name}` }).href;
  const query = async ({ url, statement }: { url: string; statement: string }) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(statement)).rows;
    } finally {
      await client.end();
    }
  };
  /** Each call on a connection of its own, as two processes have. */
  const onDb = <T>(work: (db: MadisonDb) => Promise<T>) =>
    withPgDb({ connectionString: databaseUrl(), applicationName: 'madison-test' }, (db) => work(db as unknown as MadisonDb));

  const account = { workspaceId: 'acme', customerId: '1234567890', platform: 'google' as const };
  const at = (minutes: number) => new Date(Date.parse('2026-12-16T10:00:00.000Z') + minutes * 60_000);
  const claim = (trigger: 'choice' | 'retry', minutes: number) =>
    onDb((db) => claimRulesSetup(db, { ...account, trigger, now: at(minutes), holdMs: 15 * 60_000 }));
  const row = () => onDb((db) => findRulesSetup(db, account));

  beforeAll(async () => {
    await query({ url: SERVER_URL!, statement: `CREATE DATABASE ${name}` });
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
  });
  afterAll(async () => {
    await query({ url: SERVER_URL!, statement: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` });
  });
  beforeEach(async () => {
    await query({ url: databaseUrl(), statement: 'delete from madison_rules_setup' });
  });

  it('gives the ad account to one of two runs that start at the same time, and to the other one only when the first is over', async () => {
    const leases = await Promise.all([claim('choice', 0), claim('retry', 0), claim('choice', 0)]);
    const [lease] = leases.filter((one) => one !== null);
    expect(leases.filter((one) => one !== null)).toHaveLength(1);
    expect(await row()).toMatchObject({ state: 'making', lockedUntil: at(15) });
    expect(await claim('choice', 1)).toBeNull();
    await onDb((db) => finishRulesSetup(db, lease!, { made: 3 }));
    expect(await row()).toMatchObject({ state: 'ready', made: 3, lockedUntil: null, failures: 0 });
    expect(await claim('choice', 2)).not.toBeNull();
  });

  it('lets the scheduler try again only when the wait of a failed try is over, with the failures counted', async () => {
    const first = await claim('choice', 0);
    await onDb((db) => finishRulesSetup(db, first!, { problem: 'Zernio is busy', nextTryAt: at(5) }));
    expect(await row()).toMatchObject({ state: 'failed', failures: 1, nextTryAt: at(5), problem: 'Zernio is busy' });
    expect(await claim('retry', 4)).toBeNull();
    const second = await claim('retry', 5);
    expect(second).toMatchObject({ failures: 1 });
    await onDb((db) => finishRulesSetup(db, second!, { problem: 'Zernio is busy', nextTryAt: at(35) }));
    expect(await row()).toMatchObject({ failures: 2, nextTryAt: at(35) });
    // A person who chooses the ad account again starts the waits again.
    expect(await claim('choice', 6)).toMatchObject({ failures: 0 });
  });

  it('never tries again an ad account whose rules are ready, and makes a row for one that has none', async () => {
    const lease = await claim('retry', 0);
    expect(lease).toMatchObject({ failures: 0 });
    await onDb((db) => finishRulesSetup(db, lease!, { made: 0 }));
    expect(await claim('retry', 600)).toBeNull();
  });

  it('never lets the scheduler take a failed try with no next try, where a person must act; a new choice takes it', async () => {
    const lease = await claim('choice', 0);
    await onDb((db) => finishRulesSetup(db, lease!, { problem: 'Run sync-rules', nextTryAt: null }));
    expect(await row()).toMatchObject({ state: 'failed', nextTryAt: null, failures: 1 });
    expect(await claim('retry', 600)).toBeNull();
    expect(await claim('choice', 601)).toMatchObject({ failures: 0 });
  });

  it('marks a try that began to make rules: the mark outlives a failure and a stop, and a try that ends well replaces it', async () => {
    const stopped = await claim('choice', 0);
    expect(await onDb((db) => markMakingRules(db, stopped!))).toBe(true);
    expect(await row()).toMatchObject({ state: 'making', made: -1 });
    const next = await claim('retry', 16);
    await onDb((db) => finishRulesSetup(db, next!, { problem: 'Zernio is busy', nextTryAt: at(21) }));
    expect(await row()).toMatchObject({ state: 'failed', made: -1 });
    const last = await claim('retry', 21);
    await onDb((db) => finishRulesSetup(db, last!, { made: 3 }));
    expect(await row()).toMatchObject({ state: 'ready', made: 3 });
    // The run that stopped holds the row no more: its mark changes nothing.
    expect(await onDb((db) => markMakingRules(db, stopped!))).toBe(false);
    expect(await row()).toMatchObject({ made: 3 });
  });

  it('starts made at 0, keeps the mark and the null of an earlier version, and puts a count back to 0 on a new claim', async () => {
    const first = await claim('choice', 0);
    expect(await row()).toMatchObject({ made: 0 });
    await onDb((db) => finishRulesSetup(db, first!, { made: 3 }));
    await claim('choice', 1);
    expect(await row()).toMatchObject({ state: 'making', made: 0 });
    for (const made of ['null', '-1']) {
      await query({ url: databaseUrl(), statement: `update madison_rules_setup set made = ${made}, locked_until = null` });
      await claim('choice', 2);
      expect(await row()).toMatchObject({ made: made === 'null' ? null : -1 });
    }
  });

  it('lets the cloud retry take a failed try of an earlier version (made null), and marks it when it fails again', async () => {
    const lease = await claim('choice', 0);
    await onDb((db) => finishRulesSetup(db, lease!, { problem: 'Run sync-rules', nextTryAt: null }));
    await query({ url: databaseUrl(), statement: 'update madison_rules_setup set made = null' });
    expect(await claim('retry', 60)).toBeNull();
    const older = (minutes: number) =>
      onDb((db) => claimRulesSetup(db, { ...account, trigger: 'retry', now: at(minutes), holdMs: 15 * 60_000, takesOlderTries: true }));
    const healing = await older(60);
    expect(healing).not.toBeNull();
    expect(await row()).toMatchObject({ state: 'making', made: null });
    await onDb((db) => finishRulesSetup(db, healing!, { problem: 'a rule with one of its names', nextTryAt: null }));
    expect(await row()).toMatchObject({ state: 'failed', made: -1 });
    expect(await older(120)).toBeNull();
  });

  it('takes back the ad account of a run that stopped, and the stopped run then writes over nothing', async () => {
    const stopped = await claim('choice', 0);
    expect(await claim('retry', 14)).toBeNull();
    const next = await claim('retry', 16);
    expect(next).not.toBeNull();
    await onDb((db) => finishRulesSetup(db, stopped!, { problem: 'late', nextTryAt: at(20) }));
    expect(await row()).toMatchObject({ state: 'making', lockedUntil: at(31) });
    await onDb((db) => finishRulesSetup(db, next!, { made: 3 }));
    expect(await row()).toMatchObject({ state: 'ready', made: 3 });
  });

  it('is held longer only by the run that has it, also when an answer of the database was lost', async () => {
    const lease = (await claim('choice', 0))!;
    const longer = (one: typeof lease, minutes: number) => onDb((db) => holdRulesLonger(db, one, { now: at(minutes), holdMs: 4 * 60_000 }));
    expect(await longer(lease, 14)).toBe(true);
    expect(await row()).toMatchObject({ lockedUntil: at(18) });
    expect(await claim('retry', 17)).toBeNull();
    // The statement did not reach the database: the row still has the time before.
    Object.assign(lease, { before: lease.until, until: at(19) });
    expect(await longer(lease, 17)).toBe(true);
    expect(await row()).toMatchObject({ lockedUntil: at(21) });
    const next = (await claim('retry', 22))!;
    expect(await longer(lease, 22)).toBe(false);
    await onDb((db) => finishRulesSetup(db, lease, { made: 9 }));
    expect(await row()).toMatchObject({ state: 'making', lockedUntil: next.until });
  });

  it('is not held longer when the hold was over for a moment, also when nobody took it', async () => {
    const lease = (await claim('choice', 0))!;
    expect(await onDb((db) => holdRulesLonger(db, lease, { now: at(16), holdMs: 60_000 }))).toBe(false);
  });
});
