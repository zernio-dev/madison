import { beforeEach, describe, expect, it } from 'vitest';
import {
  countFeedItemFeedback,
  countFeedItems,
  findLatestFeedItem,
  listAlertsForFindings,
  listFeedItems,
  listFeedItemsByJobs,
  pruneFeedItems,
  setFeedItemFeedback,
  setFeedItemsDismissed,
  upsertFeedItems,
} from '../repositories/feed-items.repository';
import type { FeedItemInsert } from '../types';
import { fakeDb, normalize, type Statement } from './fake-db';

const NOW = new Date('2026-10-16T10:07:00Z');
let statements: Statement[];
const sqlOf = (index = 0) => normalize(statements[index].text);
const item: FeedItemInsert = {
  workspaceId: 'w',
  customerId: 'c',
  kind: 'alert',
  dedupeKey: 'alert:f1',
  campaignId: '111',
  title: 'Brand is overpacing',
  body: 'Spend doubled.',
  actions: [],
  importance: 'high',
  findingIds: ['f1'],
  period: '2026-10-16',
  sourceJobId: 'job000000000000000000001',
  publishedAt: NOW,
};

beforeEach(() => {
  statements = [];
});

describe('upsertFeedItems', () => {
  it('rewrites what Madison said on the same dedupe key and never touches the feedback staff gave', async () => {
    expect(await upsertFeedItems(fakeDb({ statements, rows: [[['id1']]] }), [item])).toBe(1);
    expect(sqlOf()).toContain('on conflict ("workspace_id","customer_id","dedupe_key") do update set');
    expect(sqlOf()).toContain('"body" = excluded.body');
    expect(sqlOf()).toContain('"published_at" = case when');
    expect(sqlOf()).not.toContain('"feedback" = excluded');
    expect(sqlOf()).not.toContain('"feedback_note" =');
  });
  it('asks the database nothing for no rows', async () => {
    expect(await upsertFeedItems(fakeDb({ statements }), [])).toBe(0);
    expect(statements).toEqual([]);
  });
});

describe('stream reads', () => {
  it('listFeedItems narrows by kind, importance and campaign inside the window, newest first, one page at a time', async () => {
    await listFeedItems(fakeDb({ statements }), {
      workspaceId: 'w',
      customerId: 'c',
      since: NOW,
      kinds: ['brief'],
      importance: 'high',
      campaignId: '111',
      limit: 25,
      offset: 50,
    });
    expect(sqlOf()).toContain(
      '("madison_feed_items"."workspace_id" = $1 and "madison_feed_items"."customer_id" = $2 and "madison_feed_items"."published_at" >= $3 and "madison_feed_items"."kind" in ($4) and "madison_feed_items"."importance" = $5 and "madison_feed_items"."campaign_id" = $6 and "madison_feed_items"."dismissed_at" is null',
    );
    expect(sqlOf()).toContain('order by "madison_feed_items"."published_at" desc, "madison_feed_items"."id" desc limit $7 offset $8');
    expect(statements[0].values).toEqual(['w', 'c', NOW.toISOString(), 'brief', 'high', '111', 25, 50]);
  });
  it('listAlertsForFindings reads the alerts naming any of the findings, newest first, and nothing for no findings', async () => {
    expect(await listAlertsForFindings(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', findingIds: [] })).toEqual([]);
    expect(statements).toHaveLength(0);
    await listAlertsForFindings(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', findingIds: ['f1', 'f2'] });
    expect(sqlOf()).toContain(
      '("madison_feed_items"."workspace_id" = $1 and "madison_feed_items"."customer_id" = $2 and "madison_feed_items"."kind" = $3 and ("madison_feed_items"."finding_ids" @> $4::jsonb or "madison_feed_items"."finding_ids" @> $5::jsonb))',
    );
    expect(sqlOf()).toContain('order by "madison_feed_items"."published_at" desc');
    expect(statements[0].values).toEqual(['w', 'c', 'alert', '["f1"]', '["f2"]']);
  });
  it('listFeedItemsByJobs reads what the given jobs wrote, nothing for no jobs', async () => {
    expect(await listFeedItemsByJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', jobIds: [] })).toEqual([]);
    expect(statements).toHaveLength(0);
    await listFeedItemsByJobs(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', jobIds: ['j1'] });
    expect(sqlOf()).toContain(
      '("madison_feed_items"."workspace_id" = $1 and "madison_feed_items"."customer_id" = $2 and "madison_feed_items"."source_job_id" in ($3)) order by "madison_feed_items"."published_at" desc',
    );
  });
  it('findLatestFeedItem takes the item of a kind covering the newest period', async () => {
    expect(await findLatestFeedItem(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', kind: 'brief' })).toBeNull();
    expect(sqlOf()).toContain(
      '"madison_feed_items"."kind" = $3) order by "madison_feed_items"."period" desc, "madison_feed_items"."published_at" desc limit $4',
    );
  });
  it('countFeedItems totals the same rows without a date bound when the window is all time', async () => {
    expect(await countFeedItems(fakeDb({ statements, rows: [[[7]]] }), { workspaceId: 'w', customerId: 'c', since: null })).toBe(7);
    expect(sqlOf()).toContain(
      'select count(*) from "madison_feed_items" where ("madison_feed_items"."workspace_id" = $1 and "madison_feed_items"."customer_id" = $2 and "madison_feed_items"."dismissed_at" is null)',
    );
    expect(sqlOf()).not.toContain('published_at');
  });
});

describe('setFeedItemFeedback', () => {
  it("writes to the item staff were looking at, only if it is the customer's", async () => {
    await setFeedItemFeedback(fakeDb({ statements }), {
      workspaceId: 'w',
      itemId: 'i1',
      customerId: 'c',
      feedback: 'disagree',
      note: 'Planned',
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(sqlOf()).toMatch(
      /where \("madison_feed_items"\."workspace_id" = \$\d+ and "madison_feed_items"\."id" = \$\d+ and "madison_feed_items"\."customer_id" = \$\d+\)/,
    );
    expect(statements[0].values).toEqual(
      expect.arrayContaining(['w', 'i1', 'c', 'disagree', 'Planned', 'mia@example.com', NOW.toISOString()]),
    );
  });
});

describe('pruneFeedItems', () => {
  it('deletes what was published before the cutoff and counts it', async () => {
    expect(await pruneFeedItems(fakeDb({ statements, rows: [[['a']]] }), { workspaceId: 'w', customerId: 'c', olderThan: NOW })).toBe(1);
    expect(sqlOf()).toContain(
      'delete from "madison_feed_items" where ("madison_feed_items"."workspace_id" = $1 and "madison_feed_items"."customer_id" = $2 and "madison_feed_items"."published_at" < $3) returning "id"',
    );
  });
});

describe('clearing items', () => {
  it("setFeedItemsDismissed stamps who cleared the customer's items, and clears the stamp to restore them", async () => {
    expect(
      await setFeedItemsDismissed(fakeDb({ statements, rows: [[['i1'], ['i2']]] }), {
        workspaceId: 'w',
        ids: ['i1', 'i2'],
        customerId: 'c',
        dismissed: true,
        actor: 'mia@example.com',
        now: NOW,
      }),
    ).toEqual(['i1', 'i2']);
    expect(sqlOf()).toContain('set "dismissed_at" = $1, "dismissed_by" = $2');
    expect(sqlOf()).toContain(
      '("madison_feed_items"."workspace_id" = $4 and "madison_feed_items"."customer_id" = $5 and "madison_feed_items"."id" in ($6, $7))',
    );
    expect(statements[0].values.slice(0, 2)).toEqual([NOW.toISOString(), 'mia@example.com']);
    expect(statements[0].values.slice(3)).toEqual(['w', 'c', 'i1', 'i2']);
    await setFeedItemsDismissed(fakeDb({ statements }), {
      workspaceId: 'w',
      ids: ['i1'],
      customerId: 'c',
      dismissed: false,
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(sqlOf(1)).toContain('set "dismissed_at" = $1, "dismissed_by" = $2');
    expect(statements[1].values.slice(0, 2)).toEqual([null, null]);
  });
});

describe('countFeedItemFeedback', () => {
  it('totals the rated items overall and per kind', async () => {
    const stats = await countFeedItemFeedback(
      fakeDb({
        statements,
        rows: [
          [
            ['alert', 'agree', 4],
            ['alert', 'disagree', 1],
            ['brief', 'agree', 2],
          ],
        ],
      }),
      { workspaceId: 'w', customerId: 'c' },
    );
    expect(stats).toEqual({
      reviews: 7,
      agree: 6,
      disagree: 1,
      byKind: { alert: { agree: 4, disagree: 1 }, brief: { agree: 2, disagree: 0 } },
    });
    expect(sqlOf()).toContain(
      '"madison_feed_items"."feedback" is not null) group by "madison_feed_items"."kind", "madison_feed_items"."feedback"',
    );
  });
});
