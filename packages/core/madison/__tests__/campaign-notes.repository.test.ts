import { beforeEach, describe, expect, it } from 'vitest';
import { listNotes, setStaffNote, upsertMadisonNote } from '../repositories/campaign-notes.repository';
import { fakeDb, normalize, type Statement } from './fake-db';

const NOW = new Date('2026-10-16T10:07:00Z');
let statements: Statement[];
const sqlOf = (index = 0) => normalize(statements[index].text);
const updateClauseOf = (index = 0) => sqlOf(index).split('do update set')[1].split(' returning ')[0];

beforeEach(() => {
  statements = [];
});

describe('listNotes', () => {
  it('reads every noted campaign, or only the ones named', async () => {
    await listNotes(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c' });
    expect(sqlOf()).toContain(
      'where ("madison_campaign_notes"."workspace_id" = $1 and "madison_campaign_notes"."customer_id" = $2) order by "madison_campaign_notes"."campaign_id" asc',
    );
    await listNotes(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', campaignIds: ['111', '222'] });
    expect(sqlOf(1)).toContain('"madison_campaign_notes"."campaign_id" in ($3, $4)');
    expect(await listNotes(fakeDb({ statements }), { workspaceId: 'w', customerId: 'c', campaignIds: [] })).toEqual([]);
    expect(statements).toHaveLength(2);
  });
});

describe('upsertMadisonNote', () => {
  it("replaces Madison's note on the campaign and leaves the staff note alone", async () => {
    await upsertMadisonNote(fakeDb({ statements }), {
      workspaceId: 'w',
      customerId: 'c',
      campaignId: '111',
      campaignName: 'Brand',
      note: 'Brand defence.',
      now: NOW,
    });
    expect(sqlOf()).toContain('on conflict ("workspace_id","customer_id","campaign_id") do update set "campaign_name" = $');
    expect(updateClauseOf()).toContain('"madison_note" = $');
    expect(updateClauseOf()).not.toContain('"staff_note"');
    expect(statements[0].values).toEqual(expect.arrayContaining(['w', 'c', '111', 'Brand', 'Brand defence.']));
  });
});

describe('setStaffNote', () => {
  it("sets the staff note, who wrote it and when, and leaves Madison's note alone", async () => {
    await setStaffNote(fakeDb({ statements }), {
      workspaceId: 'w',
      customerId: 'c',
      campaignId: '111',
      campaignName: 'Brand',
      note: null,
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(sqlOf()).toContain('on conflict ("workspace_id","customer_id","campaign_id") do update set');
    expect(updateClauseOf()).toContain('"staff_note" = $');
    expect(updateClauseOf()).toContain('"staff_note_by" = $');
    expect(updateClauseOf()).not.toContain('"madison_note"');
    expect(sqlOf()).toContain('returning');
    expect(statements[0].values).toEqual(expect.arrayContaining(['mia@example.com', NOW.toISOString()]));
  });
});
