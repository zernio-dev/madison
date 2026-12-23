import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';

// Ported from Zernio's route tests (outside chat).
const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  listFeed: vi.fn(),
  listStream: vi.fn(),
  dismissStreamItems: vi.fn(),
  setStreamFeedback: vi.fn(),
  requestReview: vi.fn(),
  listProblems: vi.fn(),
  clearSignals: vi.fn(),
  requestSignalReview: vi.fn(),
  listHistory: vi.fn(),
  listChanges: vi.fn(),
  exportChanges: vi.fn(),
  listJobs: vi.fn(),
  listKeywordAudits: vi.fn(),
  listKeywordItems: vi.fn(),
  requestKeywordAudit: vi.fn(),
  readCampaign: vi.fn(),
  setCampaignNote: vi.fn(),
  readReportCampaigns: vi.fn(),
}));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
/** The last weekly run, which a press while it runs answers with. */
const weekly = vi.hoisted(() => ({ latest: {} as { weekly?: { startedAt: Date } } }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/sweeps.repository', async (original) => ({
  ...(await original<object>()),
  findLatestSweepsPerKind: async () => weekly,
}));
vi.mock('@madison/core/madison', async () => {
  const { requireStaffApi: _guard, ...services } = h;
  return {
    ...(await vi.importActual<typeof import('@madison/core/madison/schemas')>('@madison/core/madison/schemas')),
    // The sweep runs for real against a mocked fetch: its relay rules are the contract.
    requestSweep: (
      await vi.importActual<typeof import('@madison/core/madison/services/request-sweep')>('@madison/core/madison/services/request-sweep')
    ).requestSweep,
    ...services,
  };
});

import { POST as reviewAlert } from '../alerts/[id]/review/route';
import { PATCH as patchNote } from '../campaigns/[id]/note/route';
import { GET as readCampaignRoute } from '../campaigns/[id]/route';
import { GET as exportChangesRoute } from '../changes/export/route';
import { GET as listChangesRoute } from '../changes/route';
import { GET as feed } from '../feed/route';
import { POST as reviewSignal } from '../findings/[id]/review/route';
import { POST as clearSignalsRoute } from '../findings/clear/route';
import { GET as history } from '../history/route';
import { GET as jobs } from '../jobs/route';
import { POST as reviewKeywordAudit } from '../keyword-audits/[id]/review/route';
import { GET as keywordAudits } from '../keyword-audits/route';
import { GET as keywordItems } from '../keyword-items/route';
import { GET as problems } from '../problems/route';
import { GET as reportCampaigns } from '../reports/[id]/campaigns/route';
import { POST as feedback } from '../stream/[id]/feedback/route';
import { POST as dismiss } from '../stream/dismiss/route';
import { GET as stream } from '../stream/route';
import { POST as sweep } from '../sweep/route';

const WORKSPACE = 'zernio';
const STAFF = { userId: 'u1', email: 'mia@example.com', name: 'Mia', image: null, workspaceId: WORKSPACE };
const ID = '65f0000000000000000000a1';
const JOB_ID = '65f0000000000000000000a2';
const BASE = 'https://madison.test/api';
/** A change comes from a page of the app. */
const PAGE = { host: 'madison.test', origin: 'https://madison.test' };
const segment = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (path: string) => new NextRequest(`${BASE}${path}`);
const json = (path: string, body: unknown, method = 'POST') =>
  new NextRequest(`${BASE}${path}`, { method, headers: { ...PAGE, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const signedOut = () => new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in with Zernio first' });
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue(STAFF);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('every route', () => {
  const calls: [string, () => Promise<Response>][] = [
    ['feed', () => feed(get('/feed'))],
    ['stream', () => stream(get('/stream'))],
    ['stream/dismiss', () => dismiss(json('/stream/dismiss', {}))],
    // Bad ids and bodies on purpose: a 401, not a 400, proves the staff check runs before any parsing.
    ['stream/feedback', () => feedback(json('/stream/latest/feedback', { feedback: 'maybe' }), segment('latest'))],
    ['alerts/review', () => reviewAlert(new Request(`${BASE}/alerts/latest/review`, { method: 'POST', headers: PAGE }), segment('latest'))],
    ['problems', () => problems(get('/problems?days=0'))],
    ['findings/clear', () => clearSignalsRoute(json('/findings/clear', {}))],
    ['findings/review', () => reviewSignal(new Request(`${BASE}/findings/${ID}/review`, { method: 'POST', headers: PAGE }), segment(ID))],
    ['history', () => history(get('/history'))],
    ['changes', () => listChangesRoute(get('/changes'))],
    ['changes/export', () => exportChangesRoute(get('/changes/export'))],
    ['jobs', () => jobs(get('/jobs'))],
    ['keyword-audits', () => keywordAudits(get('/keyword-audits'))],
    [
      'keyword-audits/review',
      () => reviewKeywordAudit(new Request(`${BASE}/keyword-audits/${ID}/review`, { method: 'POST', headers: PAGE }), segment(ID)),
    ],
    ['keyword-items', () => keywordItems(get('/keyword-items'))],
    ['campaigns', () => readCampaignRoute(get('/campaigns/brand'), segment('brand'))],
    ['campaigns/note', () => patchNote(json('/campaigns/20000000001/note', { staffNote: 'x' }, 'PATCH'), segment('20000000001'))],
    ['sweep', () => sweep(json('/sweep', { kind: 'monthly' }))],
    ['reports/campaigns', () => reportCampaigns(new Request(`${BASE}/reports/${ID}/campaigns`), segment(ID))],
  ];
  it.each(calls)('%s answers 401 as JSON to a logged-out caller and touches nothing', async (_name, call) => {
    vi.stubGlobal('fetch', fetchMock);
    h.requireStaffApi.mockRejectedValue(signedOut());
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ error: 'Log in with Zernio first' });
    const { requireStaffApi: _guard, ...services } = h;
    for (const service of Object.values(services)) expect(service).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/feed', () => {
  it('answers private uncached JSON for the workspace', async () => {
    h.listFeed.mockResolvedValue({ generatedAt: '2026-10-08T10:00:00Z' });
    const response = await feed(get('/feed'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ generatedAt: '2026-10-08T10:00:00Z' });
    expect(h.listFeed).toHaveBeenCalledWith({ workspaceId: WORKSPACE, platform: undefined });
  });
  it('reads one platform when the query names it, and 400s an unknown one', async () => {
    h.listFeed.mockResolvedValue({});
    await feed(get('/feed?platform=meta'));
    expect(h.listFeed).toHaveBeenCalledWith({ workspaceId: WORKSPACE, platform: 'meta' });
    h.listFeed.mockClear();
    expect((await feed(get('/feed?platform=tiktok'))).status).toBe(400);
    expect(h.listFeed).not.toHaveBeenCalled();
  });
});

describe('the stream', () => {
  it('defaults to the first 25 of the last 30 days', async () => {
    h.listStream.mockResolvedValue({ items: [], total: 0 });
    expect((await stream(get('/stream'))).status).toBe(200);
    expect(h.listStream).toHaveBeenCalledWith({ workspaceId: WORKSPACE, days: 30, limit: 25, skip: 0 });
  });
  it('passes the kinds, the importance, the campaign, the window and the page', async () => {
    h.listStream.mockResolvedValue({ items: [], total: 0 });
    expect(
      (
        await stream(
          get('/stream?kind=brief,weekly&importance=high&campaignId=20000000001&days=all&timeZone=America/New_York&limit=50&skip=25'),
        )
      ).status,
    ).toBe(200);
    expect(h.listStream).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      kind: ['brief', 'weekly'],
      importance: 'high',
      campaignId: '20000000001',
      days: 'all',
      timeZone: 'America/New_York',
      limit: 50,
      skip: 25,
    });
  });
  it.each(['?kind=memo', '?kind=alert,memo', '?importance=urgent', '?campaignId=brand', '?days=0', '?limit=101', '?skip=-1'])(
    'rejects %s before reading',
    async (query) => {
      expect((await stream(get(`/stream${query}`))).status).toBe(400);
      expect(h.listStream).not.toHaveBeenCalled();
    },
  );
  it('clears items with the staff email and answers the ids that changed', async () => {
    h.dismissStreamItems.mockResolvedValue([ID]);
    const response = await dismiss(json('/stream/dismiss', { ids: [ID], dismissed: true }));
    expect(await response.json()).toEqual({ ids: [ID] });
    expect(h.dismissStreamItems).toHaveBeenCalledWith({ workspaceId: WORKSPACE, ids: [ID], dismissed: true, actor: 'mia@example.com' });
  });
  it.each([
    [{}],
    [{ ids: [], dismissed: true }],
    [{ ids: ['latest'], dismissed: true }],
    [{ ids: [ID], dismissed: 'yes' }],
    [{ ids: Array(101).fill(ID), dismissed: true }],
  ])('400s the dismiss body %j', async (body) => {
    expect((await dismiss(json('/stream/dismiss', body))).status).toBe(400);
    expect(h.dismissStreamItems).not.toHaveBeenCalled();
  });
  it('sets feedback with the staff email, and no note when the note is blank', async () => {
    h.setStreamFeedback.mockResolvedValue({ id: ID, feedback: 'agree' });
    const response = await feedback(json(`/stream/${ID}/feedback`, { feedback: 'agree', note: '  ' }), segment(ID));
    expect(await response.json()).toEqual({ item: { id: ID, feedback: 'agree' } });
    expect(h.setStreamFeedback).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      itemId: ID,
      feedback: 'agree',
      note: null,
      actor: 'mia@example.com',
    });
    await feedback(json(`/stream/${ID}/feedback`, { feedback: 'disagree', note: 'Raised on purpose' }), segment(ID));
    expect(h.setStreamFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ feedback: 'disagree', note: 'Raised on purpose' }));
  });
  it('400s bad feedback and a malformed id, 404s an item core does not find in the workspace', async () => {
    for (const body of [{}, { feedback: 'maybe' }, { feedback: 'agree', note: 'x'.repeat(2001) }]) {
      expect((await feedback(json(`/stream/${ID}/feedback`, body), segment(ID))).status).toBe(400);
    }
    expect((await feedback(json('/stream/latest/feedback', { feedback: 'agree' }), segment('latest'))).status).toBe(400);
    expect(h.setStreamFeedback).not.toHaveBeenCalled();
    h.setStreamFeedback.mockResolvedValue(null);
    expect((await feedback(json(`/stream/${ID}/feedback`, { feedback: 'agree' }), segment(ID))).status).toBe(404);
  });
});

describe('reviews Madison runs on request', () => {
  type Review = [what: string, post: (id: string) => Promise<Response>, service: ReturnType<typeof vi.fn>, args: Record<string, string>];
  const routes: Review[] = [
    [
      'alert',
      (id) => reviewAlert(new Request(`${BASE}/alerts/${id}/review`, { method: 'POST', headers: PAGE }), segment(id)),
      h.requestReview,
      { itemId: ID },
    ],
    [
      'signal',
      (id) => reviewSignal(new Request(`${BASE}/findings/${id}/review`, { method: 'POST', headers: PAGE }), segment(id)),
      h.requestSignalReview,
      { findingId: ID },
    ],
    [
      'keyword audit',
      (id) => reviewKeywordAudit(new Request(`${BASE}/keyword-audits/${id}/review`, { method: 'POST', headers: PAGE }), segment(id)),
      h.requestKeywordAudit,
      { auditId: ID },
    ],
  ];
  it.each(routes)('a %s review answers 202 with the job, in the workspace', async (_what, post, service, args) => {
    service.mockResolvedValue({ jobId: JOB_ID });
    const response = await post(ID);
    expect(response.status).toBe(202);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ jobId: JOB_ID });
    expect(service).toHaveBeenCalledWith({ workspaceId: WORKSPACE, ...args });
  });
  it.each(routes)('a %s review 400s a foreign id and relays a 404 and a 409', async (_what, post, service) => {
    expect((await post('latest')).status).toBe(400);
    expect(service).not.toHaveBeenCalled();
    service.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' }));
    expect((await post(ID)).status).toBe(404);
    service.mockRejectedValueOnce(new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message: 'Already running' }));
    expect((await post(ID)).status).toBe(409);
  });
});

describe('signals', () => {
  it('defaults to the first 25 of the last 7 days', async () => {
    h.listProblems.mockResolvedValue({ items: [], total: 0 });
    expect((await problems(get('/problems'))).status).toBe(200);
    expect(h.listProblems).toHaveBeenCalledWith({ workspaceId: WORKSPACE, days: 7, limit: 25, skip: 0 });
  });
  it('passes the window, the page, the scope, the severity and the check', async () => {
    h.listProblems.mockResolvedValue({ items: [], total: 0 });
    expect(
      (
        await problems(
          get(
            '/problems?days=30&campaignId=20000000001&adGroupId=100000000001&severity=critical&checkKey=cpc-drift&timeZone=America/New_York&limit=50&skip=100',
          ),
        )
      ).status,
    ).toBe(200);
    expect(h.listProblems).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      days: 30,
      campaignId: '20000000001',
      adGroupId: '100000000001',
      severity: 'critical',
      checkKey: 'cpc-drift',
      timeZone: 'America/New_York',
      limit: 50,
      skip: 100,
    });
  });
  it('accepts all time as a window', async () => {
    h.listProblems.mockResolvedValue({ items: [], total: 0 });
    expect((await problems(get('/problems?days=all'))).status).toBe(200);
    expect(h.listProblems).toHaveBeenCalledWith(expect.objectContaining({ days: 'all' }));
  });
  it.each([
    '?days=0',
    '?days=91',
    '?days=1.5',
    '?days=ever',
    '?limit=0',
    '?limit=101',
    '?limit=2.5',
    '?skip=-1',
    '?campaignId=brand',
    '?adGroupId=1;drop',
    '?severity=high',
    '?checkKey=nope',
  ])('rejects %s before reading', async (query) => {
    expect((await problems(get(`/problems${query}`))).status).toBe(400);
    expect(h.listProblems).not.toHaveBeenCalled();
  });
  it('clears signals with the staff email and 400s a bad body', async () => {
    h.clearSignals.mockResolvedValue([ID]);
    const response = await clearSignalsRoute(json('/findings/clear', { ids: [ID], cleared: true }));
    expect(await response.json()).toEqual({ ids: [ID] });
    expect(h.clearSignals).toHaveBeenCalledWith({ workspaceId: WORKSPACE, ids: [ID], cleared: true, actor: 'mia@example.com' });
    h.clearSignals.mockClear();
    expect((await clearSignalsRoute(json('/findings/clear', { ids: ['latest'], cleared: true }))).status).toBe(400);
    expect((await clearSignalsRoute(json('/findings/clear', { ids: Array(101).fill(ID), cleared: true }))).status).toBe(400);
    expect(h.clearSignals).not.toHaveBeenCalled();
  });
  it('pages the history, which refuses account changes', async () => {
    h.listHistory.mockResolvedValue({ items: [], total: 0 });
    await history(get('/history?type=resolved&severity=warn'));
    expect(h.listHistory).toHaveBeenCalledWith({ workspaceId: WORKSPACE, days: 7, type: 'resolved', severity: 'warn', limit: 25, skip: 0 });
    h.listHistory.mockClear();
    expect((await history(get('/history?type=change'))).status).toBe(400);
    expect((await history(get('/history?limit=500'))).status).toBe(400);
    expect(h.listHistory).not.toHaveBeenCalled();
  });
});

describe('account changes', () => {
  it('pages the changes of one person under the dates and campaign picked', async () => {
    h.listChanges.mockResolvedValue({ items: [], total: 0 });
    expect((await listChangesRoute(get('/changes?days=30&campaignId=20000000001&actor=mia%40example.com&limit=50&skip=50'))).status).toBe(
      200,
    );
    expect(h.listChanges).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      days: 30,
      campaignId: '20000000001',
      actor: 'mia@example.com',
      limit: 50,
      skip: 50,
    });
  });
  it('narrows by what was changed, how, through which tool, and to budget or bidding changes only', async () => {
    h.listChanges.mockResolvedValue({ items: [], total: 0 });
    await listChangesRoute(get('/changes?resourceType=CAMPAIGN_BUDGET&operation=UPDATE&client=GOOGLE_ADS_WEB_CLIENT&movesSpend=true'));
    expect(h.listChanges).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      days: 7,
      resourceType: 'CAMPAIGN_BUDGET',
      operation: 'UPDATE',
      client: 'GOOGLE_ADS_WEB_CLIENT',
      movesSpend: true,
      limit: 25,
      skip: 0,
    });
    expect((await listChangesRoute(get('/changes?client=SEARCH_ADS_360_SYNC'))).status).toBe(200);
    expect((await listChangesRoute(get('/changes?resourceType=campaign%20budget'))).status).toBe(400);
    expect((await listChangesRoute(get('/changes?movesSpend=yes'))).status).toBe(400);
  });
  it('has no severity to filter by: an account change is not graded', async () => {
    h.listChanges.mockResolvedValue({ items: [], total: 0 });
    await listChangesRoute(get('/changes?severity=warn'));
    expect(h.listChanges).toHaveBeenCalledWith({ workspaceId: WORKSPACE, days: 7, limit: 25, skip: 0 });
  });
  it('reads the old origin name google as platform, and 400s an unknown one', async () => {
    h.listChanges.mockResolvedValue({ items: [], total: 0 });
    await listChangesRoute(get('/changes?origin=google'));
    expect(h.listChanges).toHaveBeenCalledWith(expect.objectContaining({ origin: 'platform' }));
    expect((await listChangesRoute(get('/changes?origin=agency'))).status).toBe(400);
    expect((await listChangesRoute(get('/changes?actor='))).status).toBe(400);
  });
  it('exports the whole list as a CSV file to save, never a page of it', async () => {
    h.exportChanges.mockResolvedValue('Date & time,User\r\n');
    const response = await exportChangesRoute(get('/changes/export?days=all&actor=mia%40example.com&movesSpend=true&limit=5&skip=10'));
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="madison-changes-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).toBe('Date & time,User\r\n');
    expect(h.exportChanges).toHaveBeenCalledWith({ workspaceId: WORKSPACE, days: 'all', actor: 'mia@example.com', movesSpend: true });
    h.exportChanges.mockClear();
    expect((await exportChangesRoute(get('/changes/export?days=0'))).status).toBe(400);
    expect(h.exportChanges).not.toHaveBeenCalled();
    // A list that breaks off is an error, never a file.
    h.exportChanges.mockRejectedValueOnce(new Error('the database went away'));
    const broken = await exportChangesRoute(get('/changes/export?days=all'));
    expect([broken.status, broken.headers.get('Content-Disposition')]).toEqual([500, null]);
    expect(broken.headers.get('Content-Type')).toContain('application/json');
  });
});

describe('runs and keywords', () => {
  it('lists the last week of jobs and rejects a page out of bounds', async () => {
    h.listJobs.mockResolvedValue({ items: [], total: 0 });
    expect((await jobs(get('/jobs'))).status).toBe(200);
    expect(h.listJobs).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      days: 7,
      platform: undefined,
      timeZone: undefined,
      limit: 25,
      skip: 0,
    });
    await jobs(get('/jobs?limit=50&skip=100&days=30&platform=meta&timeZone=America/New_York'));
    expect(h.listJobs).toHaveBeenLastCalledWith({
      workspaceId: WORKSPACE,
      days: 30,
      platform: 'meta',
      timeZone: 'America/New_York',
      limit: 50,
      skip: 100,
    });
    expect((await jobs(get('/jobs?limit=101'))).status).toBe(400);
  });
  it('lists keyword audits and their items in the workspace', async () => {
    h.listKeywordAudits.mockResolvedValue({ items: [] });
    h.listKeywordItems.mockResolvedValue({ items: [], total: 0 });
    expect((await keywordAudits(get('/keyword-audits'))).status).toBe(200);
    expect(h.listKeywordAudits).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE }));
    expect((await keywordItems(get(`/keyword-items?auditId=${ID}&kind=keyword`))).status).toBe(200);
    expect(h.listKeywordItems).toHaveBeenCalledWith({ workspaceId: WORKSPACE, auditId: ID, kind: 'keyword', limit: 25, skip: 0 });
    h.listKeywordItems.mockClear();
    expect((await keywordItems(get('/keyword-items'))).status).toBe(400);
    expect((await keywordItems(get(`/keyword-items?auditId=${ID}&limit=500`))).status).toBe(400);
    expect(h.listKeywordItems).not.toHaveBeenCalled();
  });
});

describe('campaigns and reports', () => {
  it('reads a campaign by its ad platform id, on the platform the query names', async () => {
    h.readCampaign.mockResolvedValue({ campaignId: '20000000001' });
    const response = await readCampaignRoute(get('/campaigns/20000000001'), segment('20000000001'));
    expect(response.status).toBe(200);
    expect(h.readCampaign).toHaveBeenCalledWith({ workspaceId: WORKSPACE, campaignId: '20000000001', platform: undefined });
    await readCampaignRoute(get('/campaigns/120000000000000001?platform=meta'), segment('120000000000000001'));
    expect(h.readCampaign).toHaveBeenLastCalledWith({ workspaceId: WORKSPACE, campaignId: '120000000000000001', platform: 'meta' });
  });
  it('400s a bad id or platform before reading, and 404s a campaign Madison has nothing on', async () => {
    const bad = await readCampaignRoute(get('/campaigns/brand'), segment('brand'));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ param: 'id' });
    expect((await readCampaignRoute(get('/campaigns/1?platform=tiktok'), segment('1'))).status).toBe(400);
    expect(h.readCampaign).not.toHaveBeenCalled();
    h.readCampaign.mockResolvedValue(null);
    expect((await readCampaignRoute(get('/campaigns/1'), segment('1'))).status).toBe(404);
  });
  it('writes the trimmed note with the staff email, clears it with null, and 400s a bad one', async () => {
    const notes = { staffNote: 'Seasonal push' };
    h.setCampaignNote.mockResolvedValue(notes);
    const response = await patchNote(
      json('/campaigns/20000000001/note', { staffNote: '  Seasonal push ' }, 'PATCH'),
      segment('20000000001'),
    );
    expect(await response.json()).toEqual({ notes });
    expect(h.setCampaignNote).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      campaignId: '20000000001',
      platform: undefined,
      note: 'Seasonal push',
      actor: 'mia@example.com',
    });
    await patchNote(json('/campaigns/20000000001/note', { staffNote: null }, 'PATCH'), segment('20000000001'));
    expect(h.setCampaignNote).toHaveBeenLastCalledWith(expect.objectContaining({ note: null }));
    h.setCampaignNote.mockClear();
    expect((await patchNote(json('/campaigns/brand/note', { staffNote: 'x' }, 'PATCH'), segment('brand'))).status).toBe(400);
    expect((await patchNote(json('/campaigns/1/note', {}, 'PATCH'), segment('1'))).status).toBe(400);
    expect((await patchNote(json('/campaigns/1/note', { staffNote: 'x'.repeat(2001) }, 'PATCH'), segment('1'))).status).toBe(400);
    expect(h.setCampaignNote).not.toHaveBeenCalled();
  });
  it('answers the campaigns of a report, 400 on a foreign id, 404 when the workspace has no such report', async () => {
    h.readReportCampaigns.mockResolvedValue({ date: '2026-10-06', rows: [] });
    const response = await reportCampaigns(new Request(`${BASE}/reports/${ID}/campaigns`), segment(ID));
    expect(await response.json()).toEqual({ date: '2026-10-06', rows: [] });
    expect(h.readReportCampaigns).toHaveBeenCalledWith({ workspaceId: WORKSPACE, sweepId: ID });
    expect((await reportCampaigns(new Request(`${BASE}/reports/latest/campaigns`), segment('latest'))).status).toBe(400);
    h.readReportCampaigns.mockResolvedValue(null);
    expect((await reportCampaigns(new Request(`${BASE}/reports/${ID}/campaigns`), segment(ID))).status).toBe(404);
  });
});

describe('POST /api/sweep', () => {
  const SCHEDULER = 'https://madison-scheduler.test';
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('MADISON_SCHEDULER_URL', `${SCHEDULER}/`);
    vi.stubEnv('CRON_SECRET', 'secret');
  });
  const body = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
  it('asks the scheduler for a sweep with the cron secret and relays its answer', async () => {
    const answer = { sweepId: 's1', status: 'ok', counts: { opened: 1, escalated: 0, resolved: 2, refreshed: 3 } };
    fetchMock.mockResolvedValue(Response.json(answer));
    const response = await sweep(json('/sweep', { kind: 'daily' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual(answer);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SCHEDULER}/sweep`);
    expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer secret');
    expect(body()).toEqual({ kind: 'daily' });
  });
  it.each([
    ['google', '1234567890'],
    ['meta', 'act_1234567890'],
  ])('sweeps only the %s account when that platform is in view', async (platform, customerId) => {
    fetchMock.mockResolvedValue(Response.json({ sweepId: 's2', status: 'ok', counts: null }));
    expect((await sweep(json('/sweep', { kind: 'hourly', platform }))).status).toBe(200);
    expect(body()).toEqual({ kind: 'hourly', customerId });
  });
  it.each([
    [{ kind: 'hourly', platform: 'tiktok' }, 'platform'],
    [{ kind: 'monthly' }, 'kind'],
    [{ platform: 'google' }, 'kind'],
  ])('400s %j on its field', async (input, param) => {
    const response = await sweep(json('/sweep', input));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'invalid_field_value', param });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('503s without the scheduler URL or the cron secret', async () => {
    vi.stubEnv('CRON_SECRET', '');
    const response = await sweep(json('/sweep', { kind: 'daily' }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'temporarily_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('answers with the run while a sweep of that kind runs, relays a 409 with none, and 502s another error or no answer', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'running' }, { status: 409 }));
    const running = await sweep(json('/sweep', { kind: 'weekly' }));
    expect(running.status).toBe(409);
    expect(await running.json()).toMatchObject({ code: 'temporarily_unavailable' });
    weekly.latest = { weekly: { startedAt: new Date('2026-12-21T14:07:00Z') } };
    fetchMock.mockResolvedValue(Response.json({ error: 'running' }, { status: 409 }));
    const known = await sweep(json('/sweep', { kind: 'weekly', platform: 'google' }));
    expect([known.status, await known.json()]).toEqual([200, { since: { google: '2026-12-21T14:07:00.000Z' } }]);
    fetchMock.mockResolvedValue(Response.json({ error: 'boom' }, { status: 500 }));
    const failed = await sweep(json('/sweep', { kind: 'hourly' }));
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ code: 'internal_error' });
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect((await sweep(json('/sweep', { kind: 'hourly' }))).status).toBe(502);
  });
});
