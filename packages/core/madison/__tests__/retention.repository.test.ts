import { beforeEach, describe, expect, it } from 'vitest';
import { madisonConfig } from '../config';
import { pruneHistory, REVIEW_DELETE_BATCH } from '../repositories/retention.repository';
import { fakeDb, normalize, type Statement } from './fake-db';

const NOW = new Date('2026-10-16T10:07:00Z');
const DAY = 24 * 60 * 60 * 1000;
let statements: Statement[];
const sqlOf = (index: number) => normalize(statements[index].text);
const ids = (n: number) => Array.from({ length: n }, (_, i) => [`id${i}`]);

beforeEach(() => {
  statements = [];
});

describe('pruneHistory', () => {
  it('deletes past each retention, reviews in slices, and counts what went', async () => {
    const rows = [ids(REVIEW_DELETE_BATCH), ids(3), ids(2), ids(7), ids(1), ids(6), ids(0), ids(4), ids(5), ids(9), ids(2), ids(3)];
    const pruned = await pruneHistory(fakeDb({ statements, rows }), {
      workspaceId: 'w',
      customerId: 'c',
      now: NOW,
      retention: madisonConfig().retention,
    });
    expect(pruned).toEqual({
      reviews: REVIEW_DELETE_BATCH + 3,
      events: 2,
      resolvedFindings: 7,
      hourlySweeps: 1,
      reportSweeps: 6,
      jobs: 0,
      scorecards: 4,
      feedItems: 5,
      keywordAudits: 9,
      proposals: 5,
    });
    expect(statements).toHaveLength(12);
    expect(sqlOf(10)).toContain(
      'delete from "madison_proposals" where ("madison_proposals"."workspace_id" = $1 and "madison_proposals"."customer_id" = $2 and "madison_proposals"."created_at" < $3)',
    );
    expect(sqlOf(11)).toContain(
      'delete from "madison_proposal_inputs" where ("madison_proposal_inputs"."workspace_id" = $1 and "madison_proposal_inputs"."customer_id" = $2 and "madison_proposal_inputs"."source" <> $3 and "madison_proposal_inputs"."created_at" < $4)',
    );
    expect(statements[11].values).toEqual(['w', 'c', 'landing', new Date(NOW.getTime() - 365 * DAY).toISOString()]);
    expect(sqlOf(0)).toContain(
      `delete from "madison_finding_reviews" where ("madison_finding_reviews"."workspace_id" = $1 and "madison_finding_reviews"."id" in (select "id" from "madison_finding_reviews" where ("madison_finding_reviews"."workspace_id" = $2 and "madison_finding_reviews"."customer_id" = $3 and "madison_finding_reviews"."created_at" < $4) limit $5))`,
    );
    expect(statements[0].values).toEqual(['w', 'w', 'c', new Date(NOW.getTime() - 90 * DAY).toISOString(), REVIEW_DELETE_BATCH]);
    expect(sqlOf(1)).toContain('delete from "madison_finding_reviews"');
    expect(sqlOf(2)).toContain(
      'delete from "madison_events" where ("madison_events"."workspace_id" = $1 and "madison_events"."customer_id" = $2 and "madison_events"."at" < $3)',
    );
    expect(statements[2].values[2]).toEqual(new Date(NOW.getTime() - 180 * DAY).toISOString());
    expect(sqlOf(3)).toContain(
      'delete from "madison_findings" where ("madison_findings"."workspace_id" = $1 and "madison_findings"."customer_id" = $2 and "madison_findings"."state" = $3 and "madison_findings"."resolved_at" < $4)',
    );
    expect(statements[3].values).toEqual(['w', 'c', 'resolved', new Date(NOW.getTime() - 180 * DAY).toISOString()]);
    expect(sqlOf(4)).toContain(
      `delete from "madison_sweeps" where ("madison_sweeps"."workspace_id" = $1 and "madison_sweeps"."customer_id" = $2 and "madison_sweeps"."kind" = $3 and "madison_sweeps"."report" is null and "madison_sweeps"."started_at" < $4)`,
    );
    expect(statements[4].values).toEqual(['w', 'c', 'hourly', new Date(NOW.getTime() - 90 * DAY).toISOString()]);
    expect(sqlOf(5)).toContain('"madison_sweeps"."kind" in ($3, $4)');
    expect(statements[5].values).toEqual(['w', 'c', 'daily', 'weekly', new Date(NOW.getTime() - 365 * DAY).toISOString()]);
    expect(sqlOf(6)).toContain('delete from "madison_agent_jobs"');
    expect(sqlOf(7)).toContain('delete from "madison_campaign_scorecards"');
    expect(statements[7].values).toEqual(['w', 'c', '2026-06-18']);
    expect(sqlOf(8)).toContain('delete from "madison_feed_items"');
    expect(statements[8].values[2]).toEqual(new Date(NOW.getTime() - 365 * DAY).toISOString());
    expect(sqlOf(9)).toContain(
      'delete from "madison_keyword_audits" where ("madison_keyword_audits"."workspace_id" = $1 and "madison_keyword_audits"."customer_id" = $2 and "madison_keyword_audits"."week_ending" < $3)',
    );
    expect(statements[9].values).toEqual(['w', 'c', '2025-10-16']);
  });
  it('stops slicing reviews once a slice comes back short', async () => {
    await pruneHistory(fakeDb({ statements, rows: [ids(0)] }), {
      workspaceId: 'w',
      customerId: 'c',
      now: NOW,
      retention: madisonConfig().retention,
    });
    expect(statements.filter((s) => s.text.includes('madison_finding_reviews'))).toHaveLength(1);
  });
});
