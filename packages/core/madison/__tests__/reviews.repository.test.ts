import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { madisonFindings } from '../../db/schema/madison-findings';
import { confirmReview, listJobReviews, listLatestReviews, shownAsImportant, verdictStands } from '../repositories/reviews.repository';
import type { FindingRow, MadisonDb, ReviewRow } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const NOW = new Date('2026-10-16T10:07:00Z');
let statements: Statement[];

function fakeDb(rows: unknown[][] = []): MadisonDb {
  const client = {
    query: async (statement: Statement, params?: unknown[]) => {
      statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

beforeEach(() => {
  statements = [];
});

describe('shownAsImportant', () => {
  it("lets only a verdict at the finding's present severity hide it, confirmed in the last 30 hours or kept from before it went back to normal, and never a critical one", () => {
    const query = fakeDb().select({ id: madisonFindings.id }).from(madisonFindings).where(shownAsImportant(NOW)).toSQL();
    expect(query.sql).toContain(
      `not r.important and r.finding_severity = "madison_findings"."severity" and (r.updated_at >= $1 or "madison_findings"."state" = 'resolved')`,
    );
    expect(query.sql.startsWith('select "id" from "madison_findings" where (not coalesce(')).toBe(true);
    expect(query.sql).toContain('order by r.sweep_started_at desc, r.created_at desc, r.id desc limit 1');
    expect(query.sql).toContain(`or "madison_findings"."severity" = 'critical'`);
    expect(query.params).toEqual([new Date('2026-10-15T04:07:00Z')]);
  });
});

describe('verdictStands', () => {
  const HOUR = 60 * 60 * 1000;
  const stands = ({
    severity = 'warn',
    state = 'open',
    at = 'warn',
    hoursAgo = 1,
  }: Partial<Pick<FindingRow, 'severity' | 'state'>> & { at?: FindingRow['severity']; hoursAgo?: number }) =>
    verdictStands({
      review: { findingSeverity: at, updatedAt: new Date(NOW.getTime() - hoursAgo * HOUR) } as ReviewRow,
      finding: { severity, state },
      now: NOW,
    });

  it('holds at the severity it was made at, for 30 hours or once the finding is back to normal, and never on a critical one', () => {
    expect(stands({})).toBe(true);
    expect(stands({ hoursAgo: 29 })).toBe(true);
    expect(stands({ hoursAgo: 31 })).toBe(false);
    expect(stands({ hoursAgo: 31, state: 'resolved' })).toBe(true);
    expect(stands({ at: 'info' })).toBe(false);
    expect(stands({ severity: 'critical' })).toBe(false);
    expect(stands({ severity: 'critical', at: 'critical' })).toBe(false);
  });
});

describe('listLatestReviews', () => {
  it('takes the review of the newest sweep, whatever order the jobs finished in', async () => {
    await listLatestReviews(fakeDb(), { workspaceId: 'w', findingIds: ['f1'] });
    expect(statements[0].text).toContain('workspace_id');
    expect(statements[0].text).toContain('order by latest.sweep_started_at desc, latest.created_at desc, latest.id desc limit 1');
  });
});

describe('confirmReview', () => {
  it('bumps updated_at on the review and nothing else', async () => {
    await confirmReview(fakeDb(), { workspaceId: 'w', reviewId: 'r1', now: NOW });
    expect(statements[0].text).toBe(
      'update "madison_finding_reviews" set "updated_at" = $1 where ("madison_finding_reviews"."workspace_id" = $2 and "madison_finding_reviews"."id" = $3)',
    );
    expect(statements[0].values).toEqual([NOW.toISOString(), 'w', 'r1']);
  });
});

describe('listJobReviews', () => {
  it('reads the reviews of the given jobs and asks nothing for none', async () => {
    expect(await listJobReviews(fakeDb(), { workspaceId: 'w', jobIds: [] })).toEqual([]);
    expect(statements).toHaveLength(0);
    await listJobReviews(fakeDb(), { workspaceId: 'w', jobIds: ['j1', 'j2'] });
    expect(statements[0].text).toContain(
      '("madison_finding_reviews"."workspace_id" = $1 and "madison_finding_reviews"."job_id" in ($2, $3))',
    );
  });
});
