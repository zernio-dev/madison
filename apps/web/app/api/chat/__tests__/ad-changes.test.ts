import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  findChatSession: vi.fn(),
  findChatTitles: vi.fn(async (): Promise<{ id: string; title: string | null }[]> => []),
  placeAdChanges: vi.fn(),
  zernioReads: vi.fn(),
  roleOf: vi.fn(),
  recordAudit: vi.fn(),
  isCloudMode: vi.fn(),
}));
vi.mock('@/libs/auth/cloud-staff', () => ({ isCloudMode: h.isCloudMode }));
vi.mock('@/libs/auth', () => ({
  staffWorkspaceId: ({ workspaceId }: { workspaceId: string }) => workspaceId,
  requireStaffApi: h.requireStaffApi,
}));
vi.mock('@madison/core/madison/members/members', async () => {
  const { hasRight } = await vi.importActual<typeof import('@madison/core/madison/members/levels')>('@madison/core/madison/members/levels');
  return { memberHasRight: async (_db: object, ...[, who, right]: [string, object, 'approve']) => hasRight(await h.roleOf(who), right) };
});
vi.mock('@madison/core/madison/audit-log', () => ({ recordAudit: h.recordAudit }));
vi.mock('@madison/core/db/client', async (actual) => ({
  ...(await actual<object>()),
  withWorkspace: (_workspaceId: string, run: (db: object) => unknown) => run({}),
  // The request's workspace, as withRequestWorkspace sets it from the session.
  currentWorkspaceId: () => 'zernio',
}));
vi.mock('@madison/core/madison/workspaces', async (actual) => ({
  ...(await actual<object>()),
  withMadisonRequest: (_workspaceId: string, run: () => unknown) => run(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/chat.repository', () => ({
  findChatSession: h.findChatSession,
  findChatTitles: h.findChatTitles,
}));
vi.mock('@madison/core/ads/zernio-reads', () => ({ zernioReads: h.zernioReads }));
// The real chat backend and agent client, with `fetch` stubbed: these routes pass madison-agentd's answers on. In the cloud
// tests, a fake workspace object takes the backend's place (setCloudChatObjects).
vi.mock('@madison/core/madison', async () => {
  const { agentBackend } = await vi.importActual<typeof import('@madison/core/madison/chat/agent-backend')>(
    '@madison/core/madison/chat/agent-backend',
  );
  return { agentBackend };
});

import { fakeProviderError, fakeSecretsIn } from '@madison/errors/leaks';
import { AD_CHANGE_CALL_MS, setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';

import { POST as decide } from '../../ad-changes/[changeId]/route';
import { GET as listAdChanges } from '../sessions/[id]/ad-changes/route';

const STAFF = { userId: 'u1', email: 'mia@example.com', name: 'Mia', image: null, workspaceId: 'zernio' };
const SESSION_ID = '65f000000000000000000001';
const CHANGE_ID = '65f0000000000000000000c1';
const CHANGE = {
  id: CHANGE_ID,
  type: 'campaign_update',
  platform: 'google',
  adAccountId: '1234567890',
  targetId: '20000000001',
  targetName: 'Search',
  creates: false,
  createdAt: '2026-01-01T10:00:00.000Z',
  diff: [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }],
  // The page sends it back with an approve: without it every approve is refused.
  version: 'v1',
};
/** A change comes from a page of the app. */
const PAGE = { host: 'madison.test', origin: 'https://madison.test' };
const fetchMock = vi.fn<typeof fetch>();
const list = (id = SESSION_ID) =>
  listAdChanges(new NextRequest(`https://madison.test/api/chat/sessions/${id}/ad-changes`), { params: Promise.resolve({ id }) });
const decideChange = ({ changeId = CHANGE_ID, body }: { changeId?: string; body: unknown }) =>
  decide(
    new NextRequest(`https://madison.test/api/ad-changes/${changeId}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { ...PAGE, 'Content-Type': 'application/json' },
    }),
    { params: Promise.resolve({ changeId }) },
  );

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue(STAFF);
  h.findChatSession.mockResolvedValue({ id: SESSION_ID });
  h.zernioReads.mockReturnValue({ placeAdChanges: h.placeAdChanges });
  h.placeAdChanges.mockImplementation(async (changes: { targetId: string; targetName: string }[]) =>
    changes.map((change) => ({
      ...change,
      level: 'campaign',
      campaign: { id: change.targetId, name: change.targetName, status: 'ENABLED' },
      adGroup: null,
      ad: null,
      adAccountName: 'Example Ads',
    })),
  );
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('MADISON_AGENT_URL', 'https://madison.test/');
  vi.stubEnv('MADISON_AGENT_TOKEN', 'agent-token');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setCloudChatObjects(null);
});

describe('GET /api/chat/sessions/:id/ad-changes', () => {
  it('writes out a sign that turns the direction of a text, also when the changes are not placed', async () => {
    const turned = {
      ...CHANGE,
      targetName: 'Search \u202e321\u200e',
      diff: [{ field: 'places', before: null, after: [{ name: 'Riga \u2066(ID 1)' }], beforeAvailable: false }],
    };
    fetchMock.mockImplementation(async () => Response.json({ changes: [turned] }));
    const expected = expect.objectContaining({
      targetName: 'Search [U+202E]321[U+200E]',
      version: 'v1',
      campaign: expect.objectContaining({ name: 'Search [U+202E]321[U+200E]' }),
      diff: [{ field: 'places', before: null, after: [{ name: 'Riga [U+2066](ID 1)' }], beforeAvailable: false }],
    });
    expect((await (await list()).json()).changes).toEqual([expected]);
    h.placeAdChanges.mockRejectedValue(new Error('Zernio is down'));
    expect((await (await list()).json()).changes).toEqual([expected]);
  });

  it('keeps the mark of direction that a normal text in Hebrew has, and shows a space with no width', async () => {
    const names = ['\u05de\u05d1\u05e6\u05e2\u200f 50%', 'pay\u200bpal'];
    const diff = [{ field: 'headlines', before: null, after: names, beforeAvailable: false }];
    fetchMock.mockImplementation(async () => Response.json({ changes: [{ ...CHANGE, diff }] }));
    const [change] = (await (await list()).json()).changes;
    expect(change.diff[0].after).toEqual([names[0], 'pay[U+200B]pal']);
  });

  it('lists what Madison staged in the conversation, each change with its diff and its place in the account', async () => {
    fetchMock.mockResolvedValue(Response.json({ changes: [CHANGE] }));

    const response = await list();

    expect(response.status).toBe(200);
    const { changes } = await response.json();
    expect(changes).toEqual([
      expect.objectContaining({
        id: CHANGE_ID,
        diff: CHANGE.diff,
        level: 'campaign',
        campaign: { id: '20000000001', name: 'Search', status: 'ENABLED' },
      }),
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://madison.test/sessions/${SESSION_ID}/ad-changes`);
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer agent-token' });
  });

  it('shows the changes by their own fields when Zernio does not answer', async () => {
    const adGroupChange = { ...CHANGE, id: 'c'.repeat(24), type: 'ad_set_status', targetId: '42', targetName: 'Bike bags' };
    const raw = { ...CHANGE, id: 'd'.repeat(24), type: 'conversion_action_update', targetId: null, targetName: null };
    fetchMock.mockResolvedValue(Response.json({ changes: [CHANGE, adGroupChange, raw] }));
    h.placeAdChanges.mockRejectedValue(new Error('GET /api/v1/ads: 503'));

    const { changes } = await (await list()).json();

    expect(
      changes.map((change: Record<string, unknown>) => [change.level, change.campaign, change.adGroup, change.ad, change.adAccountName]),
    ).toEqual([
      ['campaign', { id: '20000000001', name: 'Search', status: null }, null, null, null],
      ['ad_group', { id: null, name: 'Campaign not read yet', status: null }, { id: '42', name: 'Bike bags', status: null }, null, null],
      ['other', null, null, null, null],
    ]);
  });

  it('shows the changes by their own fields when Zernio takes too long to place them', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(Response.json({ changes: [CHANGE] }));
      h.placeAdChanges.mockReturnValue(new Promise(() => {}));
      const answer = list();
      await vi.advanceTimersByTimeAsync(20_000);
      const { changes } = await (await answer).json();
      expect(changes.map((change: Record<string, unknown>) => [change.level, change.campaign])).toEqual([
        ['campaign', { id: '20000000001', name: 'Search', status: null }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks Zernio nothing when nothing is staged', async () => {
    fetchMock.mockResolvedValue(Response.json({ changes: [] }));
    expect(await (await list()).json()).toEqual({ changes: [], canDecide: true });
    expect(h.zernioReads).not.toHaveBeenCalled();
  });

  it('answers 404 for a conversation the workspace or madison-agentd does not know', async () => {
    h.findChatSession.mockResolvedValueOnce(null);
    expect((await list()).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'not_found', message: 'session not found' } }, { status: 404 }));
    expect((await list()).status).toBe(404);
  });

  it.each([
    [503, 'Madison has no access to Zernio now. The owner can change that in Settings.', 503, null],
    [403, 'This key cannot read ads.', 502, null],
    [401, 'Invalid API key', 502, 'Zernio does not accept this Madison. Check Zernio in Settings.'],
  ])("says Zernio's reason when it answers %i", async (status, error, answered, says) => {
    fetchMock.mockResolvedValue(Response.json({ error }, { status }));
    const response = await list();
    expect(response.status).toBe(answered);
    expect(((await response.json()) as { error: string }).error).toContain(says ?? error);
  });

  it('refuses a malformed conversation id before calling madison-agentd', async () => {
    expect((await list('not-an-id')).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/ad-changes/:changeId', () => {
  it("sends the decision with the staff member's own email, never one from the request", async () => {
    fetchMock.mockResolvedValue(Response.json({ updated: 1 }));

    const response = await decideChange({ body: { decision: 'approve', userEmail: 'someone-else@example.com', seen: 'v1' } });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://madison.test/ad-changes/${CHANGE_ID}`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ decision: 'approve', userEmail: 'mia@example.com', seen: 'v1' });
  });

  it('answers a write that still runs as no error, with no line in the log, and an older page with a 504', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const running = { error: 'Zernio is still writing it.', code: 'change_in_progress', details: { jobId: 'job_1' }, confirmed: CHANGE };
    fetchMock.mockImplementation(async () => Response.json(running, { status: 504 }));
    const response = await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID, showsProgress: true } });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ inProgress: true });
    expect(log).not.toHaveBeenCalled();
    expect(h.recordAudit.mock.lastCall?.[1]).toMatchObject({ detail: { outcome: 'in_progress', jobId: 'job_1' } });
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } })).status).toBe(504);
    log.mockRestore();
  });

  it('decides nothing for a chat that is not of the workspace, and asks the service nothing', async () => {
    h.findChatSession.mockResolvedValue(null);
    const response = await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID, seen: 'v1' } });
    expect(response.status).toBe(404);
    expect(h.findChatSession).toHaveBeenCalledWith({}, { workspaceId: 'zernio', sessionId: SESSION_ID });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('writes a row in the audit log with the change that the service confirmed, and none for a refusal of the service itself', async () => {
    fetchMock.mockResolvedValue(Response.json({ updated: 1, confirmed: CHANGE }));
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID, seen: 'v1' } })).status).toBe(200);
    expect(h.recordAudit).toHaveBeenCalledExactlyOnceWith(
      {},
      {
        workspaceId: 'zernio',
        action: 'ad_change.decided',
        actorUserId: 'u1',
        detail: {
          changeId: CHANGE_ID,
          decision: 'approve',
          chatId: SESSION_ID,
          status: 200,
          outcome: 'pushed',
          change: {
            type: CHANGE.type,
            platform: CHANGE.platform,
            adAccountId: CHANGE.adAccountId,
            targetId: CHANGE.targetId,
            targetName: CHANGE.targetName,
            creates: false,
            createdAt: CHANGE.createdAt,
            diff: CHANGE.diff,
            valuesLeftOut: 0,
          },
        },
      },
    );
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'busy', message: 'a turn is running' } }, { status: 503 }));
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID, seen: 'v1' } })).status).toBe(503);
    expect(h.recordAudit).toHaveBeenCalledTimes(1);
  });

  it("passes on Zernio's refusal when the object changed since staging, with its code, and keeps its details on the server", async () => {
    const refusal = {
      error: 'The object changed on the ad network after this change was staged, so it was not applied.',
      code: 'change_target_changed',
      details: { current: { budget: { amount: 9, type: 'daily' } } },
    };
    fetchMock.mockResolvedValue(Response.json(refusal, { status: 409 }));

    const response = await decideChange({ body: { decision: 'approve' } });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: refusal.error,
      code: refusal.code,
      type: expect.any(String),
    });
  });

  it("keeps madison-agentd's own refusal: its status and its message", async () => {
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'not_found', message: 'change not found' } }, { status: 404 }));
    const response = await decideChange({ body: { decision: 'reject' } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: 'change not found' });
    fetchMock.mockResolvedValue(Response.json({ error: { code: 'busy', message: 'a turn is running' } }, { status: 503 }));
    expect((await decideChange({ body: { decision: 'approve' } })).status).toBe(503);
  });

  it('names no time when Zernio is busy: the wait can be longer than a minute', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: fakeProviderError() }, { status: 429 }));
    const response = await decideChange({ body: { decision: 'approve' } });
    expect(response.status).toBe(429);
    expect(((await response.json()) as { error: string }).error).toMatch(/^Zernio is busy\. Try again later\./);
  });

  it('answers 502 for a refusal it cannot read', async () => {
    fetchMock.mockResolvedValue(new Response('bad gateway', { status: 500 }));
    const response = await decideChange({ body: { decision: 'approve' } });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toMatch(
      /^Madison could not decide this change\. Check the ad account before you try again\. \(Error ID: [A-Z0-9]{8}\)$/,
    );
  });

  it('shows no raw text of Zernio, of the ad network or of the agent service', async () => {
    const raw = fakeProviderError();
    for (const [body, status] of [
      [{ error: raw, code: 'x', details: { raw } }, 400],
      [{ error: raw }, 502],
      [{ error: { code: 'internal', message: raw } }, 500],
    ] as const) {
      fetchMock.mockResolvedValue(Response.json(body, { status }));
      const text = await (await decideChange({ body: { decision: 'approve' } })).text();
      expect(fakeSecretsIn(text)).toEqual([]);
      expect(text).toMatch(/\(Error ID: [A-Z0-9]{8}\)/);
    }
    fetchMock.mockResolvedValue(Response.json({ error: raw, code: 'change_target_changed' }, { status: 409 }));
    expect((await (await decideChange({ body: { decision: 'approve' } })).json()).error).toMatch(/^The values changed on the ad network\./);
    // The write may be on the ad network: check there first.
    for (const code of ['change_outcome_unknown', 'change_not_staged']) {
      fetchMock.mockResolvedValue(Response.json({ error: raw, code }, { status: 409 }));
      const unknown = (await (await decideChange({ body: { decision: 'approve' } })).json()) as { error: string };
      expect(unknown.error).toMatch(/^This change may be on the ad network\. Check the ad account before you stage it again\./);
    }
    fetchMock.mockResolvedValue(Response.json({ error: raw, code: 'platform_api_error' }, { status: 422 }));
    const halfway = (await (await decideChange({ body: { decision: 'approve' } })).json()) as { error: string };
    expect(halfway.error).toMatch(/^A part of this change may be on the ad network\. Check the ad account before you stage it again\./);
    // A part of it is on the ad network: never "stage it again".
    fetchMock.mockResolvedValue(Response.json({ error: raw, code: 'change_partly_applied' }, { status: 409 }));
    const partly = (await (await decideChange({ body: { decision: 'approve' } })).json()) as { error: string };
    expect(partly.error).toMatch(/^A part of this change is on the ad network\. Check the ad account, and stage only what is missing\./);
    fetchMock.mockImplementation(async () => Response.json({ changes: [{ ...CHANGE, status: 'failed', errorMessage: raw }] }));
    const listed = await (await list()).text();
    expect(fakeSecretsIn(listed)).toEqual([]);
    expect(listed).toContain('Zernio gave no reason that Madison can show. Check the ad account.');
  });

  it('refuses an unknown decision, a malformed change id and a caller who is not staff before calling madison-agentd', async () => {
    expect((await decideChange({ body: { decision: 'publish' } })).status).toBe(400);
    expect((await decideChange({ changeId: 'not-an-id', body: { decision: 'approve' } })).status).toBe(400);
    const { ApiError } = await import('@madison/core/api/errors');
    h.requireStaffApi.mockRejectedValue(
      new ApiError({
        code: 'insufficient_permissions',
        status: 403,
        message: 'This account is not on this Madison’s list. Log in with another account, or ask its admin.',
      }),
    );
    expect((await decideChange({ body: { decision: 'approve' } })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('in the cloud: the workspace object of the chat, a person who may approve decides', () => {
  const object = { adChanges: vi.fn(), decideAdChange: vi.fn() };
  beforeEach(() => {
    setCloudChatObjects(() => object as unknown as WorkspaceChatObject);
    object.adChanges.mockResolvedValue({ status: 200, body: { changes: [CHANGE] } });
    object.decideAdChange.mockResolvedValue({ status: 200, body: { ok: true }, asked: true });
    h.recordAudit.mockResolvedValue(undefined);
    h.roleOf.mockResolvedValue('approver');
    h.isCloudMode.mockReturnValue(true);
  });

  it("lists the chat's changes from its workspace object, and says whether this person may decide", async () => {
    const owner = await (await list()).json();
    expect(owner.changes.map((change: { id: string }) => change.id)).toEqual([CHANGE_ID]);
    expect(owner.canDecide).toBe(true);
    expect(object.adChanges).toHaveBeenCalledWith('zernio', SESSION_ID);
    for (const role of ['member', 'viewer']) {
      h.roleOf.mockResolvedValue(role);
      expect((await (await list()).json()).canDecide).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('names the other chats that also staged a change for the same campaign; a deleted chat is left out', async () => {
    const second = 'c'.repeat(24);
    object.adChanges.mockResolvedValue({
      status: 200,
      body: { changes: [CHANGE, { ...CHANGE, id: second }], alsoIn: { [CHANGE_ID]: ['a', 'b', 'c'], [second]: ['b'] } },
    });
    h.findChatTitles.mockResolvedValueOnce([
      { id: 'c', title: null },
      { id: 'a', title: 'Budgets of May' },
    ]);
    const { changes } = await (await list()).json();
    expect(changes.map((change: { id: string; alsoIn?: string[] }) => [change.id, change.alsoIn])).toEqual([
      [CHANGE_ID, ['Budgets of May', 'New chat']],
      [second, undefined],
    ]);
    expect(h.findChatTitles).toHaveBeenCalledWith({}, { workspaceId: 'zernio', sessionIds: ['a', 'b', 'c'] });
  });

  it("passes on the object's refusal of a list (no Zernio key)", async () => {
    object.adChanges.mockResolvedValue({
      status: 503,
      body: { error: 'Zernio is not connected for this workspace. Connect it in Settings.' },
    });
    const response = await list();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'Zernio is not connected for this workspace. Connect it in Settings.' });
  });

  it('decides a change of the chat named in the body, in the name of the approver, with a row in the audit log', async () => {
    const response = await decideChange({ body: { decision: 'reject', sessionId: SESSION_ID } });
    expect(response.status).toBe(200);
    expect(object.decideAdChange).toHaveBeenCalledWith('zernio', {
      chatId: SESSION_ID,
      changeId: CHANGE_ID,
      decision: 'reject',
      owner: true,
      userId: 'u1',
    });
    expect(h.roleOf).toHaveBeenCalledWith({ userId: 'u1' });
    expect(h.recordAudit).toHaveBeenCalledWith(
      {},
      {
        workspaceId: 'zernio',
        action: 'ad_change.decided',
        actorUserId: 'u1',
        detail: { changeId: CHANGE_ID, decision: 'reject', chatId: SESSION_ID, status: 200 },
      },
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a person who may not approve before the object is asked, and a decision with no chat', async () => {
    for (const role of ['member', 'viewer', null]) {
      h.roleOf.mockResolvedValueOnce(role);
      expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } })).status).toBe(403);
    }
    expect((await decideChange({ body: { decision: 'approve' } })).status).toBe(400);
    expect(object.decideAdChange).not.toHaveBeenCalled();
    expect(h.recordAudit).not.toHaveBeenCalled();
  });

  it("passes on the object's refusal of a change that is not the chat's, with no audit row", async () => {
    object.decideAdChange.mockResolvedValue({ status: 404, body: { error: 'This chat staged no such ad change.' }, asked: false });
    const response = await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } });
    expect(response.status).toBe(404);
    object.decideAdChange.mockResolvedValue({ status: 503, body: { error: 'Zernio is not connected for this workspace.' }, asked: false });
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } })).status).toBe(503);
    expect(h.recordAudit).not.toHaveBeenCalled();
  });

  it("writes the row for Zernio's own refusal too, and a row that fails to write does not fail the decision", async () => {
    object.decideAdChange.mockResolvedValue({ status: 404, body: { error: 'change not found' }, asked: true });
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } })).status).toBe(404);
    expect(h.recordAudit.mock.lastCall?.[1]).toMatchObject({ detail: { status: 404 } });
    object.decideAdChange.mockResolvedValue({ status: 200, body: { ok: true }, asked: true });
    h.recordAudit.mockRejectedValue(new Error('db down'));
    expect((await decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } })).status).toBe(200);
  });

  it('writes the row for an approve that the object did not answer in time, and answers 504 with the error id', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      object.decideAdChange.mockImplementation(() => new Promise(() => {}));
      const answered = decideChange({ body: { decision: 'approve', sessionId: SESSION_ID } });
      await vi.advanceTimersByTimeAsync(AD_CHANGE_CALL_MS);
      const response = await answered;
      expect(response.status).toBe(504);
      expect((await response.json()).error).toMatch(
        /^The workspace did not answer in time \(deciding the staged ad change\)\. .+ \(Error ID: [2-9A-Z]{8}\)$/,
      );
      expect(h.recordAudit.mock.lastCall?.[1]).toMatchObject({ detail: { changeId: CHANGE_ID, decision: 'approve', status: 504 } });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
