import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countEvents,
  listChangesByOrigin,
  listChangeValues,
  listEventScopes,
  listStaffChangedCampaignIds,
} from '../repositories/events.repository';
import { countFindings, countLiveFindings, findFindingsByIds, listFindingScopes, listFindings } from '../repositories/findings.repository';
import { listReportSweeps } from '../repositories/sweeps.repository';
import type { FindingFilter, MadisonDb } from '../types';

interface Statement {
  text: string;
  values: unknown[];
}

const SINCE = new Date('2026-03-10T09:00:00Z');
let statements: Statement[];
let rows: unknown[][];

function fakeDb(): MadisonDb {
  const client = {
    query: async (statement: Statement, params?: unknown[]) => {
      statements.push({ text: statement.text, values: statement.values ?? params ?? [] });
      return { rows, rowCount: rows.length, fields: [] };
    },
  };
  return drizzle(client as unknown as Client, { casing: 'snake_case' });
}

const sqlOf = (index = 0) => statements[index].text.toLowerCase().replace(/\s+/g, ' ');
const filter = (overrides: Partial<FindingFilter> = {}): FindingFilter => ({
  workspaceId: 'w',
  customerId: '1234567890',
  since: SINCE,
  ...overrides,
});
const page = { limit: 25, offset: 50 };

beforeEach(() => {
  statements = [];
  rows = [];
});

describe('listFindings', () => {
  it('keeps what was seen or closed inside the window, most urgent first, one page at a time', async () => {
    await listFindings(fakeDb(), { ...filter(), ...page });
    expect(sqlOf()).toContain('("madison_findings"."last_seen_at" >= $3 or "madison_findings"."resolved_at" >= $4)');
    expect(sqlOf()).toContain(
      'order by case "madison_findings"."state" when \'open\' then 0 when \'acked\' then 1 when \'snoozed\' then 2 else 3 end, case "madison_findings"."severity" when \'critical\' then 0 when \'warn\' then 1 else 2 end, "madison_findings"."last_seen_at" desc, "madison_findings"."id" desc limit $7 offset $8',
    );
    expect(statements[0].values.slice(-2)).toEqual([25, 50]);
  });
  it('has no date bound when the window is all time', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null }), ...page });
    expect(sqlOf()).not.toContain('resolved_at" >=');
    expect(statements[0].values).toEqual(['w', '1234567890', 'acked', 'unexpected-change', 25, 50]);
  });
  it('narrows to one campaign and one ad group through the stored scope', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null, campaignId: '111', adGroupId: '222' }), ...page });
    expect(sqlOf()).toContain(`"madison_findings"."scope"->>'campaignid' = $3 and "madison_findings"."scope"->>'adgroupid' = $4`);
    expect(statements[0].values).toEqual(['w', '1234567890', '111', '222', 'acked', 'unexpected-change', 25, 50]);
  });
});

describe('listFindings by severity and check', () => {
  it('never lists a finding an account change opened: those live under Changes', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null }), ...page });
    expect(sqlOf()).toContain('"madison_findings"."check_key" <> $4)');
  });
  it('leaves cleared problems out, or lists only them when asked for', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null }), ...page });
    expect(sqlOf()).toContain('"madison_findings"."state" <> $3');
    await listFindings(fakeDb(), { ...filter({ since: null, showCleared: true }), ...page });
    expect(sqlOf(1)).toContain('"madison_findings"."state" = $3');
    expect(statements[1].values).toEqual(['w', '1234567890', 'acked', 'unexpected-change', 25, 50]);
  });
  it('never counts a cleared problem as open, even while the list shows only cleared ones', async () => {
    await countLiveFindings(fakeDb(), filter({ since: null, showCleared: true }));
    expect(sqlOf()).toContain('"madison_findings"."state" <> $3');
    expect(statements[0].values).toEqual(['w', '1234567890', 'acked', 'unexpected-change', 'resolved']);
  });
  it('keeps the important filter inside its own parentheses, so a critical finding cannot slip past the severity or the dates', async () => {
    await listFindings(fakeDb(), { ...filter({ severity: 'info', important: true }), ...page });
    expect(sqlOf()).toMatch(/"madison_findings"\."severity" = \$\d+ and \(not coalesce\(/);
    expect(sqlOf()).toContain(`"madison_findings"."severity" = 'critical') and "madison_findings"."state" <>`);
  });
  it('lists every cleared problem under Show cleared, whatever Madison judged its importance, so each one can be restored', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null, important: true, showCleared: true }), ...page });
    expect(sqlOf()).not.toContain('coalesce');
    expect(statements[0].values).toEqual(['w', '1234567890', 'acked', 'unexpected-change', 25, 50]);
  });
  it('leaves out the problems back to normal when only open ones are asked for, as the charts count them', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null, openOnly: true }), ...page });
    expect(statements[0].values).toEqual(['w', '1234567890', 'acked', 'resolved', 'unexpected-change', 25, 50]);
  });
  it('keeps a not-important verdict on a problem that went back to normal, instead of letting it lapse after 30 hours', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null, important: true }), ...page });
    expect(sqlOf()).toMatch(/r\.updated_at >= \$\d+ or "madison_findings"\."state" = 'resolved'\)/);
  });
  it('adds both as plain column filters', async () => {
    await listFindings(fakeDb(), { ...filter({ since: null, severity: 'critical', checkKey: 'cpc-drift' }), ...page });
    expect(sqlOf()).toContain('"madison_findings"."severity" = $3 and "madison_findings"."check_key" = $4');
    expect(statements[0].values).toEqual(['w', '1234567890', 'critical', 'cpc-drift', 'acked', 'unexpected-change', 25, 50]);
  });
});

describe('finding counts', () => {
  it('countFindings totals the same rows the page is cut from', async () => {
    rows = [[191]];
    expect(await countFindings(fakeDb(), filter({ campaignId: '111' }))).toBe(191);
    expect(sqlOf()).toContain('select count(*) from "madison_findings"');
    expect(sqlOf()).toContain(`"scope"->>'campaignid' = $5`);
  });
  it('countLiveFindings groups what is still happening by check, severity and state', async () => {
    rows = [['spend-pace', 'warn', 'open', 2]];
    expect(await countLiveFindings(fakeDb(), filter({ since: null }))).toEqual([
      { checkKey: 'spend-pace', severity: 'warn', state: 'open', count: 2 },
    ]);
    expect(sqlOf()).toContain(
      '"madison_findings"."state" <> $3 and "madison_findings"."check_key" <> $4) and "madison_findings"."state" <> $5',
    );
    expect(statements[0].values).toEqual(['w', '1234567890', 'acked', 'unexpected-change', 'resolved']);
    expect(sqlOf()).not.toContain('last_seen_at');
    expect(sqlOf()).toContain('group by "madison_findings"."check_key", "madison_findings"."severity", "madison_findings"."state"');
  });
});

describe('listFindingScopes', () => {
  it('reads each distinct campaign and ad group a finding names', async () => {
    rows = [['111', 'Bike bags', '222', null]];
    expect(await listFindingScopes(fakeDb(), { workspaceId: 'w', customerId: '1234567890' })).toEqual([
      { campaignId: '111', campaignName: 'Bike bags', adGroupId: '222', adGroupName: null },
    ]);
    expect(sqlOf()).toContain(`"madison_findings"."scope"->>'campaignid' is not null`);
    expect(sqlOf()).toContain('group by');
  });
});

describe('events reads', () => {
  it('countEvents totals the same rows a History page is cut from', async () => {
    rows = [[212]];
    expect(await countEvents(fakeDb(), { ...filter({ campaignId: '111' }), type: 'change' })).toBe(212);
    expect(sqlOf()).toContain('select count(*) from "madison_events"');
    expect(sqlOf()).toContain('"madison_events"."type" = $4 and "madison_events"."campaign_id" = $5');
  });
  it('keeps account changes and the findings they opened out of a list, or keeps only the changes of one person', async () => {
    await countEvents(fakeDb(), { ...filter({ since: null }), withoutChanges: true });
    expect(sqlOf()).toContain(
      `"madison_events"."type" <> $3 and ("madison_events"."finding_id" is null or "madison_events"."finding_id" not in (select "madison_findings"."id" from "madison_findings" where "madison_findings"."workspace_id" = "madison_events"."workspace_id" and "madison_findings"."check_key" = $4))`,
    );
    expect(statements[0].values).toEqual(['w', '1234567890', 'change', 'unexpected-change']);
    await countEvents(fakeDb(), { ...filter({ since: null }), type: 'change', actor: 'mia@example.com' });
    expect(sqlOf(1)).toContain('"madison_events"."type" = $3 and "madison_events"."actor" = $4');
  });
  it('narrows account changes by what Google recorded about each one', async () => {
    await countEvents(fakeDb(), {
      ...filter({ since: null }),
      type: 'change',
      change: { resourceType: 'CAMPAIGN_BUDGET', operation: 'UPDATE', client: 'GOOGLE_ADS_API' },
    });
    expect(sqlOf()).toContain(
      `"madison_events"."details"->'change'->>'resourcetype' = $4 and "madison_events"."details"->'change'->>'operation' = $5 and "madison_events"."details"->'change'->>'client' = $6`,
    );
    expect(statements[0].values).toEqual(['w', '1234567890', 'change', 'CAMPAIGN_BUDGET', 'UPDATE', 'GOOGLE_ADS_API']);
  });
  it("tells staff changes from the platform's with one rule in SQL: exports by actor, then the staff domain, then the client", async () => {
    await listChangesByOrigin(fakeDb(), { workspaceId: 'w', customerId: '1234567890', since: null, origin: 'platform', limit: 20 });
    expect(sqlOf()).toContain(
      `"madison_events"."type" = $3 and case when "madison_events"."details"->'change'->'activity'->>'automated' = 'true' then 'automation' when "madison_events"."details"->'change'->>'client' = $4 then case when "madison_events"."actor" in ($5, $6, $7) then 'platform' else 'staff' end when "madison_events"."actor" like $8 then 'staff' when "madison_events"."details"->'change'->>'client' in ($9, $10, $11, $12) then 'staff' when "madison_events"."details"->'change'->>'client' in ($13, $14, $15, $16, $17) then 'platform' when "madison_events"."actor" in ($18) then 'platform' when "madison_events"."actor" is null then 'platform' else 'staff' end = $19`,
    );
    expect(sqlOf()).toContain('order by "madison_events"."at" desc');
    expect(statements[0].values).toEqual([
      'w',
      '1234567890',
      'change',
      'CHANGE_HISTORY_REPORT',
      'Google Ads',
      'Recommendations Auto-Apply',
      'Automated rule',
      '%@acme.example.com',
      'GOOGLE_ADS_WEB_CLIENT',
      'GOOGLE_ADS_API',
      'GOOGLE_ADS_EDITOR',
      'GOOGLE_ADS_MOBILE_APP',
      'GOOGLE_ADS_RECOMMENDATIONS',
      'GOOGLE_ADS_AUTOMATED_RULE',
      'GOOGLE_ADS_SCRIPTS',
      'INTERNAL_TOOL',
      'OTHER',
      'Meta',
      'platform',
      20,
    ]);
  });
  it.each([
    [['@example.com', '@example.org'], '("madison_events"."actor" like $8 or "madison_events"."actor" like $9)'],
    [[], 'false'],
  ])('reads the staff domains of the settings in SQL too: %j', async (allowedEmails, clause) => {
    vi.resetModules();
    vi.stubEnv('MADISON_COMPANY_CONFIG', JSON.stringify({ allowedEmails }));
    const fresh = await import('../repositories/events.repository');
    // The domains are the workspace's, read for each query.
    await fresh.listChangesByOrigin(fakeDb(), { workspaceId: 'w', customerId: '1234567890', since: null, origin: 'platform', limit: 20 });
    vi.unstubAllEnvs();
    expect(sqlOf()).toContain(`then 'platform' else 'staff' end when ${clause} then 'staff' when`);
  });
  it('listChangesByOrigin keeps the changes on the given campaigns and the account-level ones when asked', async () => {
    await listChangesByOrigin(fakeDb(), {
      workspaceId: 'w',
      customerId: '1234567890',
      since: SINCE,
      origin: 'staff',
      limit: 60,
      onCampaigns: ['111', '222'],
    });
    expect(sqlOf()).toContain('("madison_events"."campaign_id" is null or "madison_events"."campaign_id" in ($3, $4))');
    expect(statements[0].values.slice(0, 4)).toEqual(['w', '1234567890', '111', '222']);
    statements = [];
    await listChangesByOrigin(fakeDb(), {
      workspaceId: 'w',
      customerId: '1234567890',
      since: SINCE,
      origin: 'staff',
      limit: 60,
      onCampaigns: [],
    });
    expect(sqlOf()).toContain('("madison_events"."campaign_id" is null or false)');
  });
  it('listStaffChangedCampaignIds names each campaign a person changed since a time, once', async () => {
    rows = [['111'], [null], ['222']];
    expect(await listStaffChangedCampaignIds(fakeDb(), { workspaceId: 'w', customerId: '1234567890', since: SINCE })).toEqual([
      '111',
      '222',
    ]);
    expect(sqlOf()).toContain('"madison_events"."at" >= $3 and "madison_events"."type" = $4 and case when');
    expect(sqlOf()).toContain(`= $20) and "madison_events"."campaign_id" is not null) group by "madison_events"."campaign_id"`);
    expect(statements[0].values).toContain('staff');
  });
  it('listChangeValues names what a menu can offer among the account changes, most frequent first', async () => {
    rows = [['agency@example.com'], ['mia@example.com']];
    expect(await listChangeValues(fakeDb(), { ...filter({ since: null }), facet: 'actor' })).toEqual([
      'agency@example.com',
      'mia@example.com',
    ]);
    expect(sqlOf()).toContain(
      '"madison_events"."type" = $3) and "madison_events"."actor" is not null) group by "madison_events"."actor" order by count(*) desc, "madison_events"."actor"',
    );
    await listChangeValues(fakeDb(), { ...filter({ since: null }), facet: 'client' });
    expect(sqlOf(1)).toContain(`group by "madison_events"."details"->'change'->>'client'`);
  });
  it('listEventScopes reads each distinct campaign and ad group an event names', async () => {
    rows = [['111', '222']];
    expect(await listEventScopes(fakeDb(), { workspaceId: 'w', customerId: '1234567890' })).toEqual([
      { campaignId: '111', adGroupId: '222' },
    ]);
    expect(sqlOf()).toContain(
      '"madison_events"."campaign_id" is not null) group by "madison_events"."campaign_id", "madison_events"."ad_group_id"',
    );
  });
});

describe('report sweeps', () => {
  it('lists finished runs that built a report since a date, newest first', async () => {
    const since = new Date('2026-02-03T08:00:00Z');
    await listReportSweeps(fakeDb(), { workspaceId: 'w', customerId: '1234567890', since, limit: 5 });
    expect(sqlOf()).toContain(
      '"madison_sweeps"."status" = $3 and "madison_sweeps"."report" is not null and "madison_sweeps"."started_at" >= $4',
    );
    expect(sqlOf()).toContain('order by "madison_sweeps"."started_at" desc, "madison_sweeps"."id" desc limit $5');
    expect(sqlOf()).not.toContain('"summary"');
    expect(statements[0].values).toEqual(['w', '1234567890', 'ok', since.toISOString(), 5]);
  });
  it('lists them all with no date', async () => {
    await listReportSweeps(fakeDb(), { workspaceId: 'w', customerId: '1234567890', since: null, limit: 5 });
    expect(sqlOf()).not.toContain('"started_at" >=');
    expect(statements[0].values).toEqual(['w', '1234567890', 'ok', 5]);
  });
});

describe('reads by id', () => {
  it('ask the database nothing for an empty page', async () => {
    expect(await findFindingsByIds(fakeDb(), { workspaceId: 'w', ids: [] })).toEqual([]);
    expect(statements).toEqual([]);
  });
});
