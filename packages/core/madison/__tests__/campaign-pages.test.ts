import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listScorecardSeries: vi.fn(),
  listLiveProblems: vi.fn(),
  listNotes: vi.fn(),
  setStaffNote: vi.fn(),
  listFeedItems: vi.fn(),
  listLatestReviews: vi.fn(),
  findLatestSnapshot: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/scorecards.repository', () => ({ listScorecardSeries: h.listScorecardSeries }));
vi.mock('../repositories/findings.repository', () => ({ listLiveProblems: h.listLiveProblems }));
vi.mock('../repositories/campaign-notes.repository', () => ({ listNotes: h.listNotes, setStaffNote: h.setStaffNote }));
vi.mock('../repositories/feed-items.repository', () => ({ listFeedItems: h.listFeedItems }));
vi.mock('../repositories/reviews.repository', async (original) => ({
  ...(await original<typeof import('../repositories/reviews.repository')>()),
  listLatestReviews: h.listLatestReviews,
}));
vi.mock('../repositories/snapshots.repository', () => ({ findLatestSnapshot: h.findLatestSnapshot }));

import { readCampaign } from '../feed/read-campaign';
import { setCampaignNote } from '../services/set-campaign-note';

const NOW = new Date('2026-10-08T17:30:00Z');
const DB = { fake: true };
const CUSTOMER = '1234567890';
const week = (overrides: Record<string, unknown> = {}) => ({
  spend: 700,
  impressions: 7000,
  clicks: 350,
  conversions: 7,
  cpa: 100,
  ctr: 0.05,
  ...overrides,
});
const scorecard = (overrides: Record<string, unknown> = {}) => ({
  id: 'sc1',
  customerId: CUSTOMER,
  campaignId: 'c1',
  date: '2026-10-06',
  campaignName: 'Bike bags',
  channelType: 'SEARCH',
  day: { spend: 100, impressions: 1000, clicks: 50, conversions: 1 },
  windows: { w0: week(), w1: week({ spend: 500, conversions: 10, cpa: 50 }), w2: week() },
  cpa: { baseline: { median: 50, mad: 5, n: 8 }, vsBaseline: 2 },
  efficiency: { conversionShare: 0.5, spendShare: 0.4, index: 1.25 },
  impressionShare: null,
  adStrength: { EXCELLENT: 0, GOOD: 1, AVERAGE: 0, POOR: 0, UNSPECIFIED: 0 },
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const finding = (overrides: Record<string, unknown> = {}) => ({
  id: 'f1',
  customerId: CUSTOMER,
  key: 'spend-pace:campaign:c1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 't',
  scope: { campaignId: 'c1', campaignName: 'Bike bags' },
  severity: 'warn',
  state: 'open',
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  occurrences: 2,
  resolvedAt: null,
  snoozedUntil: null,
  ackedBy: null,
  evidence: { hour: 17, spentSoFar: 90, baselineSoFar: 50, ratio: 1.8 },
  baseline: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const note = (overrides: Record<string, unknown> = {}) => ({
  customerId: CUSTOMER,
  campaignId: 'c1',
  campaignName: 'Bike bags',
  staffNote: 'Seasonal push',
  staffNoteBy: 'mia@example.com',
  staffNoteAt: NOW,
  madisonNote: null,
  madisonNoteAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.listLiveProblems.mockResolvedValue([]);
  h.listNotes.mockResolvedValue([]);
  h.listFeedItems.mockResolvedValue([]);
  h.listLatestReviews.mockResolvedValue(new Map());
});

describe('readCampaign', () => {
  it('reads the campaign name from 90 days of scorecards, the notes, the open problems and the feed items of the campaign', async () => {
    h.listScorecardSeries.mockResolvedValue([scorecard({ id: 'old', date: '2026-10-05', campaignName: 'Brand' }), scorecard()]);
    h.listLiveProblems.mockResolvedValue([finding(), finding({ id: 'f3', scope: { campaignId: 'c9' } })]);
    h.listNotes.mockResolvedValue([note()]);
    h.listFeedItems.mockResolvedValue([
      { id: 'i1', kind: 'alert', importance: 'high', title: 'Bike bags is pacing fast', period: '2026-10-08', publishedAt: NOW },
    ]);
    const detail = await readCampaign({ workspaceId: 'zernio', campaignId: 'c1', now: NOW });
    expect(h.listScorecardSeries).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      campaignId: 'c1',
      since: '2026-07-10',
    });
    expect(h.listNotes).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', customerId: CUSTOMER, campaignIds: ['c1'] });
    expect(h.listFeedItems).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      since: null,
      campaignId: 'c1',
      limit: 20,
      offset: 0,
    });
    expect(h.listLatestReviews).toHaveBeenCalledWith(DB, { workspaceId: 'zernio', findingIds: ['f1'] });
    expect(detail).toMatchObject({
      campaignId: 'c1',
      campaignName: 'Bike bags',
      notes: {
        staffNote: 'Seasonal push',
        staffNoteBy: 'mia@example.com',
        staffNoteAt: NOW.toISOString(),
        madisonNote: null,
        madisonNoteAt: null,
      },
      feedItems: [{ id: 'i1', kind: 'alert', publishedAt: NOW.toISOString() }],
    });
    expect(detail?.signals.map((signal) => [signal.id, signal.headline])).toEqual([['f1', 'Bike bags is spending much faster than usual']]);
  });
  it('still describes a campaign that only has an open problem, and nothing for one never recorded', async () => {
    h.listScorecardSeries.mockResolvedValue([]);
    h.listLiveProblems.mockResolvedValue([finding()]);
    const detail = await readCampaign({ workspaceId: 'zernio', campaignId: 'c1', now: NOW });
    expect(detail).toMatchObject({ campaignName: 'Bike bags', notes: { staffNote: null } });
    expect(await readCampaign({ workspaceId: 'zernio', campaignId: 'c9', now: NOW })).toBeNull();
    expect(h.listLatestReviews).toHaveBeenCalledTimes(1);
  });
});

describe('setCampaignNote', () => {
  it('writes the note under the campaign name the last snapshot knows, and clears it when empty', async () => {
    h.findLatestSnapshot.mockResolvedValue({ id: 'snap', takenAt: NOW, payload: { campaigns: [{ id: 'c1', name: 'Bike bags' }] } });
    h.setStaffNote.mockResolvedValue(note());
    const notes = await setCampaignNote({
      workspaceId: 'zernio',
      campaignId: 'c1',
      note: 'Seasonal push',
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(h.setStaffNote).toHaveBeenCalledWith(DB, {
      workspaceId: 'zernio',
      customerId: CUSTOMER,
      campaignId: 'c1',
      campaignName: 'Bike bags',
      note: 'Seasonal push',
      actor: 'mia@example.com',
      now: NOW,
    });
    expect(notes).toEqual({
      staffNote: 'Seasonal push',
      staffNoteBy: 'mia@example.com',
      staffNoteAt: NOW.toISOString(),
      madisonNote: null,
      madisonNoteAt: null,
    });
    h.findLatestSnapshot.mockResolvedValue(null);
    await setCampaignNote({ workspaceId: 'zernio', campaignId: 'c2', note: '', actor: 'mia@example.com', now: NOW });
    expect(h.setStaffNote).toHaveBeenLastCalledWith(DB, expect.objectContaining({ campaignId: 'c2', campaignName: null, note: null }));
  });
});
