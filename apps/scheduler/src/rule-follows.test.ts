import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '@madison/core/db/migrate';
import { madisonFindings } from '@madison/core/db/schema/madison-findings';
import { listRuleFollows, setRuleFollow, UNFOLLOWED_REASON } from '@madison/core/madison/repositories/rule-follows.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { withPgDb } from './shared/pg-db';

/** A Postgres server this test may create a database on. CI has one (the job scheduler of ci.yml); elsewhere the test is skipped without it. */
const SERVER_URL = process.env.MADISON_TEST_DATABASE_URL;

/** Madison's follow switch of a person's rule (`madison_rule_follows`) and the findings it closes: the SQL itself, on a real Postgres. */
describe.skipIf(!SERVER_URL && !process.env.CI)("Madison's follow switch of a person's rule", () => {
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
  const onDb = <T>(work: (db: MadisonDb) => Promise<T>) =>
    withPgDb({ connectionString: databaseUrl(), applicationName: 'madison-test' }, (db) => work(db as unknown as MadisonDb));

  const account = { workspaceId: 'acme', customerId: '1234567890' };
  const at = (minutes: number) => new Date(Date.parse('2026-12-20T10:00:00.000Z') + minutes * 60_000);
  const finding = ({
    id,
    ruleId,
    state = 'open',
    checkKey = 'user-rule',
    workspaceId = account.workspaceId,
  }: {
    id: string;
    ruleId: string;
    state?: 'open' | 'acked' | 'snoozed' | 'resolved';
    checkKey?: 'user-rule' | 'spend-pace';
    workspaceId?: string;
  }) => ({
    id: id.padEnd(24, '0'),
    workspaceId,
    customerId: account.customerId,
    key: `${checkKey}:${ruleId}:${id}`,
    checkKey,
    lifecycle: 'condition' as const,
    title: 'User rule "Spend watch" has an open alert',
    scope: { campaignId: 'c1' },
    severity: 'warn' as const,
    state,
    firstSeenAt: at(-60),
    lastSeenAt: at(-5),
    resolvedAt: state === 'resolved' ? at(-30) : null,
    evidence: { userRule: true, ruleId },
  });
  const turn = (follows: boolean, minutes: number, ruleId = 'r1') =>
    onDb((db) => setRuleFollow(db, { ...account, ruleId, follows, actor: 'person@example.com', now: at(minutes) }));

  beforeAll(async () => {
    await query({ url: SERVER_URL!, statement: `CREATE DATABASE ${name}` });
    await migrateDatabase({ DATABASE_URL: databaseUrl(), MADISON_MIGRATE_ON_START: '1' });
  });
  afterAll(async () => {
    await query({ url: SERVER_URL!, statement: `DROP DATABASE IF EXISTS ${name} WITH (FORCE)` });
  });
  beforeEach(async () => {
    await query({
      url: databaseUrl(),
      statement: 'delete from madison_rule_follows; delete from madison_events; delete from madison_findings',
    });
  });

  it("switched off, closes the rule's live findings with the reason, and no other finding", async () => {
    await onDb((db) =>
      db
        .insert(madisonFindings)
        .values([
          finding({ id: 'a', ruleId: 'r1' }),
          finding({ id: 'b', ruleId: 'r1', state: 'acked' }),
          finding({ id: 'c', ruleId: 'r1', state: 'snoozed' }),
          finding({ id: 'd', ruleId: 'r1', state: 'resolved' }),
          finding({ id: 'e', ruleId: 'r2' }),
          finding({ id: 'f', ruleId: 'r1', checkKey: 'spend-pace' }),
          finding({ id: 'g', ruleId: 'r1', workspaceId: 'other' }),
        ]),
    );
    const closed = await turn(false, 0);
    expect(closed.map((id) => id[0]).sort()).toEqual(['a', 'b', 'c']);
    const rows = await query({ url: databaseUrl(), statement: 'select id, state, resolved_at from madison_findings order by id' });
    expect(rows.map(({ id, state }) => [id[0], state])).toEqual([
      ['a', 'resolved'],
      ['b', 'resolved'],
      ['c', 'resolved'],
      ['d', 'resolved'],
      ['e', 'open'],
      ['f', 'open'],
      ['g', 'open'],
    ]);
    expect(rows[0].resolved_at).toEqual(at(0));
    const events = await query({
      url: databaseUrl(),
      statement: 'select finding_id, type, actor, details from madison_events order by finding_id',
    });
    expect(events).toEqual(
      ['a', 'b', 'c'].map((id) => ({
        finding_id: id.padEnd(24, '0'),
        type: 'resolved',
        actor: 'person@example.com',
        details: { reason: UNFOLLOWED_REASON },
      })),
    );
    expect(await onDb((db) => listRuleFollows(db, account))).toEqual([
      { customerId: account.customerId, ruleId: 'r1', follows: false, changedAt: at(0) },
    ]);
  });

  it('switched on again, keeps one row with the time of the last turn, and closes nothing', async () => {
    await turn(false, 0);
    await onDb((db) => db.insert(madisonFindings).values([finding({ id: 'a', ruleId: 'r1' })]));
    expect(await turn(true, 10)).toEqual([]);
    expect(await onDb((db) => listRuleFollows(db, { workspaceId: account.workspaceId }))).toEqual([
      { customerId: account.customerId, ruleId: 'r1', follows: true, changedAt: at(10) },
    ]);
    expect(await query({ url: databaseUrl(), statement: 'select state from madison_findings' })).toEqual([{ state: 'open' }]);
    expect(await onDb((db) => listRuleFollows(db, { workspaceId: 'other' }))).toEqual([]);
  });
});
