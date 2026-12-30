import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';

const h = vi.hoisted(() => ({ findOwnRuleIds: vi.fn(), findRulesSetup: vi.fn() }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.findRulesSetup }));
vi.mock('../repositories/own-rules.repository', () => ({ findOwnRuleIds: h.findOwnRuleIds, isMissingTable: () => false }));

import { fakeProviderError, leaksIn } from '@madison/errors/leaks';
import { logger } from '../../logger';
import { decideApproval, listRuleApprovals } from '../user-rules/rule-approvals';
import { listRuleChanges, undoRuleChange } from '../user-rules/rule-log';

const [google] = madisonAccounts();
const OWNER = 'owner@example.com';
const caller = { workspaceId: google.workspaceId, email: 'Owner@Example.com', isOwner: async () => true, mayApprove: async () => true };
const stranger = { ...caller, email: 'person@example.com' };
const RULE = 'a'.repeat(24);
const OWN = 'b'.repeat(24);
const APPROVAL = 'c'.repeat(24);
const CHANGE = `${'d'.repeat(24)}-0`;
const REQUEST_ID = '5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10';
const AT = '2026-12-13T09:00:00.000Z';

const rule = (overrides: Record<string, unknown> = {}) => ({
  id: RULE,
  name: 'Night budget',
  status: 'active',
  version: 'v1',
  trigger: {},
  conditions: {},
  subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }] },
  steps: [{ type: 'approval.request', to: [OWNER] }, { type: 'ads.set_budget', amount: 40 }, { type: 'notify.send' }],
  ...overrides,
});
const approval = (overrides: Record<string, unknown> = {}) => ({
  id: APPROVAL,
  automationId: RULE,
  status: 'pending',
  to: [OWNER],
  canDecide: true,
  expiresAt: '2026-12-15T09:00:00.000Z',
  createdAt: AT,
  changes: [
    {
      actionId: CHANGE,
      type: 'ads.set_budget',
      status: 'pending',
      reason: null,
      subject: { kind: 'campaign', id: '1', name: 'Brand' },
      previous: { dailyBudget: 50 },
      target: { dailyBudget: 40 },
    },
  ],
  ...overrides,
});
const action = (overrides: Record<string, unknown> = {}) => ({
  id: CHANGE,
  automationId: RULE,
  automationName: 'Night budget',
  type: 'ads.set_budget',
  status: 'applied',
  reason: null,
  previous: { dailyBudget: 50 },
  target: { dailyBudget: 40 },
  subject: { kind: 'campaign', id: '1', name: 'Brand' },
  adAccount: { accountId: google.socialAccountId, adAccountId: google.customerId },
  currency: 'EUR',
  createdAt: AT,
  ...overrides,
});
const list = (...data: unknown[]) => ({ data, pagination: { nextCursor: null, hasMore: false } });

interface Sent {
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
}
const sent: Sent[] = [];
/** What Zernio says the key may do, per key: the answer is kept for some minutes, so a key has one answer in this file. */
const ACCESS: Record<string, unknown> = { 'read-only-key': { readOnly: true, readOnlyResourceGroups: [], disabledResourceGroups: [] } };
const MAY_WRITE = { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [] };
const writes = () => sent.filter(({ path }) => path.startsWith('POST')).map(({ path }) => path);
/** The fake Zernio: an answer per `METHOD path`, or a list of answers that are given in turn. */
function zernio(answers: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const { origin, pathname, searchParams } = new URL(url);
      expect(origin).toBe('https://zernio.test');
      const path = `${init.method} ${pathname.replace('/v2', '')}`;
      const key = (init.headers as Record<string, string>).Authorization.replace('Bearer ', '');
      if (path === 'GET /auth/verify')
        return key === 'silent-key' ? Response.json({}, { status: 500 }) : Response.json({ access: ACCESS[key] ?? MAY_WRITE });
      sent.push({
        path,
        query: searchParams,
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const answer = Array.isArray(answers[path]) ? (answers[path] as unknown[]).shift() : answers[path];
      if (answer instanceof Response) return answer;
      return answer === undefined
        ? Response.json({ error: { code: 'resource_not_found', message: 'Not found' } }, { status: 404 })
        : Response.json(answer);
    }),
  );
}

beforeEach(() => {
  sent.length = 0;
  h.findOwnRuleIds.mockResolvedValue({ [OWN]: 'own' });
  h.findRulesSetup.mockResolvedValue(null);
  vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
  vi.stubEnv('ZERNIO_API_KEY', 'read-key');
  vi.stubEnv('ZERNIO_RULES_API_KEY', 'write-key');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Every answer of Zernio takes this long, and a call ends at its own time limit. With the clock of the test. */
function slowZernio(ms: number) {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((limit) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException('no answer', 'TimeoutError')), limit);
    return stop.signal;
  });
  const answer = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    await new Promise((resolve, reject) => {
      setTimeout(resolve, ms);
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    });
    return answer(url, init);
  });
}
/** What a read answers, and after how many milliseconds. */
async function timed<T>(read: () => Promise<T>): Promise<{ answer: T; took: number }> {
  const start = Date.now();
  let took = 0;
  const reading = read().finally(() => (took = Date.now() - start));
  await vi.runAllTimersAsync();
  return { answer: await reading, took };
}

describe('listRuleApprovals', () => {
  const answers = {
    'GET /automations': list(rule(), rule({ id: 'e'.repeat(24), steps: [{ type: 'ads.pause' }] })),
    [`GET /automations/${RULE}/approvals`]: list(approval()),
  };

  it('lists what waits on the rules that ask first, with the old and the new value', async () => {
    zernio(answers);
    expect(await listRuleApprovals({ caller, mayApprove: true })).toEqual({
      items: [
        {
          id: APPROVAL,
          ruleId: RULE,
          ruleName: 'Night budget',
          customerId: google.customerId,
          platform: 'google',
          approvers: [OWNER],
          canDecide: true,
          emailed: true,
          expiresAt: '2026-12-15T09:00:00.000Z',
          version: expect.any(String),
          changes: [{ id: CHANGE, type: 'ads.set_budget', name: 'Brand', from: 50, to: 40, money: true, others: [] }],
        },
      ],
      unread: [],
      complete: true,
    });
    expect(sent.map(({ path }) => path)).toEqual(['GET /automations', `GET /automations/${RULE}/approvals`]);
    expect(sent[1].query.get('status')).toBe('pending');
  });

  it('gives every value that a change holds, also one that Madison does not know', async () => {
    const [change] = approval().changes;
    const previous = { dailyBudget: 50, bidAmount: 1 };
    const target = { bidAmount: 2, dailyBudget: 40, status: 'ACTIVE', schedule: { from: 8 }, note: null, label: '' };
    zernio({ ...answers, [`GET /automations/${RULE}/approvals`]: list(approval({ changes: [{ ...change, previous, target }] })) });
    const [item] = (await listRuleApprovals({ caller, mayApprove: true })).items;
    expect(item!.changes[0]).toMatchObject({ from: 50, to: 40, money: true });
    expect(item!.changes[0]!.others).toEqual([
      { name: 'bidAmount', from: 1, to: 2, money: true },
      { name: 'status', from: null, to: 'ACTIVE', money: false },
      { name: 'schedule', from: null, to: '{"from":8}', money: false },
      { name: 'note', from: null, to: 'none', money: false },
      { name: 'label', from: null, to: '""', money: false },
    ]);
  });

  it.each([
    [
      'a new value that is empty',
      'ads.set_budget',
      { dailyBudget: 50 },
      { dailyBudget: null },
      { from: 50, to: null },
      [['dailyBudget', 50, 'none']],
    ],
    [
      'a new value that is no plain one',
      'ads.set_budget',
      { dailyBudget: 50 },
      { dailyBudget: { amount: 4000 } },
      { from: 50, to: null },
      [['dailyBudget', 50, '{"amount":4000}']],
    ],
    [
      'a bid next to a budget that stays',
      'ads.set_bid',
      { dailyBudget: 50, bidAmount: 1 },
      { bidAmount: 2 },
      { from: 1, to: 2 },
      [['dailyBudget', 50, null]],
    ],
    [
      'a budget in a change of the bid',
      'ads.set_bid',
      { dailyBudget: 50 },
      { dailyBudget: 40 },
      { from: null, to: null },
      [['dailyBudget', 50, 40]],
    ],
    [
      'a budget that a resumed campaign gets',
      'ads.activate',
      { dailyBudget: 50 },
      { dailyBudget: 80 },
      { from: null, to: null },
      [['dailyBudget', 50, 80]],
    ],
    ['a name that goes away', 'ads.edit_name', { name: 'Brand' }, { name: '' }, { from: 'Brand', to: '' }, [['name', 'Brand', '""']]],
    [
      'a type that Madison does not know',
      'ads.set_pace',
      { dailyBudget: 50 },
      { dailyBudget: 40 },
      { from: 50, to: 40 },
      [['dailyBudget', 50, 40]],
    ],
  ])('gives each value under its own name: %s', async (_, type, previous, target, main, others) => {
    const [change] = approval().changes;
    zernio({ ...answers, [`GET /automations/${RULE}/approvals`]: list(approval({ changes: [{ ...change, type, previous, target }] })) });
    const [item] = (await listRuleApprovals({ caller, mayApprove: true })).items;
    expect(item!.changes[0]).toMatchObject(main);
    expect(item!.changes[0]!.others.map(({ name, from, to }) => [name, from, to])).toEqual(others);
  });

  it('says when Zernio did not give all rules, because a change can wait on the others', async () => {
    const first = { data: [rule()], pagination: { nextCursor: 'two' } };
    zernio({ ...answers, 'GET /automations': [first, Response.json({}, { status: 503 })] });
    expect(await listRuleApprovals({ caller, mayApprove: true })).toMatchObject({ items: [{ id: APPROVAL }], unread: [], complete: false });
  });

  it('reads no request of an ad account where Madison has not found its own rules, and lets nobody decide one', async () => {
    h.findOwnRuleIds.mockResolvedValue(null);
    zernio({ 'GET /automations': list(rule()), [`GET /automations/${RULE}`]: rule() });
    // Its rule asks first, so a request can wait there: the answer is not the whole one.
    expect(await listRuleApprovals({ caller, mayApprove: true })).toEqual({ items: [], unread: [], complete: false });
    const input = { customerId: google.customerId, decision: 'approve' as const, requestId: REQUEST_ID, version: 'v' };
    await expect(decideApproval({ caller, ruleId: RULE, approvalId: APPROVAL, input })).rejects.toMatchObject({ status: 409 });
    expect(writes()).toEqual([]);
  });

  it('names a rule that it cannot read, unless it does not ask', async () => {
    const odd = { id: 'f'.repeat(24), name: 'Odd', version: 7 };
    zernio({ ...answers, 'GET /automations': list(rule(), rule(odd)) });
    expect(await listRuleApprovals({ caller, mayApprove: true })).toMatchObject({ items: [{ id: APPROVAL }], unread: ['Odd'] });
    zernio({ ...answers, 'GET /automations': list(rule(), rule({ ...odd, steps: [{ type: 'ads.pause' }] })) });
    expect(await listRuleApprovals({ caller, mayApprove: true })).toMatchObject({ items: [{ id: APPROVAL }], unread: [] });
  });

  it('names a rule whose requests cannot be read, and keeps the others', async () => {
    zernio({ ...answers, 'GET /automations': list(rule(), rule({ id: 'f'.repeat(24), name: 'Unread' })) });
    expect(await listRuleApprovals({ caller, mayApprove: true })).toMatchObject({ items: [{ id: APPROVAL }], unread: ['Unread'] });
  });

  it('reads every page of the requests of a rule, and names a rule that has more than it reads', async () => {
    const page = (id: string, nextCursor: string | null) => ({ data: [approval({ id })], pagination: { nextCursor } });
    const path = `GET /automations/${RULE}/approvals`;
    zernio({ ...answers, [path]: [page('1', 'two'), page('2', null)] });
    const read = await listRuleApprovals({ caller, mayApprove: true });
    expect([read.items.map(({ id }) => id), read.unread]).toEqual([['1', '2'], []]);
    expect(sent.filter((call) => call.path === path).map(({ query }) => query.get('cursor'))).toEqual([null, 'two']);
    zernio({ ...answers, 'GET /automations': list(rule()), [path]: Array.from({ length: 9 }, (_, index) => page(String(index), 'more')) });
    const cut = await listRuleApprovals({ caller, mayApprove: true });
    expect([cut.items.length, cut.unread]).toEqual([5, ['Night budget']]);
    zernio({ ...answers, 'GET /automations': list(rule()), [path]: [page('1', 'two'), Response.json({}, { status: 503 })] });
    const broken = await listRuleApprovals({ caller, mayApprove: true });
    expect([broken.items.map(({ id }) => id), broken.unread]).toEqual([['1'], ['Night budget']]);
  });

  it('ends within a minute when Zernio is slow, and names the rules that it did not come to', async () => {
    const rules = Array.from({ length: 15 }, (_, index) => rule({ id: String(index).padStart(24, '0'), name: `Rule ${index}` }));
    const lists = rules.map(({ id }) => [`GET /automations/${id}/approvals`, list(approval({ id: `of ${id}` }))]);
    zernio({ 'GET /automations': list(...rules), ...Object.fromEntries(lists) });
    slowZernio(20_000);
    const { answer, took } = await timed(() => listRuleApprovals({ caller, mayApprove: true }));
    expect(took).toBeLessThan(60_000);
    expect([answer.items.length, answer.unread.length]).toEqual([5, 10]);
  });

  it('tells who got the request by email, also when that person cannot decide here', async () => {
    zernio({ ...answers, [`GET /automations/${RULE}/approvals`]: list(approval({ canDecide: false })) });
    expect((await listRuleApprovals({ caller, mayApprove: true })).items[0]).toMatchObject({ canDecide: false, emailed: true });
    expect((await listRuleApprovals({ caller: stranger, mayApprove: true })).items[0]).toMatchObject({ canDecide: false, emailed: false });
    // Named by the rule after the request: no email was sent.
    zernio({
      ...answers,
      'GET /automations': list(rule({ steps: [{ type: 'approval.request', to: [OWNER, stranger.email] }, { type: 'ads.pause' }] })),
      [`GET /automations/${RULE}/approvals`]: list(approval({ canDecide: false })),
    });
    expect((await listRuleApprovals({ caller: stranger, mayApprove: true })).items[0]).toMatchObject({
      approvers: [OWNER, stranger.email],
      emailed: false,
    });
    // Named by the request, and then removed from the rule: Zernio refuses the link of that person.
    zernio({ ...answers, [`GET /automations/${RULE}/approvals`]: list(approval({ to: [OWNER, stranger.email], canDecide: false })) });
    expect((await listRuleApprovals({ caller: stranger, mayApprove: true })).items[0]).toMatchObject({
      approvers: [OWNER],
      emailed: false,
    });
  });

  it('lets nobody decide who is not an approver, and nobody decides or undoes with a key that may not write or that Zernio says nothing about', async () => {
    const path = `/automations/${RULE}/approvals/${APPROVAL}`;
    zernio({
      ...answers,
      'GET /automations/actions': list(action()),
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: approval(),
      [`POST ${path}/reject`]: { id: APPROVAL },
    });
    expect((await listRuleApprovals({ caller: stranger, mayApprove: true })).items[0].canDecide).toBe(false);
    for (const [key, message] of [
      ['read-only-key', 'This Zernio key can only read'],
      ['silent-key', 'Zernio did not answer'],
    ]) {
      vi.stubEnv('ZERNIO_RULES_API_KEY', key);
      expect((await listRuleApprovals({ caller, mayApprove: true })).items[0].canDecide).toBe(false);
      expect((await listRuleChanges({ workspaceId: caller.workspaceId })).items.map(({ canUndo }) => canUndo)).toEqual([false]);
      await expect(
        decideApproval({
          caller,
          ruleId: RULE,
          approvalId: APPROVAL,
          input: { customerId: google.customerId, decision: 'reject', requestId: REQUEST_ID },
        }),
      ).rejects.toThrow(message);
      await expect(undoRuleChange({ caller, changeId: CHANGE, input: { ruleId: RULE, createdAt: AT } })).rejects.toThrow(message);
    }
    expect(writes()).toEqual([]);
    vi.stubEnv('ZERNIO_RULES_API_KEY', '');
    expect((await listRuleApprovals({ caller, mayApprove: true })).items[0].canDecide).toBe(true);
    // A rule may name a person who may not approve ad changes in this workspace: they read the request only.
    expect((await listRuleApprovals({ caller, mayApprove: false })).items[0].canDecide).toBe(false);
  });
});

describe('decideApproval', () => {
  const path = `/automations/${RULE}/approvals/${APPROVAL}`;
  let version: string;
  beforeEach(async () => {
    zernio({ 'GET /automations': list(rule()), [`GET /automations/${RULE}/approvals`]: list(approval()) });
    version = (await listRuleApprovals({ caller, mayApprove: true })).items[0]!.version;
    sent.length = 0;
  });
  const decide = (decision: 'approve' | 'reject', by = caller, seen: string | undefined = version) =>
    decideApproval({
      caller: by,
      ruleId: RULE,
      approvalId: APPROVAL,
      input: { customerId: google.customerId, decision, requestId: REQUEST_ID, version: seen },
    });
  const job = (overrides: Record<string, unknown> = {}) => ({ id: 'job_1', status: 'queued', result: null, errors: [], ...overrides });
  const [held] = approval().changes;
  const decided = approval({
    status: 'approved',
    canDecide: false,
    changes: [
      { ...held, status: 'applied' },
      { ...held, subject: { id: '2', name: null }, status: 'skipped', reason: 'automation_off' },
    ],
  });
  const results = [
    { name: 'Brand', status: 'applied', reason: null },
    { name: '2', status: 'skipped', reason: 'automation_off' },
  ];

  it('a member who does not own the workspace decides when the rule names them, and an owner whom it does not name does not', async () => {
    const answers = {
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: [approval(), decided],
      [`POST ${path}/approve`]: job(),
      'GET /jobs/job_1': job({ status: 'succeeded' }),
    };
    zernio(answers);
    await expect(decide('approve', stranger)).rejects.toMatchObject({ status: 403 });
    expect(writes()).toEqual([]);
    zernio(answers);
    expect(await decide('approve', { ...caller, isOwner: async () => false })).toEqual({ done: true, results });
  });

  it('approves for an approver, once per click, and says what Zernio did with each change', async () => {
    const log = vi.spyOn(logger, 'info');
    zernio({
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: [approval(), decided],
      [`POST ${path}/approve`]: job(),
      'GET /jobs/job_1': job({ status: 'succeeded' }),
    });
    expect(await decide('approve')).toEqual({ done: true, results });
    expect(writes()).toEqual([`POST ${path}/approve`]);
    expect(sent.find(({ path: one }) => one.startsWith('POST'))).toMatchObject({
      body: {},
      headers: { 'Idempotency-Key': REQUEST_ID, Authorization: 'Bearer write-key' },
    });
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ approvalId: APPROVAL, by: caller.email }));
    log.mockRestore();
  });

  it('approves only the changes that the person saw, and rejects any', async () => {
    const [change] = approval().changes;
    const answers = { [`GET /automations/${RULE}`]: rule(), [`POST ${path}/approve`]: job(), [`POST ${path}/reject`]: approval() };
    for (const changes of [
      [{ ...change, target: { dailyBudget: 400 } }],
      [{ ...change, target: { dailyBudget: 40, bidAmount: 9 } }],
      [{ ...change, subject: { id: '2', name: 'Brand' } }],
      [change, { ...change, actionId: 'other' }],
      [{ ...change, target: { dailyBudget: 40, endDate: null } }],
      [{ ...change, previous: { bidAmount: 50 }, target: { bidAmount: 40 } }],
    ]) {
      zernio({ ...answers, [`GET ${path}`]: approval({ changes }) });
      await expect(decide('approve')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('not the ones that you saw') });
    }
    zernio({ ...answers, [`GET ${path}`]: approval() });
    const input = { customerId: google.customerId, decision: 'approve' as const, requestId: REQUEST_ID };
    await expect(decideApproval({ caller, ruleId: RULE, approvalId: APPROVAL, input })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Reload it'),
    });
    expect(writes()).toEqual([]);
    zernio({ ...answers, [`GET ${path}`]: approval({ changes: [{ ...change, target: { dailyBudget: 400 } }] }) });
    expect(await decide('reject')).toEqual({ done: true, results: [] });
  });

  it('rejects without a job', async () => {
    zernio({
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: approval(),
      [`POST ${path}/reject`]: approval({ status: 'rejected' }),
    });
    expect(await decide('reject')).toEqual({ done: true, results: [] });
    expect(writes()).toEqual([`POST ${path}/reject`]);
  });

  it.each<[string, Record<string, unknown>, typeof caller, number]>([
    ['a person the rule does not name', {}, stranger, 403],
    [
      'an approver the rule no longer names',
      { [`GET /automations/${RULE}`]: rule({ steps: [{ type: 'approval.request', to: ['new@example.com'] }, { type: 'ads.pause' }] }) },
      caller,
      403,
    ],
    ['a rule that does not ask', { [`GET /automations/${RULE}`]: rule({ steps: [{ type: 'ads.pause' }] }) }, caller, 403],
    ['a request that is decided', { [`GET ${path}`]: approval({ status: 'expired' }) }, caller, 409],
    ['a key whose owner is not an approver', { [`GET ${path}`]: approval({ canDecide: false }) }, caller, 409],
    [
      'a rule on another ad account',
      {
        [`GET /automations/${RULE}`]: rule({
          subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] },
        }),
      },
      caller,
      404,
    ],
  ])('sends no decision for %s', async (_name, answers, by, status) => {
    zernio({
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: approval(),
      [`POST ${path}/approve`]: job(),
      [`POST ${path}/reject`]: approval(),
      ...answers,
    });
    await expect(decide('approve', by)).rejects.toMatchObject({ status });
    await expect(decide('reject', by)).rejects.toMatchObject({ status });
    expect(writes()).toEqual([]);
  });

  it('waits for the result, also when the key cannot read the job', async () => {
    vi.useFakeTimers();
    zernio({
      [`GET /automations/${RULE}`]: rule(),
      [`GET ${path}`]: [approval(), approval(), approval({ status: 'approved' }), decided],
      [`POST ${path}/approve`]: job(),
    });
    const outcome = decide('approve');
    await vi.runAllTimersAsync();
    expect(await outcome).toEqual({ done: true, results });
  });

  it('does not say that it is done while the request still waits, and tells why a job failed', async () => {
    vi.useFakeTimers();
    const answers = { [`GET /automations/${RULE}`]: rule(), [`GET ${path}`]: approval(), [`POST ${path}/approve`]: job() };
    zernio({ ...answers, 'GET /jobs/job_1': job({ status: 'running' }) });
    const open = decide('approve');
    await vi.runAllTimersAsync();
    expect(await open).toEqual({ done: false, results: [] });
    zernio({
      ...answers,
      'GET /jobs/job_1': job({ status: 'failed', errors: [{ code: 'x', message: 'The automation is acting right now' }] }),
    });
    await expect(decide('approve')).rejects.toThrow('The automation is acting right now');
  });
});

describe('listRuleChanges', () => {
  const read = (cursor?: string) => listRuleChanges({ workspaceId: google.workspaceId, cursor });
  const elsewhere = action({ id: 'x', adAccount: { accountId: 'other', adAccountId: 'other' } });

  it('ends within a minute when Zernio is slow, with the place to go on from', async () => {
    const pages = ['two', 'three', 'four', 'five', 'six'].map((nextCursor) => ({ data: [elsewhere], pagination: { nextCursor } }));
    zernio({ 'GET /automations/actions': pages });
    slowZernio(20_000);
    const { answer, took } = await timed(() => read());
    expect(took).toBeLessThan(60_000);
    expect(answer).toEqual({ items: [], nextCursor: 'three' });
  });

  it("lists the changes on Madison's ad accounts, and offers an undo only where Zernio has one", async () => {
    const named = (id: string, overrides: Record<string, unknown>) => action({ id, ...overrides });
    zernio({
      'GET /automations/actions': list(
        action(),
        elsewhere,
        named('skipped', { status: 'skipped', reason: 'at_limit', target: null }),
        named('copy', { type: 'ads.duplicate', previous: null, target: null }),
        named('pause', { type: 'ads.pause', previous: null, target: null }),
        named('keyword', { type: 'ads.pause', subject: { kind: 'keyword', id: '2', name: null } }),
        named('roas', { type: 'ads.set_target', previous: { targetRoas: 3 }, target: { targetRoas: 4 } }),
      ),
    });
    const { items, nextCursor } = await read();
    expect(nextCursor).toBeNull();
    expect(items[0]).toEqual({
      id: CHANGE,
      ruleId: RULE,
      ruleName: 'Night budget',
      customerId: google.customerId,
      platform: 'google',
      name: 'Brand',
      type: 'ads.set_budget',
      status: 'applied',
      reason: null,
      currency: 'EUR',
      createdAt: AT,
      from: 50,
      to: 40,
      money: true,
      canUndo: true,
    });
    expect(items.map(({ id, canUndo }) => [id, canUndo])).toEqual([
      [CHANGE, true],
      ['skipped', false],
      ['copy', false],
      ['pause', true],
      ['keyword', false],
      ['roas', true],
    ]);
    expect(items.at(-1)).toMatchObject({ from: 3, to: 4, money: false });
  });

  it('passes over pages of other ad accounts, and stops after a few', async () => {
    const other = (next: string | null) => ({ data: [elsewhere], pagination: { nextCursor: next } });
    zernio({ 'GET /automations/actions': [other('2'), { data: [action()], pagination: { nextCursor: '3' } }] });
    expect(await read()).toMatchObject({ items: [{ id: CHANGE }], nextCursor: '3' });
    expect(sent.map(({ query }) => query.get('cursor'))).toEqual([null, '2']);
    sent.length = 0;
    zernio({ 'GET /automations/actions': other('more') });
    expect(await read('start')).toEqual({ items: [], nextCursor: 'more' });
    expect(sent).toHaveLength(5);
  });
});

describe('undoRuleChange', () => {
  const approver = { ...stranger, isOwner: async () => false };
  const undo = () => undoRuleChange({ caller: approver, changeId: CHANGE, input: { ruleId: RULE, createdAt: AT } });

  it('is refused to a person who may not approve ad changes, before Zernio is asked', async () => {
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    const caller = { ...stranger, mayApprove: async () => false };
    await expect(undoRuleChange({ caller, changeId: CHANGE, input: { ruleId: RULE, createdAt: AT } })).rejects.toMatchObject({
      status: 403,
      message: 'Only the owner and people who may approve can undo a change of a rule',
    });
    expect(asked).not.toHaveBeenCalled();
  });
  const undoPath = `POST /automations/actions/${CHANGE}/undo`;

  it('finds the change in the log again, and puts it back', async () => {
    zernio({
      'GET /automations/actions': list(action({ id: 'other' }), action()),
      [undoPath]: { id: 'new-0', status: 'applied', reason: null },
    });
    expect(await undo()).toEqual({ status: 'applied', reason: null });
    expect(Object.fromEntries(sent[0].query)).toEqual({ limit: '100', automationId: RULE, from: AT, to: AT });
    expect(writes()).toEqual([undoPath]);
  });

  it("refuses a change of one of Madison's own rules, and any change while Madison does not know them", async () => {
    zernio({
      'GET /automations/actions': list(action({ automationId: OWN })),
      [undoPath]: { id: 'new-0', status: 'applied', reason: null },
    });
    await expect(undo()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Madison's own rules") });
    h.findOwnRuleIds.mockResolvedValue(null);
    await expect(undo()).rejects.toMatchObject({ status: 409 });
    expect(writes()).toEqual([]);
  });

  it('finds a change on the second page of a large check, and passes on why the ad platform said no', async () => {
    const log = vi.spyOn(logger, 'info');
    const refusal = { error: { code: 'platform_api_error', message: 'The platform refused the undo: campaign removed' } };
    zernio({
      'GET /automations/actions': [{ data: [action({ id: 'other' })], pagination: { nextCursor: '2' } }, list(action())],
      [undoPath]: Response.json(refusal, { status: 502 }),
    });
    await expect(undo()).rejects.toThrow('campaign removed');
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ changeId: CHANGE, by: stranger.email }));
    log.mockRestore();
  });

  it('shows no raw text of Zernio or of the ad platform: not in the log of changes, and not in a refusal', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    zernio({
      'GET /automations/actions': list(action({ status: 'failed', reason: fakeProviderError() })),
    });
    const { items } = await listRuleChanges({ workspaceId: google.workspaceId });
    expect(items.map(({ reason }) => reason)).toEqual(['Zernio gave no reason that Madison can show.']);
    zernio({ 'GET /automations/actions': list(action()), [undoPath]: { id: 'n', status: 'skipped', reason: fakeProviderError() } });
    expect(await undo()).toEqual({ status: 'skipped', reason: 'Zernio gave no reason that Madison can show.' });
    for (const [status, code] of [
      [400, 'x'],
      [401, 'x'],
      [403, 'x'],
      [409, 'x'],
      [502, 'platform_api_error'],
    ] as const) {
      zernio({
        'GET /automations/actions': list(action()),
        [undoPath]: Response.json({ error: { code, message: fakeProviderError() } }, { status }),
      });
      const message = await undo().then(
        () => 'no error',
        (error: Error) => error.message,
      );
      expect(leaksIn(message), message).toEqual([]);
      expect(message).toMatch(status === 401 ? /Check Zernio in Settings\.$/ : /\(Error ID: [A-Z0-9]{8}\)$/);
    }
    log.mockRestore();
  });

  it.each<[string, unknown[], number]>([
    ['is not in the log', [action({ id: 'other' })], 404],
    ['is on an ad account that Madison does not have', [action({ adAccount: { accountId: 'x', adAccountId: 'other' } })], 404],
    ['was not made', [action({ status: 'failed' })], 409],
  ])('refuses a change that %s', async (_name, actions, status) => {
    zernio({ 'GET /automations/actions': list(...actions), [undoPath]: { id: 'new-0', status: 'applied', reason: null } });
    await expect(undo()).rejects.toMatchObject({ status });
    expect(writes()).toEqual([]);
  });
});
