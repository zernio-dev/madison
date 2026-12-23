import { beforeEach, describe, expect, it } from 'vitest';
import {
  listLatestScorecards,
  listNewestDayScorecards,
  listScorecardSeries,
  listScorecardsForDate,
  pruneScorecards,
  upsertScorecards,
} from '../repositories/scorecards.repository';
import type { ScorecardInsert } from '../types';
import { fakeDb, normalize, type Statement } from './fake-db';

let statements: Statement[];
const sqlOf = (index = 0) => normalize(statements[index].text);
const window = { spend: 10, impressions: 100, clicks: 10, conversions: 1, cpa: 10, ctr: 0.1 };
const row: ScorecardInsert = {
  workspaceId: 'w',
  customerId: 'c',
  campaignId: '111',
  date: '2026-10-06',
  campaignName: 'Brand',
  channelType: 'SEARCH',
  day: { spend: 10, impressions: 100, clicks: 10, conversions: 1 },
  windows: { w0: window, w1: window, w2: window },
  cpa: { baseline: null, vsBaseline: null },
  efficiency: { conversionShare: 1, spendShare: 1, index: 1 },
  impressionShare: null,
  adStrength: { EXCELLENT: 0, GOOD: 1, AVERAGE: 0, POOR: 0, UNSPECIFIED: 0 },
};

beforeEach(() => {
  statements = [];
});

describe('upsertScorecards', () => {
  it('rewrites the row of the same campaign and date and counts what it wrote', async () => {
    expect(await upsertScorecards(fakeDb({ statements, rows: [[['id1']]] }), [row])).toBe(1);
    expect(sqlOf()).toContain('insert into "madison_campaign_scorecards"');
    expect(sqlOf()).toContain('on conflict ("workspace_id","customer_id","campaign_id","date") do update set');
    expect(sqlOf()).toContain('"windows" = excluded.windows');
    expect(sqlOf()).toContain('returning "id"');
  });
  it('asks the database nothing for no rows', async () => {
    expect(await upsertScorecards(fakeDb({ statements }), [])).toBe(0);
    expect(statements).toEqual([]);
  });
});

describe('scorecard reads', () => {
  it('listNewestDayScorecards takes the newest day of each ad account, of its own workspace', async () => {
    await listNewestDayScorecards(fakeDb({ statements }), { workspaceId: 'w', customerId: ['c', 'd'] });
    expect(sqlOf()).toContain('select max(latest.date) from "madison_campaign_scorecards" as latest');
    expect(sqlOf()).toContain('latest.workspace_id = "madison_campaign_scorecards"."workspace_id"');
    expect(sqlOf()).toContain('latest.customer_id = "madison_campaign_scorecards"."customer_id"');
    expect(statements[0].values).toEqual(['w', 'c', 'd']);
  });
  it('listLatestScorecards takes the newest date per campaign, biggest spender first', async () => {
    await listLatestScorecards(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c' });
    expect(sqlOf()).toContain(
      'select latest.id from "madison_campaign_scorecards" as latest where latest.workspace_id = "madison_campaign_scorecards"."workspace_id" and latest.customer_id = "madison_campaign_scorecards"."customer_id" and latest.campaign_id = "madison_campaign_scorecards"."campaign_id" order by latest.date desc limit 1',
    );
    expect(sqlOf()).toContain(
      `order by ("madison_campaign_scorecards"."windows"->'w0'->>'spend')::float desc, "madison_campaign_scorecards"."campaign_id" asc`,
    );
    expect(statements[0].values).toEqual(['w', 'c']);
  });
  it('listScorecardSeries reads one campaign from a date on, oldest first', async () => {
    await listScorecardSeries(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', campaignId: '111', since: '2026-07-08' });
    expect(sqlOf()).toContain(
      '"madison_campaign_scorecards"."campaign_id" = $3 and "madison_campaign_scorecards"."date" >= $4) order by "madison_campaign_scorecards"."date" asc',
    );
    expect(statements[0].values).toEqual(['w', 'c', '111', '2026-07-08']);
  });
  it('listScorecardsForDate reads every campaign scored on a date', async () => {
    await listScorecardsForDate(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', date: '2026-10-06' });
    expect(sqlOf()).toContain(
      '("madison_campaign_scorecards"."workspace_id" = $1 and "madison_campaign_scorecards"."customer_id" = $2 and "madison_campaign_scorecards"."date" = $3) order by "madison_campaign_scorecards"."campaign_id" asc',
    );
    expect(statements[0].values).toEqual(['w', 'c', '2026-10-06']);
  });
});

describe('pruneScorecards', () => {
  it('deletes what was scored before the date and counts it', async () => {
    expect(
      await pruneScorecards(fakeDb({ statements, rows: [[['a'], ['b']]] }), { workspaceId: 'w', customerId: 'c', olderThan: '2026-06-08' }),
    ).toBe(2);
    expect(sqlOf()).toContain(
      'delete from "madison_campaign_scorecards" where ("madison_campaign_scorecards"."workspace_id" = $1 and "madison_campaign_scorecards"."customer_id" = $2 and "madison_campaign_scorecards"."date" < $3) returning "id"',
    );
    expect(statements[0].values).toEqual(['w', 'c', '2026-06-08']);
  });
});
