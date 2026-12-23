import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyAuditReview,
  countMistakes,
  listAuditItems,
  listAuditJobs,
  pruneKeywordAudits,
  replaceAudit,
} from '../repositories/keyword-audits.repository';
import { fakeDb, normalize, type Statement } from './fake-db';

let statements: Statement[];
const sqlOf = (index = 0) => normalize(statements[index].text);
const AUDIT_ID = '65f0000000000000000000a1';
const NOW = new Date('2026-10-13T06:40:00Z');

const audit = {
  workspaceId: 'w',
  customerId: '9',
  sweepId: 's1',
  weekEnding: '2026-10-06',
  fromDate: '2026-09-09',
  toDate: '2026-10-06',
  totals: {
    keywords: { enabled: 0, withTraffic: 0, flagged: 0, spend: 0, conversions: 0 },
    searchTerms: { audited: 0, truncated: 0, bySource: {} },
    flagged: {},
  },
  campaigns: [],
};
const item = {
  kind: 'search-term' as const,
  campaignId: 'c1',
  campaignName: 'Generic',
  adGroupId: 'g1',
  adGroupName: 'City bikes',
  text: 'cat stickers',
  matchType: 'BROAD',
  matchSource: 'AI_MAX_KEYWORDLESS',
  criterionId: null,
  qualityScore: null,
  keywordStatus: null,
  termStatus: 'NONE',
  impressions: 100,
  clicks: 43,
  costMicros: 130_000_000,
  conversions: 0,
  signals: ['off-brand' as const],
  negated: false,
  headlines: ['Cargo Bikes'],
  landingPage: 'go.example.com/cargo-bikes/',
};

beforeEach(() => {
  statements = [];
});

describe('replaceAudit', () => {
  it("deletes the week's audit, inserts the new one and its items under its id, in one transaction", async () => {
    const id = await replaceAudit(fakeDb({ statements, rows: [[], [], [[AUDIT_ID]], [], []] }), {
      audit,
      items: [item, { ...item, text: 'claude' }],
    });
    expect(id).toBe(AUDIT_ID);
    expect(statements.map((statement) => normalize(statement.text).split(' ').slice(0, 3).join(' '))).toEqual([
      'begin',
      'delete from "madison_keyword_audits"',
      'insert into "madison_keyword_audits"',
      'insert into "madison_keyword_audit_items"',
      'commit',
    ]);
    expect(sqlOf(1)).toContain(
      '"madison_keyword_audits"."workspace_id" = $1 and "madison_keyword_audits"."customer_id" = $2 and "madison_keyword_audits"."week_ending" = $3',
    );
    expect(statements[3].values.filter((value) => value === 'w')).toHaveLength(2);
    expect(statements[3].values).toContain(AUDIT_ID);
    expect(statements[3].values.filter((value) => value === AUDIT_ID)).toHaveLength(2);
  });
});

describe('listAuditItems', () => {
  it('narrows by audit, kind, campaign, source, verdict and signal, biggest spenders first', async () => {
    await listAuditItems(fakeDb({ statements }), {
      workspaceId: 'w',
      auditId: AUDIT_ID,
      kind: 'search-term',
      campaignId: 'c1',
      matchSource: 'AI_MAX_KEYWORDLESS',
      verdict: 'mistake',
      signal: 'off-brand',
      limit: 50,
      offset: 100,
    });
    expect(sqlOf()).toContain(
      '"madison_keyword_audit_items"."workspace_id" = $1 and "madison_keyword_audit_items"."audit_id" = $2 and "madison_keyword_audit_items"."kind" = $3 and "madison_keyword_audit_items"."campaign_id" = $4 and "madison_keyword_audit_items"."match_source" = $5 and "madison_keyword_audit_items"."verdict" = $6 and "madison_keyword_audit_items"."signals" @> $7',
    );
    expect(sqlOf()).toContain(
      'order by "madison_keyword_audit_items"."cost_micros" desc, "madison_keyword_audit_items"."clicks" desc, "madison_keyword_audit_items"."text" asc limit $8 offset $9',
    );
  });
  it('reads the items Madison has not judged yet, and the whole audit when asked for no limit', async () => {
    await listAuditItems(fakeDb({ statements }), { workspaceId: 'w', auditId: AUDIT_ID, verdict: 'unreviewed', limit: null });
    expect(sqlOf()).toContain('"madison_keyword_audit_items"."verdict" is null');
    expect(sqlOf()).not.toContain('limit');
  });
});

describe('listAuditJobs', () => {
  it("finds each audit's newest keyword-audit job through the audit id in the job params", async () => {
    const jobRow = (id: string, requestedAt: Date, status: string) => [
      id,
      '9',
      'keyword-audit',
      's1',
      { auditId: AUDIT_ID },
      'scheduled',
      [],
      status,
      null,
      requestedAt,
      null,
      null,
      NOW,
      NOW,
    ];
    const rows = [jobRow('j2', NOW, 'requested'), jobRow('j1', new Date(NOW.getTime() - 1000), 'not-accepted')];
    const jobs = await listAuditJobs(fakeDb({ statements, rows: [rows] }), { workspaceId: 'w', customerId: '9', auditIds: [AUDIT_ID] });
    expect(sqlOf()).toContain(
      `"madison_agent_jobs"."workspace_id" = $1 and "madison_agent_jobs"."customer_id" = $2 and "madison_agent_jobs"."kind" = $3 and "madison_agent_jobs"."params"->>'auditid' in ($4)`,
    );
    expect(jobs.get(AUDIT_ID)?.id).toBe('j2');
    expect(await listAuditJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: '9', auditIds: [] })).toEqual(new Map());
  });
});

describe('applyAuditReview', () => {
  it('writes her review on each item within the audit without replacing a verdict the classifier set, then the summary, the campaign reviews and the summed loss on the audit', async () => {
    const found = [[AUDIT_ID, '9', '2026-10-06', '2026-09-09', '2026-10-06', 's1', audit.totals, [], null, null, null, null, NOW, NOW]];
    const db = fakeDb({ statements, rows: [found, [], [['i1']], [], [[248.5]], [], []] });
    const result = await applyAuditReview(db, {
      workspaceId: 'w',
      auditId: AUDIT_ID,
      customerId: '9',
      summary: 'Two mistakes.',
      lostAmount: null,
      now: NOW,
      reviews: [
        {
          itemId: 'i1',
          verdict: 'mistake',
          reason: 'consumer intent',
          lostAmount: 130,
          action: { type: 'negative-exact', level: 'campaign', target: 'cat stickers' },
        },
        { itemId: 'gone', verdict: 'fine', reason: 'ok', lostAmount: null, action: null },
      ],
      campaignReviews: [{ campaignId: 'c1', verdict: 'watch', comment: 'Brings consumers.' }],
    });
    expect(result).toEqual({ updated: 1, skipped: 1 });
    expect(sqlOf(2)).toContain(
      '"verdict" = case when "madison_keyword_audit_items"."verdict_source" = \'classifier\' then "madison_keyword_audit_items"."verdict" else $1 end',
    );
    expect(sqlOf(2)).toContain('"verdict_source" = coalesce("madison_keyword_audit_items"."verdict_source", \'madison\')');
    expect(sqlOf(2)).toContain(
      '"lost_eur" = case when "madison_keyword_audit_items"."verdict_source" = \'classifier\' then "madison_keyword_audit_items"."lost_eur" else $',
    );
    expect(sqlOf(2)).toContain('where ("madison_keyword_audit_items"."workspace_id" = $');
    expect(sqlOf(2)).toContain('and "madison_keyword_audit_items"."id" = $');
    expect(sqlOf(4)).toContain('sum("lost_eur")');
    expect(sqlOf(5)).toContain(
      'update "madison_keyword_audits" set "campaign_reviews" = $1, "summary" = $2, "lost_eur" = $3, "reviewed_at" = $4, "updated_at" = $5 where ("madison_keyword_audits"."workspace_id" = $6 and "madison_keyword_audits"."id" = $7)',
    );
    expect(statements[5].values[2]).toBe(248.5);
  });
  it('stores nothing for an audit the customer does not have', async () => {
    expect(
      await applyAuditReview(fakeDb({ statements, rows: [[]] }), {
        workspaceId: 'w',
        auditId: AUDIT_ID,
        customerId: '9',
        reviews: [],
        campaignReviews: [],
        summary: '',
        lostAmount: null,
        now: NOW,
      }),
    ).toBeNull();
    expect(statements).toHaveLength(1);
  });
});

describe('countMistakes and pruneKeywordAudits', () => {
  it('counts mistakes per audit and prunes by week ending', async () => {
    expect(await countMistakes(fakeDb({ statements, rows: [[[AUDIT_ID, 4]]] }), { workspaceId: 'w', auditIds: [AUDIT_ID] })).toEqual(
      new Map([[AUDIT_ID, 4]]),
    );
    expect(sqlOf()).toContain(
      '"madison_keyword_audit_items"."workspace_id" = $1 and "madison_keyword_audit_items"."audit_id" in ($2) and "madison_keyword_audit_items"."verdict" = $3',
    );
    expect(
      await pruneKeywordAudits(fakeDb({ statements, rows: [[['a'], ['b']]] }), {
        workspaceId: 'w',
        customerId: '9',
        olderThan: '2025-10-13',
      }),
    ).toBe(2);
    expect(sqlOf(1)).toContain(
      'delete from "madison_keyword_audits" where ("madison_keyword_audits"."workspace_id" = $1 and "madison_keyword_audits"."customer_id" = $2 and "madison_keyword_audits"."week_ending" < $3)',
    );
  });
});
