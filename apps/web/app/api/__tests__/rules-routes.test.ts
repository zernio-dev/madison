import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  listUserRules: vi.fn(),
  readRuleOptions: vi.fn(),
  createUserRule: vi.fn(),
  deleteUserRule: vi.fn(),
  listScopeObjects: vi.fn(),
  updateUserRule: vi.fn(),
  setUserRuleStatus: vi.fn(),
  setUserRuleFollow: vi.fn(),
  reviewUserRule: vi.fn(),
  stopAutomaticRules: vi.fn(),
  listRuleApprovals: vi.fn(),
  decideApproval: vi.fn(),
  listRuleChanges: vi.fn(),
  undoRuleChange: vi.fn(),
  decideRuleSuggestion: vi.fn(),
  ownsWorkspace: vi.fn(),
  mayDo: vi.fn(),
}));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@/libs/auth/workspace-owner', () => ({ ownsWorkspace: h.ownsWorkspace }));
vi.mock('@/libs/auth/member-level', () => {
  const requireRight = async (right: string) => {
    const staff = await h.requireStaffApi();
    if (!(await h.mayDo(staff, right))) throw new ApiError({ code: ErrorCodes.INSUFFICIENT_PERMISSIONS, status: 403, message: right });
    return staff;
  };
  return { mayDo: h.mayDo, requireRight, requireApproval: () => requireRight('approve') };
});
vi.mock('@madison/core/madison', async () => {
  const { requireStaffApi: _guard, ownsWorkspace: _owner, mayDo: _level, ...services } = h;
  return {
    ...(await vi.importActual<typeof import('@madison/core/madison/user-rules/contract')>('@madison/core/madison/user-rules/contract')),
    ...services,
  };
});

import { DELETE as remove, PATCH as update } from '../rules/[id]/route';
import { POST as decide } from '../rules/[id]/approvals/[approvalId]/route';
import { GET as review } from '../rules/[id]/review/route';
import { POST as status } from '../rules/[id]/status/route';
import { POST as follow } from '../rules/[id]/follow/route';
import { GET as options } from '../rules/options/route';
import { GET as scope } from '../rules/scope/route';
import { GET as approvals } from '../rules/approvals/route';
import { POST as undo } from '../rules/changes/[changeId]/undo/route';
import { GET as changes } from '../rules/changes/route';
import { GET as list, POST as create } from '../rules/route';
import { POST as stopAutomatic } from '../rules/stop-automatic/route';
import { POST as decideSuggestion } from '../rules/suggestions/route';

const STAFF = { userId: 'u1', email: 'person@example.com', name: 'Person', image: null, workspaceId: 'zernio' };
/** The caller of a write: the services ask it for the role. */
const WRITER = { ...STAFF, isOwner: expect.any(Function), mayApprove: expect.any(Function) };
const ID = 'a'.repeat(24);
/** A change comes from a page of the app. */
const PAGE = { host: 'madison.test', origin: 'https://madison.test' };
const segment = (id = ID) => ({ params: Promise.resolve({ id }) });
const send = (body: unknown) =>
  new NextRequest('https://madison.test/api/rules', {
    method: 'POST',
    headers: { ...PAGE, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const draft = {
  customerId: '1',
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  times: [],
  scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
  quietHours: null,
  filters: [],
  match: 'all',
  conditions: [{ metric: 'spend', window: 'today', op: '>', value: 1 }],
  confirmChecks: 1,
  change: null,
};
const automatic = { ...draft, change: { step: { type: 'ads.pause' }, approval: 'automatic', cooldown: '1d', maxChangesPerDay: 1 } };
const approvalSegment = { params: Promise.resolve({ id: ID, approvalId: 'b'.repeat(24) }) };
const decision = { customerId: '1', decision: 'approve', requestId: '5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10' };
const CHANGE_ID = `${'c'.repeat(24)}-0`;
const changeSegment = { params: Promise.resolve({ changeId: CHANGE_ID }) };
const undoBody = { ruleId: ID, createdAt: '2026-12-13T09:00:00.000Z' };
const changesOf = (query = '') => new NextRequest(`https://madison.test/api/rules/changes${query}`);
const reviewOf = (query: string) => new NextRequest(`https://madison.test/api/rules/${ID}/review${query}`);
const createBody = { requestId: '5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10', active: true, draft };

beforeEach(() => {
  vi.resetAllMocks();
  h.requireStaffApi.mockResolvedValue(STAFF);
  h.ownsWorkspace.mockResolvedValue(true);
  h.mayDo.mockResolvedValue(true);
});

describe('rules routes for a member of a cloud workspace', () => {
  it('see the rules and may not delete one: only an owner does, as for the keys and the ad accounts', async () => {
    h.ownsWorkspace.mockResolvedValue(false);
    h.listUserRules.mockResolvedValue({ items: [], own: [] });
    const listed = await list();
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ items: [], own: [], canDelete: false, canChangeAds: false });
    const refused = await remove(
      new NextRequest(`https://madison.test/api/rules/${ID}?customerId=1`, { method: 'DELETE', headers: PAGE }),
      segment(),
    );
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toBe('Only the owner of the workspace can delete a rule');
    expect(h.deleteUserRule).not.toHaveBeenCalled();
    expect(h.ownsWorkspace).toHaveBeenCalledWith(STAFF);
  });

  it('a role that cannot be read: the list stays, hides Delete and calls nobody a member, and the delete fails with no change', async () => {
    h.ownsWorkspace.mockRejectedValue(new Error('database down'));
    h.listUserRules.mockResolvedValue({ items: [], own: [] });
    expect(await (await list()).json()).toEqual({ items: [], own: [], canDelete: false });
    const failed = await remove(
      new NextRequest(`https://madison.test/api/rules/${ID}?customerId=1`, { method: 'DELETE', headers: PAGE }),
      segment(),
    );
    expect(failed.status).toBe(500);
    expect(h.deleteUserRule).not.toHaveBeenCalled();
  });

  it.each([true, false])('each write that can change ads takes the role of the person who asks (owner: %s)', async (owner) => {
    h.ownsWorkspace.mockResolvedValue(owner);
    h.decideRuleSuggestion.mockResolvedValue({ rule: null });
    const suggestion = { customerId: '1', key: 'cpa-high', decision: 'accept', requestId: createBody.requestId };
    await create(send(createBody));
    await update(send({ version: 'v1', draft }), segment());
    await status(send({ customerId: '1', active: true }), segment());
    await undo(send(undoBody), changeSegment);
    await decideSuggestion(send(suggestion));
    for (const service of [h.createUserRule, h.updateUserRule, h.setUserRuleStatus, h.undoRuleChange, h.decideRuleSuggestion]) {
      expect(service).toHaveBeenCalledOnce();
      expect(await service.mock.calls[0]![0].caller.isOwner()).toBe(owner);
    }
    expect(h.ownsWorkspace).toHaveBeenCalledWith(STAFF);
  });

  it('a person who may only view reads the rules, and each write is refused before its service', async () => {
    h.ownsWorkspace.mockResolvedValue(false);
    h.mayDo.mockResolvedValue(false);
    h.listUserRules.mockResolvedValue({ items: [], own: [] });
    expect(await (await list()).json()).toMatchObject({ canDelete: false, canChangeAds: false });
    const answers = await Promise.all([
      create(send(createBody)),
      update(send({ version: 'v1', draft }), segment()),
      status(send({ customerId: '1', active: false }), segment()),
      follow(send({ customerId: '1', follows: false }), segment()),
      decide(send(decision), approvalSegment),
      undo(send(undoBody), changeSegment),
      decideSuggestion(send({ customerId: '1', key: 'cpa-high', decision: 'accept', requestId: createBody.requestId })),
      stopAutomatic(),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 403));
    for (const service of [
      h.createUserRule,
      h.updateUserRule,
      h.setUserRuleStatus,
      h.setUserRuleFollow,
      h.decideApproval,
      h.undoRuleChange,
    ])
      expect(service).not.toHaveBeenCalled();
    for (const service of [h.decideRuleSuggestion, h.stopAutomaticRules]) expect(service).not.toHaveBeenCalled();
  });

  it('an owner gets canDelete and canChangeAds', async () => {
    h.listUserRules.mockResolvedValue({ items: [], own: [] });
    expect(await (await list()).json()).toEqual({ items: [], own: [], canDelete: true, canChangeAds: true });
  });
});

describe('rules routes on a self-hosted install', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('lets the owner write and read everything: the editor is on there too', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.listUserRules.mockResolvedValue({ items: [], own: [] });
    h.readRuleOptions.mockResolvedValue({ accounts: [] });
    h.createUserRule.mockResolvedValue({ id: ID });
    h.stopAutomaticRules.mockResolvedValue({ stopped: [], failed: [], unsure: null });
    h.listRuleApprovals.mockResolvedValue({ items: [], unread: [], complete: true });
    h.listRuleChanges.mockResolvedValue({ items: [], nextCursor: null });
    expect((await list()).status).toBe(200);
    expect((await options()).status).toBe(200);
    expect((await create(send(createBody))).status).toBe(201);
    expect((await stopAutomatic()).status).toBe(200);
    expect((await approvals()).status).toBe(200);
    expect((await changes(changesOf())).status).toBe(200);
  });

  it('hands a delete to the service with the person who clicked, and the ad account in the query', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.deleteUserRule.mockResolvedValue(undefined);
    const call = (query: string) =>
      remove(new NextRequest(`https://madison.test/api/rules/${ID}${query}`, { method: 'DELETE', headers: PAGE }), segment());
    expect((await call('?customerId=1')).status).toBe(200);
    expect(h.deleteUserRule).toHaveBeenCalledWith({ caller: STAFF, ruleId: ID, customerId: '1' });
    expect((await call('')).status).toBe(400);
    expect((await call('?customerId=1&force=1')).status).toBe(400);
    expect(
      (await remove(new NextRequest('https://madison.test/api/rules/x?customerId=1', { method: 'DELETE', headers: PAGE }), segment('../x')))
        .status,
    ).toBe(400);
    expect(h.deleteUserRule).toHaveBeenCalledTimes(1);
  });

  it('lists the objects of an ad account for the pickers, with a level that the form knows', async () => {
    vi.stubEnv('MADISON_AUTH', 'local');
    h.listScopeObjects.mockResolvedValue({ objects: [], cut: false });
    const call = (query: string) => scope(new NextRequest(`https://madison.test/api/rules/scope${query}`));
    expect((await call('?customerId=1&level=adSet')).status).toBe(200);
    expect(h.listScopeObjects).toHaveBeenCalledWith({ caller: STAFF, customerId: '1', level: 'adSet' });
    expect((await call('?customerId=1&level=keyword')).status).toBe(400);
    expect((await call('?level=ad')).status).toBe(400);
    expect(h.listScopeObjects).toHaveBeenCalledTimes(1);
  });
});

describe('rules routes', () => {
  it.each([
    ['list', () => list()],
    ['options', () => options()],
    ['scope', () => scope(new NextRequest('https://madison.test/api/rules/scope?customerId=1&level=ad'))],
    [
      'delete',
      () => remove(new NextRequest(`https://madison.test/api/rules/${ID}?customerId=1`, { method: 'DELETE', headers: PAGE }), segment()),
    ],
    ['create', () => create(send(createBody))],
    ['update', () => update(send({ version: 'v1', draft }), segment())],
    ['status', () => status(send({ customerId: '1', active: true }), segment())],
    ['follow', () => follow(send({ customerId: '1', follows: false }), segment())],
    ['review', () => review(reviewOf('?customerId=1'), segment())],
    ['stop automatic', () => stopAutomatic()],
    ['approvals', () => approvals()],
    ['decide', () => decide(send(decision), approvalSegment)],
    ['changes', () => changes(changesOf())],
    ['undo', () => undo(send(undoBody), changeSegment)],
  ])('%s answers 401 to a logged-out caller and touches nothing', async (_name, call) => {
    h.requireStaffApi.mockRejectedValue(
      new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in with Zernio first' }),
    );
    expect((await call()).status).toBe(401);
    const { requireStaffApi: _guard, ...services } = h;
    for (const service of Object.values(services)) expect(service).not.toHaveBeenCalled();
  });

  it('hands a write to the service with the person who clicked', async () => {
    h.createUserRule.mockResolvedValue({ id: ID });
    expect((await create(send(createBody))).status).toBe(201);
    expect(h.createUserRule).toHaveBeenCalledWith({ caller: WRITER, input: createBody });
    h.setUserRuleStatus.mockResolvedValue({ id: ID });
    expect((await status(send({ customerId: '1', active: false }), segment())).status).toBe(200);
    expect(h.setUserRuleStatus).toHaveBeenCalledWith({ caller: WRITER, ruleId: ID, input: { customerId: '1', active: false } });
  });

  it("hands Madison's follow switch to the service with the person who clicked, and refuses a body it does not know", async () => {
    h.setUserRuleFollow.mockResolvedValue({ ruleId: ID, customerId: '1', follows: false, closed: 2 });
    const answer = await follow(send({ customerId: '1', follows: false }), segment());
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ruleId: ID, customerId: '1', follows: false, closed: 2 });
    expect(h.setUserRuleFollow).toHaveBeenCalledWith({ caller: STAFF, ruleId: ID, input: { customerId: '1', follows: false } });
    expect((await follow(send({ customerId: '1' }), segment())).status).toBe(400);
    expect((await follow(send({ customerId: '1', follows: 'no' }), segment())).status).toBe(400);
    expect((await follow(send({ customerId: '1', follows: true, active: true }), segment())).status).toBe(400);
    expect((await follow(send({ customerId: '1', follows: true }), segment('../x'))).status).toBe(400);
    expect(h.setUserRuleFollow).toHaveBeenCalledTimes(1);
  });

  it('refuses an automatic rule without its confirmation, and a rule that changes ads and starts on', async () => {
    expect((await create(send({ ...createBody, active: false, draft: automatic }))).status).toBe(400);
    expect((await create(send({ ...createBody, active: true, draft: automatic, automaticConfirmed: true }))).status).toBe(400);
    expect((await update(send({ version: 'v1', draft: automatic }), segment())).status).toBe(400);
    expect(h.createUserRule).not.toHaveBeenCalled();
    expect(h.updateUserRule).not.toHaveBeenCalled();
    h.createUserRule.mockResolvedValue({ id: ID });
    expect((await create(send({ ...createBody, active: false, draft: automatic, automaticConfirmed: true }))).status).toBe(201);
  });

  it('reviews one rule, and stops the automatic ones with the person who clicked', async () => {
    h.reviewUserRule.mockResolvedValue({});
    expect((await review(reviewOf('?customerId=1'), segment())).status).toBe(200);
    expect(h.reviewUserRule).toHaveBeenCalledWith({ caller: STAFF, ruleId: ID, customerId: '1' });
    expect((await review(reviewOf(''), segment())).status).toBe(400);
    h.stopAutomaticRules.mockResolvedValue({ stopped: ['a'], failed: [], unsure: null });
    expect(await (await stopAutomatic()).json()).toEqual({ stopped: ['a'], failed: [], unsure: null });
    expect(h.stopAutomaticRules).toHaveBeenCalledWith({ caller: STAFF });
  });

  it('hands a decision and an undo to the service with the person who clicked, and takes nothing more from the page', async () => {
    h.decideApproval.mockResolvedValue({ done: false, results: [] });
    expect((await decide(send(decision), approvalSegment)).status).toBe(200);
    expect(h.decideApproval).toHaveBeenCalledWith({ caller: STAFF, ruleId: ID, approvalId: 'b'.repeat(24), input: decision });
    expect((await decide(send({ ...decision, by: 'someone@example.com' }), approvalSegment)).status).toBe(400);
    expect((await decide(send({ ...decision, decision: 'maybe' }), approvalSegment)).status).toBe(400);
    h.undoRuleChange.mockResolvedValue({ status: 'applied', reason: null });
    expect((await undo(send(undoBody), changeSegment)).status).toBe(200);
    expect(h.undoRuleChange).toHaveBeenCalledWith({ caller: WRITER, changeId: CHANGE_ID, input: undoBody });
    expect((await undo(send(undoBody), { params: Promise.resolve({ changeId: '../x' }) })).status).toBe(400);
  });

  it('reads one page of the log', async () => {
    h.listRuleChanges.mockResolvedValue({ items: [], nextCursor: null });
    expect((await changes(changesOf('?cursor=older'))).status).toBe(200);
    expect(h.listRuleChanges).toHaveBeenCalledWith({ workspaceId: STAFF.workspaceId, cursor: 'older' });
  });

  it('refuses a step in the body, and an id that is not one', async () => {
    expect((await create(send({ ...createBody, draft: { ...draft, steps: [{ type: 'ads.pause' }] } }))).status).toBe(400);
    expect((await update(send({ version: 'v1', draft }), segment('../x'))).status).toBe(400);
    expect(h.createUserRule).not.toHaveBeenCalled();
    expect(h.updateUserRule).not.toHaveBeenCalled();
  });

  it("passes on Zernio's refusal with its field", async () => {
    h.createUserRule.mockRejectedValue(new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, message: 'Too long', param: 'name' }));
    const response = await create(send(createBody));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'Too long', param: 'name' });
  });
});
