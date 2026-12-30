import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccounts } from '../config';

const h = vi.hoisted(() => ({
  findOwnRuleIds: vi.fn(),
  findRulesSetup: vi.fn(),
  findAllOwnRuleIds: vi.fn(async () => [] as string[]),
  addOwnRuleId: vi.fn(),
  listRuleFollows: vi.fn(),
  setRuleFollow: vi.fn(),
  active: vi.fn(async () => {}),
  recordAudit: vi.fn(async (_db: unknown, _entry: unknown) => {}),
}));
vi.mock('../audit-log', () => ({ recordAudit: h.recordAudit }));
vi.mock('../workspace-active', () => ({ requireActiveWorkspace: h.active }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('../repositories/rules-setup.repository', () => ({ findRulesSetup: h.findRulesSetup }));
vi.mock('../repositories/own-rules.repository', async (original) => ({
  isMissingTable: (await original<typeof import('../repositories/own-rules.repository')>()).isMissingTable,
  findOwnRuleIds: h.findOwnRuleIds,
  findAllOwnRuleIds: h.findAllOwnRuleIds,
  addOwnRuleId: h.addOwnRuleId,
}));
vi.mock('../repositories/rule-follows.repository', () => ({ listRuleFollows: h.listRuleFollows, setRuleFollow: h.setRuleFollow }));

import { setStoredZernioKey } from '@madison/core/zernio-api';
import { logger } from '../../logger';
import { createRuleSchema, type RuleChange, type RuleDraft, ruleDraftSchema, updateRuleSchema } from '../user-rules/contract';
import {
  countRulesOn,
  createUserRule,
  deleteUserRule,
  listUserRules,
  readRuleOptions,
  reviewUserRule,
  setUserRuleStatus,
  stopAutomaticRules,
  updateUserRule,
} from '../user-rules/manage-rules';
import { setUserRuleFollow } from '../user-rules/rule-follow';
import { automationSchema, ruleBuilderUrl, ruleEditUrl, ruleListUrl, toUserRule } from '../user-rules/automation-body';

const [google] = madisonAccounts();
const meta = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const caller = {
  workspaceId: google.workspaceId,
  userId: 'u1',
  email: 'person@example.com',
  isOwner: async () => true,
  mayApprove: async () => true,
};
/** A member of a cloud workspace who does not own it. */
const member = { ...caller, isOwner: async () => false, mayApprove: async () => false };
const REQUEST_ID = '5f0c6a52-3a2e-4d0b-9d0c-0d8b4f1f2a10';
const MINE = 'a'.repeat(24);
const OWN = 'b'.repeat(24);

const draft: RuleDraft = {
  customerId: google.customerId,
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  times: [],
  scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
  quietHours: null,
  filters: [],
  match: 'all',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
  confirmChecks: 2,
  change: null,
};
const change: RuleChange = {
  step: { type: 'ads.change_budget', direction: 'increase', percent: 20, limit: 80 },
  approval: 'ask',
  cooldown: '1d',
  maxChangesPerDay: 3,
};
const acting: RuleDraft = { ...draft, change };
const automation = (overrides: Record<string, unknown> = {}) => ({
  id: MINE,
  kind: 'ad_rule',
  name: 'Spend watch',
  status: 'paused',
  version: 'v1',
  lastCheckAt: null,
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }] },
  conditions: { all: draft.conditions },
  alert: { confirmChecks: 2 },
  steps: [{ id: 'notify', type: 'notify.send', to: [{ accountId: 'c'.repeat(24) }] }],
  limits: { cooldown: '1d' },
  ...overrides,
});
const changesAds = automation({
  steps: [
    { id: 'pause', type: 'ads.pause' },
    { id: 'notify', type: 'notify.send' },
  ],
});
const APPROVAL = { id: 'approval', type: 'approval.request', to: ['owner@example.com'], expiresIn: '1d' };
const NOTIFY = automation().steps[0];
const RAISE = { id: 'budget', type: 'ads.change_budget', by: '+20%', max: 80 };
/** `acting` as Zernio answers it. */
const asksFirst = (overrides: Record<string, unknown> = {}) =>
  automation({ steps: [APPROVAL, RAISE, NOTIFY], limits: { cooldown: '1d', maxChangesPerDay: 3 }, ...overrides });
const actsAlone = (overrides: Record<string, unknown> = {}) => asksFirst({ steps: [RAISE, NOTIFY], ...overrides });

interface Sent {
  method: string;
  path: string;
  key: string;
  headers: Record<string, string>;
  body: unknown;
}
const sent: Sent[] = [];
/** The reads of what the key may do, kept apart from the calls about rules. */
const verified: Sent[] = [];
/** The looks at a connection: whether Zernio shows it to this key. */
const looks: Sent[] = [];
const verifiedKey = (access: Record<string, unknown> = {}) => ({
  access: { readOnly: false, readOnlyResourceGroups: [], disabledResourceGroups: [], restricted: false, ...access },
  key: { scope: 'full' },
});
const OWNER = { ...verifiedKey(), user: { id: 'u', name: null, email: 'owner@example.com' } };
const writes = () => sent.filter(({ method }) => method !== 'GET');
/** The rules that a pause turned off, by id: the next list shows them so. */
const paused = new Set<string>();
const withPaused = (answer: unknown) => {
  const { data } = answer as { data?: unknown };
  if (!Array.isArray(data)) return answer;
  return { ...(answer as object), data: data.map((rule) => (paused.has(rule?.id) ? { ...rule, status: 'paused' } : rule)) };
};
/** The fake Zernio: an answer per `METHOD path`, with a status when it is a refusal. */
function zernio(answers: Record<string, unknown | [status: number, body: unknown]>) {
  paused.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const { origin, pathname, searchParams } = new URL(url);
      expect(origin).toBe('https://zernio.test');
      const headers = init.headers as Record<string, string>;
      const name = `${init.method} ${pathname.replace('/v2', '')}${searchParams.has('cursor') ? `?${searchParams.get('cursor')}` : ''}`;
      (name === 'GET /auth/verify' ? verified : name.endsWith('/health') ? looks : sent).push({
        method: init.method!,
        path: name,
        key: headers.Authorization,
        headers,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const reached = name.endsWith('/health') ? {} : undefined;
      const answer = answers[name] ?? (name === 'GET /auth/verify' ? verifiedKey() : reached);
      if (answer === undefined)
        return Response.json({ error: { code: 'resource_not_found', message: 'Automation not found' } }, { status: 404 });
      if (Array.isArray(answer)) return Response.json(answer[1], { status: answer[0] });
      const pause = /^POST \/automations\/([^/]+)\/pause$/.exec(name);
      if (pause && (answer as { status?: string }).status === 'paused') paused.add(pause[1]!);
      return Response.json(name.startsWith('GET /automations') ? withPaused(answer) : answer);
    }),
  );
}
const list = (...data: unknown[]) => ({ data, pagination: { nextCursor: null } });

beforeEach(() => {
  sent.length = 0;
  verified.length = 0;
  looks.length = 0;
  h.findOwnRuleIds.mockResolvedValue({ [OWN]: 'spend-pace' });
  h.findRulesSetup.mockResolvedValue(null);
  for (const mock of [h.addOwnRuleId, h.listRuleFollows, h.setRuleFollow, h.active, h.recordAudit]) mock.mockReset();
  h.listRuleFollows.mockResolvedValue([]);
  h.setRuleFollow.mockResolvedValue([]);
  vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
  vi.stubEnv('ZERNIO_API_KEY', 'read-key');
  vi.stubEnv('ZERNIO_RULES_API_KEY', 'write-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('listUserRules', () => {
  it("lists people's rules of Madison's accounts, every page, without Madison's own rules", async () => {
    const elsewhere = automation({
      id: 'd'.repeat(24),
      subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] },
    });
    const otherConnection = automation({
      id: 'f'.repeat(24),
      subjects: { each: 'campaign', adAccounts: [{ accountId: 'other', adAccountId: google.customerId }] },
    });
    const onMeta = automation({
      id: 'e'.repeat(24),
      name: 'A Meta rule',
      subjects: { each: 'ad', adAccounts: [{ accountId: meta.socialAccountId, adAccountId: meta.customerId }] },
    });
    zernio({
      'GET /automations': { data: [automation(), automation({ id: OWN })], pagination: { nextCursor: 'next' } },
      'GET /automations?next': list(elsewhere, otherConnection, onMeta),
    });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(page.items.map(({ name, platform }) => [name, platform])).toEqual([
      ['A Meta rule', 'meta'],
      ['Spend watch', 'google'],
    ]);
    expect(page.items[1]).toMatchObject({ id: MINE, version: 'v1', active: false, monitoring: true, draft, follows: true });
  });

  it('says which rules Madison follows: only a switch turned off on the same ad account stops it', async () => {
    const other = automation({ id: 'e'.repeat(24), name: 'Other watch' });
    h.listRuleFollows.mockResolvedValue([
      { customerId: google.customerId, ruleId: MINE, follows: false, changedAt: new Date() },
      { customerId: meta.customerId, ruleId: other.id, follows: false, changedAt: new Date() },
      { customerId: google.customerId, ruleId: OWN, follows: false, changedAt: new Date() },
    ]);
    zernio({ 'GET /automations': list(automation(), other, automation({ id: OWN })) });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(h.listRuleFollows).toHaveBeenCalledWith({}, { workspaceId: google.workspaceId });
    expect(page.items.map(({ name, follows }) => [name, follows])).toEqual([
      ['Other watch', true],
      ['Spend watch', false],
    ]);
    expect(page.own.every((rule) => !('follows' in rule))).toBe(true);
  });

  it('follows every rule on a database without the migration', async () => {
    h.listRuleFollows.mockRejectedValue(new Error('Failed query', { cause: Object.assign(new Error('no table'), { code: '42P01' }) }));
    zernio({ 'GET /automations': list(automation()) });
    expect((await listUserRules({ workspaceId: google.workspaceId })).items.map(({ follows }) => follows)).toEqual([true]);
  });

  it("says why the list is empty when every rule on Madison's connection is its own, and counts the rules on another connection", async () => {
    const ownGoogle = automation({ id: OWN, name: 'Spend pace', status: 'active', lastCheckAt: '2026-12-01T10:00:00.000Z' });
    const ownMeta = automation({
      id: OWN,
      name: 'Meta pace',
      subjects: { each: 'campaign', adAccounts: [{ accountId: meta.socialAccountId, adAccountId: meta.customerId }] },
    });
    const oldConnection = (id: string) =>
      automation({ id, subjects: { each: 'campaign', adAccounts: [{ accountId: 'c'.repeat(24), adAccountId: google.customerId }] } });
    const otherAdAccount = automation({
      id: 'd'.repeat(24),
      subjects: { each: 'campaign', adAccounts: [{ accountId: 'c'.repeat(24), adAccountId: 'other' }] },
    });
    // An old check of Madison's on the other connection is not counted.
    zernio({
      'GET /automations': list(
        ownGoogle,
        ownMeta,
        oldConnection('1'.repeat(24)),
        oldConnection('2'.repeat(24)),
        oldConnection(OWN),
        otherAdAccount,
      ),
    });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(page.items).toEqual([]);
    expect(page.own).toMatchObject([
      {
        id: OWN,
        madison: true,
        customerId: meta.customerId,
        platform: 'meta',
        name: 'Meta pace',
        active: false,
        level: 'campaign',
        diagram: expect.objectContaining({ notifies: true, changes: [] }),
        editUrl: `https://zernio.test/dashboard/automations/${OWN}`,
        lastCheckAt: null,
      },
      {
        id: OWN,
        madison: true,
        customerId: google.customerId,
        platform: 'google',
        name: 'Spend pace',
        active: true,
        level: 'campaign',
        diagram: expect.objectContaining({ notifies: true, changes: [] }),
        editUrl: `https://zernio.test/dashboard/automations/${OWN}`,
        lastCheckAt: '2026-12-01T10:00:00.000Z',
      },
    ]);
    expect(page.elsewhere).toEqual([{ customerId: google.customerId, platform: 'google', count: 2 }]);
    expect(writes()).toEqual([]);
  });

  it('marks a rule that can change ads, and leaves out the draft of a rule the form cannot show', async () => {
    const set = (id: string, overrides: Record<string, unknown>) => automation({ id, name: id, ...overrides });
    zernio({
      'GET /automations': list(
        { ...changesAds, name: 'a' },
        set('b', {
          trigger: {
            type: 'schedule',
            times: [
              { days: ['mon'], at: '09:00' },
              { days: ['fri'], at: '18:00' },
            ],
          },
        }),
        set('c', { subjects: { ...automation().subjects, groups: [{ name: 'g' }] } }),
        set('d', { conditions: { all: [{ ...draft.conditions[0], metric: 'result:sales', model: 'linear' }] } }),
        set('e', { alert: undefined }),
        set('f', { steps: [] }),
        set('g', { subjects: { ...automation().subjects, filters: [{ field: 'budget_level', op: 'equals', value: 'campaign' }] } }),
        set('h', { steps: [RAISE, { id: 'pause', type: 'ads.pause' }, NOTIFY], limits: { cooldown: '1d', maxChangesPerDay: 3 } }),
        set('i', { steps: [RAISE, NOTIFY], limits: { cooldown: '6h', maxChangesPerDay: 3 } }),
        set('j', { steps: [{ ...APPROVAL, expiresIn: '3d' }, RAISE, NOTIFY], limits: { cooldown: '1d', maxChangesPerDay: 3 } }),
        set('k', { steps: [{ id: 'copy', type: 'ads.duplicate' }, NOTIFY], limits: { cooldown: '1d', maxChangesPerDay: 3 } }),
        set('l', {
          subjects: { ...automation().subjects, each: 'keyword' },
          steps: [RAISE, NOTIFY],
          limits: { cooldown: '1d', maxChangesPerDay: 3 },
        }),
      ),
    });
    const { items } = await listUserRules({ workspaceId: google.workspaceId });
    expect(items.map((rule) => [rule.name, rule.monitoring, rule.draft, rule.notInForm])).toEqual([
      ['a', false, null, 'change limits of another kind'],
      ['b', true, null, 'more than one set time'],
      ['c', true, null, 'campaign groups'],
      ['d', true, null, 'a condition such as a result metric'],
      ['e', true, null, 'an alert of another kind'],
      ['f', false, null, 'no step that this page knows'],
      ['g', true, null, 'filters such as days live or days since a change'],
      ['h', false, null, 'more than one change'],
      ['i', false, null, 'change limits of another kind'],
      ['j', false, null, 'an approval that waits more than a day'],
      ['k', false, null, 'a change of another kind, such as a copy or a name tag'],
      ['l', false, null, 'a change of keywords or search terms'],
    ]);
  });

  it('gives every rule a diagram of the rule as Zernio has it and a link to edit it there, also a rule the form cannot show', async () => {
    const odd = automation({
      id: 'e'.repeat(24),
      name: 'Odd',
      trigger: {
        type: 'schedule',
        times: [
          { days: ['mon'], at: '09:00' },
          { days: ['fri'], at: '18:00' },
        ],
      },
      steps: [APPROVAL, { id: 'x', type: 'ads.duplicate' }, NOTIFY],
      limits: { cooldown: '1d', maxChangesPerDay: 2 },
    });
    zernio({ 'GET /automations': list(odd) });
    const [rule] = (await listUserRules({ workspaceId: google.workspaceId })).items;
    expect(rule.draft).toBeNull();
    expect(rule.editUrl).toBe(`https://zernio.test/dashboard/automations/${'e'.repeat(24)}`);
    expect(ruleBuilderUrl({ ZERNIO_URL: 'https://zernio.test/' })).toBe('https://zernio.test/dashboard/automations/new?kind=ad_rule');
    expect(ruleBuilderUrl({})).toBe('https://zernio.com/dashboard/automations/new?kind=ad_rule');
    expect(ruleListUrl({ ZERNIO_URL: 'https://zernio.test/' })).toBe('https://zernio.test/dashboard/automations');
    expect(ruleEditUrl('a/b?c', { ZERNIO_URL: 'https://zernio.test/' })).toBe('https://zernio.test/dashboard/automations/a%2Fb%3Fc');
    expect(rule.diagram).toMatchObject({
      view: {
        level: 'campaign',
        every: null,
        times: [
          { days: ['mon'], at: '09:00' },
          { days: ['fri'], at: '18:00' },
        ],
      },
      approval: { to: ['owner@example.com'], expiresIn: '1d' },
      changes: [{ type: 'ads.duplicate' }],
      limits: { cooldown: '1d', maxChangesPerDay: 2 },
      notifies: true,
    });
  });

  it('shows the other rules when it cannot read some, and names those', async () => {
    const elsewhere = { subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] } };
    zernio({
      'GET /automations': list(
        automation(),
        automation({ id: '1'.repeat(24), name: 'Odd rule', version: 7 }),
        automation({ id: '2'.repeat(24), name: 'Odd, on another ad account', version: 7, ...elsewhere }),
      ),
    });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(page.items.map(({ name }) => name)).toEqual(['Spend watch']);
    expect(page.notShown).toBe('Madison cannot read these rules, look at them in Zernio: Odd rule.');
  });

  it('shows more than 2,000 rules, and says when Zernio did not give all', async () => {
    const pageOf = (from: number) =>
      Array.from({ length: 100 }, (_, index) =>
        automation({ id: String(from * 100 + index).padStart(24, '0'), name: `Rule ${from * 100 + index}` }),
      );
    const answers = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => [
        index === 0 ? 'GET /automations' : `GET /automations?${index}`,
        { data: pageOf(index), pagination: { nextCursor: index === 24 ? null : String(index + 1) } },
      ]),
    );
    zernio(answers);
    const all = await listUserRules({ workspaceId: google.workspaceId });
    expect([all.items.length, all.notShown]).toEqual([2500, null]);
    zernio({ ...answers, 'GET /automations?3': [500, {}] });
    const some = await listUserRules({ workspaceId: google.workspaceId });
    expect([some.items.length, some.notShown]).toEqual([300, expect.stringContaining('Zernio did not give all rules')]);
  });

  it('shows no rule while Madison does not know its own, as nobody can tell whose it is, and says how many there are', async () => {
    h.findOwnRuleIds.mockResolvedValue(null);
    zernio({ 'GET /automations': list(automation({ id: OWN }), automation()) });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect([page.items, page.own, page.notShown]).toEqual([[], [], null]);
    expect(page.unchecked).toContainEqual({ platform: 'google', state: 'finding', rules: 2, asks: false });
  });

  it.each(['making', 'ready'])(
    'sorts no rule while Madison makes its own (%s): the id of a rule is stored after Zernio made it',
    async (state) => {
      const inTenMinutes = new Date(Date.now() + 600_000);
      h.findRulesSetup.mockResolvedValue({ state, lockedUntil: inTenMinutes });
      zernio({ 'GET /automations': list(automation({ id: OWN }), automation({ id: 'e'.repeat(24) })) });
      const making = await listUserRules({ workspaceId: google.workspaceId });
      expect([making.items, making.own]).toEqual([[], []]);
      expect(making.unchecked).toContainEqual({ platform: 'google', state: 'finding', rules: 2, asks: false });
      // A try that stopped with its process makes nothing any more.
      h.findRulesSetup.mockResolvedValue({ state, lockedUntil: new Date(Date.now() - 1000) });
      expect((await listUserRules({ workspaceId: google.workspaceId })).own).toHaveLength(1);
    },
  );

  it('reads whose rules they are only after Zernio gave them', async () => {
    let read = false;
    h.findOwnRuleIds.mockImplementation(async () => (read ? { [OWN]: 'spend-pace' } : {}));
    zernio({ 'GET /automations': list(automation({ id: OWN })) });
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
      const response = await answer(...call);
      read = true;
      return response;
    });
    expect((await listUserRules({ workspaceId: google.workspaceId })).items).toEqual([]);
  });

  it.each([
    ['Madison never made one', {}, 'none'],
    ['Madison made one, also when none is on now', { [OWN]: 'status-flip' }, undefined],
  ])('says which ad account has no check of Madison: %s', async (_name, ids, state) => {
    h.findOwnRuleIds.mockResolvedValue(ids);
    zernio({ 'GET /automations': list(automation()) });
    const { unchecked } = await listUserRules({ workspaceId: google.workspaceId });
    expect(unchecked.find(({ platform }) => platform === 'google')?.state).toBe(state);
  });

  describe('after the last try to make the rules of Madison', () => {
    const minutes = (count: number) => new Date(Date.now() + count * 60_000);
    const said = async () => {
      zernio({ 'GET /automations': list(automation()) });
      return (await listUserRules({ workspaceId: google.workspaceId })).unchecked.find(({ platform }) => platform === 'google');
    };
    const FAILED = { state: 'failed', lockedUntil: null, updatedAt: minutes(-5), problem: 'Zernio is busy.' };
    const STOPPED = { state: 'making', lockedUntil: minutes(-1), updatedAt: minutes(-11), problem: null };

    it.each([
      ['it failed, and no check looked yet', FAILED, null, { state: 'finding', rules: 1, failed: { problem: 'Zernio is busy.' } }],
      ['it failed, and a check found none', FAILED, {}, { state: 'none', rules: 0, failed: { problem: 'Zernio is busy.' } }],
      ['it stopped with its process', STOPPED, null, { state: 'finding', rules: 1, failed: { problem: null } }],
    ])('says that nothing watches the ad account, and why: %s', async (_name, row, ids, expected) => {
      h.findRulesSetup.mockResolvedValue(row);
      h.findOwnRuleIds.mockResolvedValue(ids);
      expect(await said()).toEqual({ platform: 'google', asks: false, ...expected });
    });

    it.each([
      ['a try runs', { ...STOPPED, lockedUntil: minutes(5) }, null],
      // An order on the queue has a hold that was over from the start.
      ['an order waits for its turn', { ...STOPPED, lockedUntil: minutes(-6), updatedAt: minutes(-5) }, null],
      ['there was no try yet', null, null],
      ['the set is made, with no rule left', { ...FAILED, state: 'ready', problem: null }, {}],
    ])('says nothing of a failure while %s', async (_name, row, ids) => {
      h.findRulesSetup.mockResolvedValue(row);
      h.findOwnRuleIds.mockResolvedValue(ids);
      const account = await said();
      expect(account?.state).toBe(ids ? 'none' : 'finding');
      expect(account).not.toHaveProperty('failed');
    });

    it.each(['ready', 'failed'])(
      'says nothing where a person deleted all alerts of Madison (%s): their ids are still stored',
      async (state) => {
        h.findRulesSetup.mockResolvedValue({ ...FAILED, state });
        expect(await said()).toBeUndefined();
      },
    );
  });

  describe('with the Zernio key', () => {
    const READ_ONLY = 'This Zernio key can only read. Use a read-write key to make rules here.';
    const LIMITED = 'This Zernio key may not change ad rules. Use a read-write key with access to Accounts and Ads to make rules here.';
    const useKeys = ({ rules = '', web = '', older = '' }) => {
      vi.stubEnv('ZERNIO_RULES_API_KEY', rules);
      vi.stubEnv('ZERNIO_API_KEY', web);
      vi.stubEnv('ZERNIO_STAFF_API_KEY', older);
    };
    const open = () => listUserRules({ workspaceId: google.workspaceId });
    const create = () => createUserRule({ caller, input: { requestId: REQUEST_ID, active: false, draft } });
    const keysUsed = () => [...new Set([...sent, ...verified].map(({ key }) => key))];

    it.each([
      ['for the rules when it is set', { rules: 'rules-rw', web: 'web-a', older: 'older-a' }, 'rules-rw'],
      ['of the web app when no other is set', { web: 'web-rw', older: 'older-b' }, 'web-rw'],
      ['of the web app under its older name', { older: 'older-rw' }, 'older-rw'],
    ])('reads and writes with the key %s', async (_name, keys, expected) => {
      useKeys(keys);
      zernio({ 'GET /automations': list(), 'POST /automations': automation() });
      expect(await open()).toEqual({
        items: [],
        own: [],
        elsewhere: [],
        unchecked: expect.any(Array),
        canWrite: true,
        canPause: true,
        readOnlyBecause: null,
        notReached: null,
        notShown: null,
        stopNeeded: false,
        newRuleUrl: 'https://zernio.test/dashboard/automations/new?kind=ad_rule',
      });
      await create();
      expect(writes()).toHaveLength(1);
      expect(keysUsed()).toEqual([`Bearer ${expected}`]);
    });

    it.each([
      ['a read-only key', 'web-ro', { readOnly: true }, READ_ONLY],
      ['a key that may only read Accounts', 'web-accounts', { readOnlyResourceGroups: ['accounts'] }, LIMITED],
      ['a key without Ads', 'web-no-ads', { disabledResourceGroups: ['ads'] }, LIMITED],
      ['a read-only key for the rules, next to a web key that may write', 'rules-ro', { readOnly: true }, READ_ONLY],
    ])('only reads with %s, says so, and sends no write', async (_name, key, access, why) => {
      useKeys(key === 'rules-ro' ? { rules: key, web: 'web-rw2' } : { web: key });
      zernio({ 'GET /automations': list(automation()), 'POST /automations': automation(), 'GET /auth/verify': verifiedKey(access) });
      const page = await open();
      expect([page.items.length, page.canWrite, page.canPause, page.readOnlyBecause]).toEqual([1, false, false, why]);
      await expect(create()).rejects.toMatchObject({ status: 403, message: why });
      expect(writes()).toEqual([]);
    });

    it('says which key to set when there is none', async () => {
      useKeys({});
      zernio({});
      await expect(open()).rejects.toMatchObject({
        status: 503,
        message: expect.stringMatching(/not connected to Zernio.*Settings.*ZERNIO_API_KEY/),
      });
      await expect(create()).rejects.toMatchObject({ status: 503 });
      expect([...sent, ...verified]).toEqual([]);
    });

    it('uses the key that a person typed in Settings, and asks again what a replaced one may do', async () => {
      useKeys({});
      zernio({ 'GET /automations': list() });
      try {
        setStoredZernioKey('typed-rw');
        expect((await open()).canWrite).toBe(true);
        setStoredZernioKey('typed-ro');
        zernio({ 'GET /automations': list(), 'GET /auth/verify': verifiedKey({ readOnly: true }) });
        expect((await open()).readOnlyBecause).toContain('or connect Zernio again');
        expect(keysUsed()).toEqual(['Bearer typed-rw', 'Bearer typed-ro']);
      } finally {
        setStoredZernioKey(null);
      }
      await expect(open()).rejects.toMatchObject({ status: 503 });
    });

    it('asks Zernio once what the key may do, and again after ten minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        useKeys({ web: 'web-once' });
        zernio({ 'GET /automations': list() });
        await open();
        await open();
        expect(verified).toHaveLength(1);
        vi.setSystemTime(Date.now() + 10 * 60 * 1000);
        zernio({ 'GET /automations': list(), 'GET /auth/verify': verifiedKey({ readOnly: true }) });
        expect((await open()).canWrite).toBe(false);
        expect(verified).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('waits five seconds at most for what the key may do', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      useKeys({ web: 'web-slow' });
      zernio({ 'GET /automations': list() });
      await open();
      // What the key may do, and a look at the connection of each ad account with no rule.
      expect(timeout.mock.calls.map(([ms]) => ms).sort((a, b) => a - b)).toEqual([5_000, 5_000, 5_000, 30_000]);
      timeout.mockRestore();
    });

    it('pauses and stops rules without asking what the key may do', async () => {
      useKeys({ web: 'web-stop' });
      const running = automation({ ...changesAds, status: 'active' });
      zernio({
        'GET /auth/verify': [500, {}],
        'GET /automations': list(running),
        [`GET /automations/${MINE}`]: running,
        [`POST /automations/${MINE}/pause`]: changesAds,
      });
      expect((await setUserRuleStatus({ caller, ruleId: MINE, input: { customerId: google.customerId, active: false } })).active).toBe(
        false,
      );
      expect(verified).toEqual([]);
      // The stop asks after the pauses, and only to say which rules it can see. The rule is on again.
      paused.clear();
      expect(await stopAutomaticRules({ caller })).toEqual({
        stopped: ['Spend watch'],
        failed: [],
        unsure: 'Madison could not check that it sees all your Zernio profiles.',
      });
      expect(writes().map(({ path }) => path)).toEqual([`POST /automations/${MINE}/pause`, `POST /automations/${MINE}/pause`]);
    });

    it('in a suspended workspace pauses and stops rules, and writes nothing else', async () => {
      h.active.mockRejectedValue(new Error('suspended'));
      useKeys({ web: 'web-suspended' });
      const running = automation({ ...changesAds, status: 'active' });
      zernio({
        'GET /automations': list(running),
        [`GET /automations/${MINE}`]: running,
        [`POST /automations/${MINE}/pause`]: changesAds,
      });
      const on = { customerId: google.customerId, active: true, version: 'v1' } as const;
      await setUserRuleStatus({ caller, ruleId: MINE, input: { customerId: google.customerId, active: false } });
      // On again, for the stop.
      paused.clear();
      expect(await stopAutomaticRules({ caller })).toEqual({ stopped: ['Spend watch'], failed: [], unsure: null });
      const before = writes().length;
      for (const write of [
        () => setUserRuleStatus({ caller, ruleId: MINE, input: on }),
        () => updateUserRule({ caller, ruleId: MINE, input: { version: 'v1', draft: acting } }),
        () => createUserRule({ caller, input: { requestId: REQUEST_ID, active: false, draft } }),
        () => deleteUserRule({ caller, ruleId: MINE, customerId: google.customerId }),
      ])
        await expect(write()).rejects.toThrow('suspended');
      expect(writes()).toHaveLength(before);
    });

    it.each([
      ['Zernio does not say what the key may do', 'web-silent', [500, {}], 'Zernio did not answer. Try again.'],
      ['the key can only read', 'web-ro-2', verifiedKey({ readOnly: true }), READ_ONLY],
    ])('turns on, edits and reviews nothing while %s', async (_name, web, answer, message) => {
      useKeys({ web });
      const waiting = asksFirst();
      zernio({ 'GET /auth/verify': answer, [`GET /automations/${MINE}`]: waiting, [`PATCH /automations/${MINE}`]: waiting });
      await expect(
        setUserRuleStatus({ caller, ruleId: MINE, input: { customerId: google.customerId, active: true, version: 'v1' } }),
      ).rejects.toMatchObject({ message });
      await expect(updateUserRule({ caller, ruleId: MINE, input: { version: 'v1', draft: acting } })).rejects.toMatchObject({ message });
      await expect(reviewUserRule({ caller, ruleId: MINE, customerId: google.customerId })).rejects.toMatchObject({ message });
      expect(sent).toEqual([]);
    });

    it('still lists the rules when Zernio does not say what the key may do, sends no write, and asks again', async () => {
      useKeys({ web: 'web-unknown' });
      zernio({ 'GET /automations': list(automation()), 'POST /automations': automation(), 'GET /auth/verify': [500, {}] });
      expect(await open()).toMatchObject({
        items: [{ id: MINE }],
        canWrite: false,
        canPause: true,
        readOnlyBecause: expect.stringContaining('could not check'),
      });
      await expect(create()).rejects.toMatchObject({ message: 'Zernio did not answer. Try again.' });
      expect(writes()).toEqual([]);
      zernio({ 'GET /automations': list() });
      expect((await open()).canWrite).toBe(true);
    });
  });
});

describe('createUserRule', () => {
  const create = (overrides: Partial<{ requestId: string; active: boolean; draft: RuleDraft }> = {}) =>
    createUserRule({ caller, input: { requestId: REQUEST_ID, active: false, draft, ...overrides } });

  it('makes a rule whose only step is the alert, paused unless the person turned it on', async () => {
    zernio({ 'POST /automations': automation() });
    await create();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({
      name: 'Spend watch',
      trigger: { type: 'schedule', every: '1h' },
      conditions: { all: draft.conditions },
      alert: { confirmChecks: 2 },
      steps: [{ type: 'notify.send' }],
      status: 'paused',
      subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }] },
    });
    await create({
      active: true,
      draft: { ...draft, level: 'ad', filters: [{ field: 'campaign_name', op: 'contains', value: 'Brand' }], match: 'any' },
    });
    expect(sent[1].body).toMatchObject({
      status: 'active',
      conditions: { any: draft.conditions },
      subjects: { filters: [{ field: 'campaign_name', op: 'contains', value: 'Brand' }] },
    });
  });

  it("keeps a rule made on the Rules page a person's rule: no id goes to Madison's own rules, so the sweep reads its alerts", async () => {
    // Rules from words and accepted starter rules are saved through this same call.
    zernio({ 'POST /automations': automation(), 'GET /automations': list(automation()) });
    await create({ active: true });
    expect(h.addOwnRuleId).not.toHaveBeenCalled();
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(page.items.map(({ id }) => id)).toEqual([MINE]);
    expect(page.own).toEqual([]);
  });

  it('has no place for a step in the request', () => {
    const input = { requestId: REQUEST_ID, active: true, draft };
    expect(createRuleSchema.safeParse(input).success).toBe(true);
    expect(createRuleSchema.safeParse({ ...input, steps: [{ type: 'ads.pause' }] }).success).toBe(false);
    expect(createRuleSchema.safeParse({ ...input, draft: { ...draft, steps: [{ type: 'ads.pause' }] } }).success).toBe(false);
    expect(updateRuleSchema.safeParse({ version: 'v1', draft: { ...draft, steps: [] } }).success).toBe(false);
  });

  it('sends the same key for the same save, and another one after a change', async () => {
    zernio({ 'POST /automations': automation() });
    await create();
    await create();
    await create({ draft: { ...draft, name: 'Other' } });
    const keys = sent.map(({ headers }) => headers['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("gives Zernio's reason with the field it is about", async () => {
    zernio({
      'POST /automations': [
        400,
        {
          error: {
            code: 'invalid_field_value',
            message: 'Invalid',
            param: 'name',
            issues: [{ path: 'conditions.all[0].window', code: 'not_supported', message: 'Reach has no hourly window' }],
          },
        },
      ],
    });
    await expect(create()).rejects.toMatchObject({ status: 400, param: 'conditions.all[0].window', message: 'Reach has no hourly window' });
  });

  it('gives every problem Zernio names, once each, with the field of the first', async () => {
    const issue = (path: string, message: string) => ({ path, code: 'invalid', message });
    zernio({
      'POST /automations': [
        400,
        {
          error: {
            code: 'invalid_field_value',
            message: 'Invalid',
            issues: [
              issue('trigger.times[0].at', 'Use HH:MM.'),
              issue('subjects.filters[0].field', 'Ads have no goal.'),
              issue('subjects.filters[1].field', 'Ads have no goal.'),
            ],
          },
        },
      ],
    });
    await expect(create()).rejects.toMatchObject({ status: 400, param: 'trigger.times[0].at', message: 'Use HH:MM. Ads have no goal.' });
  });

  it('says to look at the list first when Zernio gives no clear answer', async () => {
    zernio({ 'POST /automations': [503, { error: { code: 'temporarily_unavailable', message: 'x' } }] });
    await expect(create()).rejects.toMatchObject({ status: 502, message: expect.stringContaining('Look at the list') });
  });

  it('sends nothing to an account Madison does not watch', async () => {
    zernio({ 'POST /automations': automation() });
    await expect(create({ draft: { ...draft, customerId: 'other' } })).rejects.toMatchObject({ status: 400, param: 'customerId' });
    expect(sent).toEqual([]);
  });
});

describe('updateUserRule', () => {
  const update = (ruleId = MINE) => updateUserRule({ caller, ruleId, input: { version: 'v1', draft: { ...draft, name: 'New name' } } });

  it("saves over the version the person opened, and leaves the rule's steps and limits to Zernio", async () => {
    zernio({ [`GET /automations/${MINE}`]: automation(), [`PATCH /automations/${MINE}`]: automation({ name: 'New name', version: 'v2' }) });
    expect(await update()).toMatchObject({ name: 'New name', version: 'v2' });
    const [patch] = writes();
    expect(patch.headers['If-Match']).toBe('v1');
    expect(Object.keys(patch.body as object).sort()).toEqual(['alert', 'conditions', 'name', 'subjects', 'trigger']);
  });

  it('sends grouped conditions back as Zernio has them, groups, order, ranks and comparisons and all', async () => {
    const conditions = {
      any: [
        {
          all: [
            { metric: 'cpc', window: 'last_complete_hour', op: '>', value: 1.6, compareTo: 'usual' },
            { metric: 'spend', window: 'today', op: 'top', value: 3 },
          ],
        },
        { metric: 'ctr', window: '14_to_8_days_ago', op: '<', value: 0.8, compareTo: 'last_7d' },
        { metric: 'impressions', window: 'last_7d', op: '>=', value: 50, of: 'usual' },
      ],
    };
    zernio({
      [`GET /automations/${MINE}`]: automation({ conditions }),
      [`PATCH /automations/${MINE}`]: automation({ conditions, version: 'v2' }),
    });
    const loaded = toUserRule({ automation: automationSchema.parse(automation({ conditions })), account: google });
    expect(loaded.draft?.match).toBe('any');
    await updateUserRule({ caller, ruleId: MINE, input: updateRuleSchema.parse({ version: 'v1', draft: loaded.draft }) });
    expect((writes()[0].body as { conditions: unknown }).conditions).toEqual(conditions);
  });

  it('says so when someone saved the rule in the meantime', async () => {
    zernio({
      [`GET /automations/${MINE}`]: automation(),
      [`PATCH /automations/${MINE}`]: [409, { error: { code: 'automation_stale', message: 'stale' } }],
    });
    await expect(update()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('try again') });
  });

  it.each([
    ['a rule that can change ads', MINE, changesAds],
    ['a rule with settings the form does not have', MINE, automation({ subjects: { ...automation().subjects, groups: [{ name: 'g' }] } })],
    [
      'a rule with a condition the form does not hold',
      MINE,
      automation({ conditions: { all: [{ ...draft.conditions[0], model: 'linear' }] } }),
    ],
    [
      'a rule of another ad account',
      MINE,
      automation({ subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] } }),
    ],
  ])('refuses %s and writes nothing', async (_name, ruleId, current) => {
    zernio({ [`GET /automations/${ruleId}`]: current, [`PATCH /automations/${ruleId}`]: current });
    await expect(update(ruleId)).rejects.toThrow();
    expect(writes()).toEqual([]);
  });
});

describe('while Madison does not know its own rules of the ad account', () => {
  it.each([
    ['an edit', () => updateUserRule({ caller, ruleId: OWN, input: { version: 'v1', draft: { ...draft, name: 'New name' } } })],
    ['a delete', () => deleteUserRule({ caller, ruleId: OWN, customerId: google.customerId })],
    ['a pause', () => setUserRuleStatus({ caller, ruleId: OWN, input: { customerId: google.customerId, active: false } })],
    ['turning on', () => setUserRuleStatus({ caller, ruleId: OWN, input: { customerId: google.customerId, active: true, version: 'v1' } })],
  ])('%s is refused, and nothing is sent to the rule', async (_name, change) => {
    h.findOwnRuleIds.mockResolvedValue(null);
    zernio({ [`GET /automations/${OWN}`]: automation({ id: OWN }) });
    await expect(change()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('has not taken the rules') });
    expect(sent).toEqual([]);
  });
});

describe('setUserRuleStatus', () => {
  const set = (active: boolean, ruleId = MINE) => setUserRuleStatus({ caller, ruleId, input: { customerId: google.customerId, active } });

  it('turns a monitoring rule on and pauses it', async () => {
    zernio({
      [`GET /automations/${MINE}`]: automation(),
      [`PATCH /automations/${MINE}`]: automation({ status: 'active' }),
      [`POST /automations/${MINE}/pause`]: automation(),
    });
    expect((await set(true)).active).toBe(true);
    expect((await set(false)).active).toBe(false);
    expect(writes().map(({ path }) => path)).toEqual([`PATCH /automations/${MINE}`, `POST /automations/${MINE}/pause`]);
    // With the version that was checked: a step added in between makes Zernio refuse.
    expect(writes()[0]).toMatchObject({ body: { status: 'active' }, headers: { 'If-Match': 'v1' } });
  });

  it('never turns on a rule that can change ads, and can pause it', async () => {
    zernio({
      [`GET /automations/${MINE}`]: changesAds,
      [`PATCH /automations/${MINE}`]: changesAds,
      [`POST /automations/${MINE}/pause`]: changesAds,
    });
    await expect(set(true)).rejects.toMatchObject({ status: 409 });
    expect(writes()).toEqual([]);
    await set(false);
    expect(writes()).toHaveLength(1);
  });

  it('pauses and turns on a rule the form cannot show, and sends nothing but its status', async () => {
    const odd = automation({ conditions: { all: [{ metric: 'result:sales', window: 'last_7d', op: '>', value: 5, model: 'linear' }] } });
    zernio({
      [`GET /automations/${MINE}`]: odd,
      [`PATCH /automations/${MINE}`]: { ...odd, status: 'active' },
      [`POST /automations/${MINE}/pause`]: odd,
    });
    expect((await set(true)).draft).toBeNull();
    await set(false);
    expect(writes().map(({ body }) => body)).toEqual([{ status: 'active' }, undefined]);
  });
});

describe('setUserRuleFollow', () => {
  const follow = (follows: boolean, ruleId = MINE, customerId = google.customerId) =>
    setUserRuleFollow({ caller, ruleId, input: { customerId, follows } });

  it("stores the switch in Madison's database only, and says how many open findings closed", async () => {
    zernio({ [`GET /automations/${MINE}`]: automation() });
    h.setRuleFollow.mockResolvedValueOnce(['f1', 'f2']);
    expect(await follow(false)).toEqual({ ruleId: MINE, customerId: google.customerId, follows: false, closed: 2 });
    expect(await follow(true)).toEqual({ ruleId: MINE, customerId: google.customerId, follows: true, closed: 0 });
    expect(h.setRuleFollow.mock.calls.map(([, args]) => args)).toEqual([
      expect.objectContaining({
        workspaceId: google.workspaceId,
        customerId: google.customerId,
        ruleId: MINE,
        follows: false,
        actor: caller.email,
      }),
      expect.objectContaining({ follows: true }),
    ]);
    // Zernio is only read: the rule there stays as it is.
    expect(writes()).toEqual([]);
  });

  it("refuses one of Madison's own rules, a rule on another account, an account Madison does not watch, and a rule no longer in Zernio", async () => {
    zernio({
      [`GET /automations/${OWN}`]: automation({ id: OWN }),
      [`GET /automations/${'d'.repeat(24)}`]: automation({
        id: 'd'.repeat(24),
        subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] },
      }),
    });
    await expect(follow(false, OWN)).rejects.toMatchObject({ status: 409 });
    await expect(follow(false, 'd'.repeat(24))).rejects.toMatchObject({ status: 404 });
    await expect(follow(false, MINE, 'unwatched')).rejects.toMatchObject({ status: 400 });
    await expect(follow(false, 'e'.repeat(24))).rejects.toMatchObject({ status: 404 });
    expect(h.setRuleFollow).not.toHaveBeenCalled();
  });

  it('says what to do on a database without the migration', async () => {
    zernio({ [`GET /automations/${MINE}`]: automation() });
    h.setRuleFollow.mockRejectedValue(new Error('Failed query', { cause: Object.assign(new Error('no table'), { code: '42P01' }) }));
    await expect(follow(false)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('0013_rule-follows') });
  });
});

describe('readRuleOptions', () => {
  it('offers per account only what the catalogue lets a rule hold, and no change Zernio cannot replay', async () => {
    const both = ['facebook', 'google'];
    zernio({
      'GET /automations/catalog': {
        schema: {},
        triggers: [
          { kind: 'comment', type: 'comment.keyword' },
          { kind: 'ad_rule', type: 'schedule', every: ['15m', '1h'] },
        ],
        subjects: [
          {
            each: 'campaign',
            platforms: both,
            metrics: [
              { metric: 'spend', platforms: both },
              { metric: 'search_impression_share', platforms: ['google'] },
              { metric: 'result:<key>', platforms: both },
            ],
            steps: [
              { type: 'ads.set_target', platforms: ['google'] },
              { type: 'ads.duplicate', platforms: both },
              { type: 'ads.pause', platforms: both },
              { type: 'notify.send', platforms: both },
            ],
          },
          {
            each: 'keyword',
            platforms: ['google'],
            compareTo: ['campaign'],
            metrics: [{ metric: 'spend', platforms: ['google'] }],
            steps: [
              { type: 'ads.pause', platforms: ['google'] },
              { type: 'notify.send', platforms: ['google'] },
            ],
          },
          { each: 'silent', platforms: both, metrics: [], steps: [{ type: 'ads.pause', platforms: both }] },
        ],
        conditions: {
          operators: ['>', 'top', 'between'],
          windows: ['today', '<from>_to_<to>_days_ago'],
          hourlyWindows: { windows: ['last_3h'], each: ['campaign'], platforms: ['google'] },
          compareTo: ['previous_period', 'usual', 'campaign', '<window>'],
        },
        filters: {
          text: { fields: ['name', 'campaign_name', 'goal'], operators: ['contains', 'not_contains', 'matches'] },
          byLevel: { campaign: ['name', 'campaign_id', 'goal'], keyword: ['campaign_name', 'match_type'] },
        },
      },
    });
    const shared = { every: ['15m', '1h'], filterOps: ['contains', 'not_contains'] };
    expect(await readRuleOptions({ workspaceId: google.workspaceId })).toEqual({
      accounts: [
        {
          customerId: google.customerId,
          platform: 'google',
          options: {
            ...shared,
            levels: [
              {
                level: 'campaign',
                metrics: ['spend', 'search_impression_share'],
                windows: ['today', 'last_3h'],
                changes: ['ads.pause', 'ads.set_target'],
                filterFields: ['name', 'goal'],
                compareTo: ['usual', 'previous_period'],
                operators: ['>', 'top'],
                customWindows: true,
                compareWindows: true,
              },
              {
                level: 'keyword',
                metrics: ['spend'],
                windows: ['today'],
                changes: [],
                filterFields: ['campaign_name'],
                compareTo: ['campaign'],
                // Keywords are not ranked, and compare only with their campaign.
                operators: ['>'],
                customWindows: true,
                compareWindows: false,
              },
            ],
          },
        },
        {
          customerId: meta.customerId,
          platform: 'meta',
          options: {
            ...shared,
            levels: [
              {
                level: 'campaign',
                metrics: ['spend'],
                windows: ['today'],
                changes: ['ads.pause'],
                filterFields: ['name', 'goal'],
                compareTo: ['usual', 'previous_period'],
                operators: ['>', 'top'],
                customWindows: true,
                compareWindows: true,
              },
            ],
          },
        },
      ],
    });
  });
});

describe('a rule that changes ads', () => {
  const rulePath = `/automations/${MINE}`;
  const create = (input: RuleDraft) => createUserRule({ caller, input: { requestId: REQUEST_ID, active: false, draft: input } });

  it('is made paused, asks the owner of the key first, and has its limits', async () => {
    zernio({ 'GET /auth/verify': OWNER, 'POST /automations': asksFirst() });
    expect(await create(acting)).toMatchObject({
      active: false,
      monitoring: false,
      approval: 'ask',
      approvers: ['owner@example.com'],
      draft: acting,
    });
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toMatchObject({
      status: 'paused',
      limits: { cooldown: '1d', maxChangesPerDay: 3 },
      steps: [
        { type: 'approval.request', to: ['owner@example.com'], expiresIn: '1d' },
        { type: 'ads.change_budget', by: '+20%', max: 80 },
        { type: 'notify.send' },
      ],
    });
  });

  it('is made paused also when the caller of the service says active', async () => {
    zernio({ 'POST /automations': actsAlone() });
    await createUserRule({
      caller,
      input: { requestId: REQUEST_ID, active: true, draft: { ...acting, change: { ...change, approval: 'automatic' } } },
    });
    expect(writes()[0].body).toMatchObject({ status: 'paused', steps: [{ type: 'ads.change_budget' }, { type: 'notify.send' }] });
  });

  it('is not made when nobody could approve its changes', async () => {
    zernio({ 'GET /auth/verify': { ...OWNER, user: { email: null } }, 'POST /automations': asksFirst() });
    await expect(create(acting)).rejects.toMatchObject({ status: 409 });
    expect(writes()).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['the cooldown', { ...change, cooldown: undefined }],
    ['the changes a day', { ...change, maxChangesPerDay: undefined }],
    ['the amount it stops at', { ...change, step: { ...change.step, limit: undefined } }],
    ['the choice to ask or not', { ...change, approval: undefined }],
  ])('is refused without %s', (_name, incomplete) => {
    expect(ruleDraftSchema.safeParse(acting).success).toBe(true);
    expect(ruleDraftSchema.safeParse({ ...acting, change: incomplete }).success).toBe(false);
  });

  it('is refused with a change the page does not offer, a wait under its schedule, or a decrease above 90%', () => {
    const refuses = (edit: Record<string, unknown>) =>
      expect(ruleDraftSchema.safeParse({ ...acting, change: { ...change, ...edit } }).success).toBe(false);
    refuses({ step: { type: 'ads.reallocate_budget' } });
    refuses({ step: { type: 'ads.pause', extra: 1 } });
    refuses({ cooldown: '30m' });
    expect(ruleDraftSchema.safeParse({ ...acting, every: '7d' }).success).toBe(false);
    expect(ruleDraftSchema.safeParse({ ...acting, level: 'keyword' }).success).toBe(false);
    refuses({ step: { ...change.step, direction: 'decrease', percent: 95 } });
  });

  // Zernio counts the objects that changed in 24 hours. An object that may change again within the day would not count twice.
  it.each([
    ['12h', false],
    ['23h', false],
    ['24h', true],
    ['1d', true],
    ['3d', true],
  ])('with a wait of %s: accepted is %s, so that the changes a day are a limit of changes', (cooldown, accepted) => {
    expect(ruleDraftSchema.safeParse({ ...acting, change: { ...change, cooldown } }).success).toBe(accepted);
  });

  it('is refused when it starts on, or when the automatic choice was not confirmed', () => {
    const automatic = { ...acting, change: { ...change, approval: 'automatic' } };
    const creates = (input: Record<string, unknown>) =>
      createRuleSchema.safeParse({ requestId: REQUEST_ID, active: false, draft: acting, ...input }).success;
    expect(creates({})).toBe(true);
    expect(creates({ active: true })).toBe(false);
    expect(creates({ draft: automatic })).toBe(false);
    expect(creates({ draft: automatic, automaticConfirmed: true })).toBe(true);
    expect(updateRuleSchema.safeParse({ version: 'v1', draft: automatic }).success).toBe(false);
    expect(updateRuleSchema.safeParse({ version: 'v1', draft: automatic, automaticConfirmed: true }).success).toBe(true);
  });

  it.each<[string, RuleChange['step'], Record<string, unknown>]>([
    ['a pause', { type: 'ads.pause' }, { type: 'ads.pause' }],
    [
      'a lower budget',
      { type: 'ads.change_budget', direction: 'decrease', percent: 10, limit: 5 },
      { type: 'ads.change_budget', by: '-10%', min: 5 },
    ],
    ['an exact budget', { type: 'ads.set_budget', amount: 50 }, { type: 'ads.set_budget', amount: 50 }],
    [
      'a target',
      { type: 'ads.change_target', target: 'roas', direction: 'increase', percent: 5, limit: 4 },
      { type: 'ads.change_target', target: 'roas', by: '+5%', max: 4 },
    ],
    ['an exact bid', { type: 'ads.set_bid', amount: 2 }, { type: 'ads.set_bid', amount: 2 }],
  ])('writes %s as Zernio does, and reads it back', async (_name, step, written) => {
    const automatic = { ...acting, change: { ...change, step, approval: 'automatic' as const } };
    zernio({ 'POST /automations': actsAlone({ steps: [{ id: 'x', ...written }, NOTIFY] }) });
    expect((await create(automatic)).draft).toEqual(automatic);
    expect(writes()[0].body).toMatchObject({ steps: [written, { type: 'notify.send' }] });
  });

  it("writes a set time, text filters, a comparison with the usual, a turn-on and a limit for each one in Zernio's shapes, and reads them back", async () => {
    const full: RuleDraft = {
      ...acting,
      every: null,
      times: [{ days: ['mon', 'fri'], at: '06:30' }],
      filters: [
        { field: 'name', op: 'contains', value: 'Brand' },
        { field: 'goal', op: 'not_equals', value: 'LEADS' },
      ],
      conditions: [
        { metric: 'spend', window: 'today', op: '>=', value: 1.6, compareTo: 'usual' },
        { metric: 'clicks', window: 'today', op: '>', value: 20 },
      ],
      change: { ...change, step: { type: 'ads.activate' }, maxChangesPerObject: 1 },
    };
    const written = {
      trigger: { type: 'schedule', times: [{ days: ['mon', 'fri'], at: '06:30' }] },
      subjects: {
        each: 'campaign',
        adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }],
        filters: full.filters,
      },
      conditions: { all: full.conditions },
      limits: { cooldown: '1d', maxChangesPerDay: 3, maxChangesPerObject: 1 },
    };
    zernio({
      'GET /auth/verify': OWNER,
      'POST /automations': asksFirst({
        ...written,
        timezone: 'Europe/Madrid',
        steps: [APPROVAL, { id: 'on', type: 'ads.activate' }, NOTIFY],
      }),
    });
    expect((await create(full)).draft).toEqual(full);
    expect(writes()[0].body).toMatchObject({
      ...written,
      status: 'paused',
      steps: [{ type: 'approval.request' }, { type: 'ads.activate' }, { type: 'notify.send' }],
    });
  });

  it('refuses a draft with both a time between checks and a set time, or with neither', () => {
    const at = [{ days: ['mon'], at: '06:00' }];
    expect(ruleDraftSchema.safeParse({ ...draft, times: at }).success).toBe(false);
    expect(ruleDraftSchema.safeParse({ ...draft, every: null }).success).toBe(false);
    expect(ruleDraftSchema.safeParse({ ...draft, every: null, times: at }).success).toBe(true);
    expect(ruleDraftSchema.safeParse({ ...draft, every: null, times: [{ days: ['mon'], at: '24:00' }] }).success).toBe(false);
  });

  it('has no draft when the page cannot show all of it', async () => {
    const named = (name: string, overrides: Record<string, unknown>) => asksFirst({ id: name, name, ...overrides });
    zernio({
      'GET /automations': list(
        named('a', { limits: { cooldown: '1d' } }),
        named('b', { limits: { cooldown: '1d', maxChangesPerDay: 3, maxChangesPerSubject: 1 } }),
        named('c', { steps: [APPROVAL, { type: 'ads.duplicate' }] }),
        named('d', { steps: [RAISE, { type: 'ads.pause' }] }),
        named('e', { steps: [{ ...RAISE, min: 1, note: 'x' }] }),
        named('keyword', { subjects: { ...asksFirst().subjects, each: 'keyword' } }),
        named('f', {}),
        named('g', { subjects: { ...asksFirst().subjects, filters: [{ field: 'budget_level', op: 'equals', value: 'campaign' }] } }),
      ),
    });
    const { items } = await listUserRules({ workspaceId: google.workspaceId });
    expect(items.map(({ name, draft: shown }) => [name, shown !== null])).toEqual([
      ['a', false],
      ['b', false],
      ['c', false],
      ['d', false],
      ['e', false],
      ['f', true],
      ['g', false],
      ['keyword', false],
    ]);
  });

  describe('an edit', () => {
    const update = (input: RuleDraft) => updateUserRule({ caller, ruleId: MINE, input: { version: 'v1', draft: input } });

    it('pauses the rule, and keeps who approves and who is told', async () => {
      const others = { ...APPROVAL, to: ['someone@example.com'], expiresIn: '6h' };
      zernio({ [`GET ${rulePath}`]: asksFirst({ status: 'active', steps: [others, RAISE, NOTIFY] }), [`PATCH ${rulePath}`]: asksFirst() });
      await update({ ...acting, change: { ...change, step: { type: 'ads.pause' } } });
      expect(writes()).toHaveLength(1);
      expect(writes()[0]).toMatchObject({
        headers: { 'If-Match': 'v1' },
        body: { status: 'paused', steps: [others, { type: 'ads.pause' }, NOTIFY] },
      });
    });

    it('from automatic to asking first names the owner of the key', async () => {
      zernio({ 'GET /auth/verify': OWNER, [`GET ${rulePath}`]: actsAlone(), [`PATCH ${rulePath}`]: asksFirst() });
      await update(acting);
      expect(writes()[0].body).toMatchObject({
        steps: [{ type: 'approval.request', to: ['owner@example.com'] }, { type: 'ads.change_budget' }, NOTIFY],
      });
    });

    it('never makes a monitoring rule change ads, nor the other way', async () => {
      zernio({ 'GET /auth/verify': OWNER, [`GET ${rulePath}`]: automation(), [`PATCH ${rulePath}`]: automation() });
      await expect(update(acting)).rejects.toMatchObject({ status: 409 });
      zernio({ [`GET ${rulePath}`]: asksFirst(), [`PATCH ${rulePath}`]: asksFirst() });
      await expect(update(draft)).rejects.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
    });
  });

  describe('turning it on', () => {
    const turnOn = (version?: string) =>
      setUserRuleStatus({ caller, ruleId: MINE, input: { customerId: google.customerId, active: true, version } });

    it('takes the version the person looked at', async () => {
      zernio({ [`GET ${rulePath}`]: asksFirst(), [`PATCH ${rulePath}`]: asksFirst({ status: 'active' }) });
      await expect(turnOn()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Look at it again') });
      await expect(turnOn('v0')).rejects.toMatchObject({ status: 409 });
      expect(writes()).toEqual([]);
      expect((await turnOn('v1')).active).toBe(true);
      expect(writes()).toEqual([
        expect.objectContaining({ body: { status: 'active' }, headers: expect.objectContaining({ 'If-Match': 'v1' }) }),
      ]);
    });

    it('is in the log with the person, also when Zernio gives no answer', async () => {
      const log = vi.spyOn(logger, 'info');
      zernio({ [`GET ${rulePath}`]: asksFirst(), [`PATCH ${rulePath}`]: [503, {}] });
      await expect(turnOn('v1')).rejects.toMatchObject({ status: 502 });
      expect(log).toHaveBeenCalledWith(expect.any(String), {
        action: 'turn on',
        customerId: google.customerId,
        ruleId: MINE,
        approval: 'ask',
        by: caller.email,
      });
      log.mockRestore();
    });

    it.each([
      ['7d', false],
      ['25h', false],
      ['24h', true],
      ['1h', true],
    ])('with %s to approve a change: accepted is %s, because a later approval is over the changes a day', async (expiresIn, accepted) => {
      const steps = [{ ...APPROVAL, expiresIn }, RAISE, NOTIFY];
      zernio({ [`GET ${rulePath}`]: asksFirst({ steps }), [`PATCH ${rulePath}`]: asksFirst({ steps, status: 'active' }) });
      await turnOn('v1').then(
        () => expect(accepted).toBe(true),
        (error) => expect([error.status, accepted]).toEqual([409, false]),
      );
      expect(writes()).toHaveLength(accepted ? 1 : 0);
    });

    it.each([[{ cooldown: '1d' }], [{ cooldown: '1h', maxChangesPerDay: 1 }]])(
      'is refused for a rule whose changes a day have no limit: %j',
      async (limits) => {
        zernio({ [`GET ${rulePath}`]: asksFirst({ limits }), [`PATCH ${rulePath}`]: asksFirst() });
        await expect(turnOn('v1')).rejects.toMatchObject({ status: 409 });
        expect(writes()).toEqual([]);
      },
    );
  });

  describe('its review', () => {
    const review = () => reviewUserRule({ caller, ruleId: MINE, customerId: google.customerId });
    const preview = {
      evaluated: 3,
      matched: 1,
      subjects: [
        { subject: { id: '1', name: 'Brand' }, matched: true },
        { subject: { id: '2', name: 'Other' }, matched: false },
      ],
    };
    const action = (overrides: Record<string, unknown>) => ({
      subject: { id: '1', name: 'Brand' },
      type: 'ads.set_budget',
      budget: { from: 10, to: 12 },
      ...overrides,
    });
    const replay = {
      from: '2026-11-14',
      to: '2026-12-13',
      currency: 'EUR',
      notes: [{ code: 'budget_assumed', message: 'Budgets have no history' }],
      days: [
        { date: '2026-12-01', actions: [action({}), action({ type: 'notify.send', budget: undefined })] },
        { date: '2026-12-02', actions: [action({ budget: { from: 12, to: 14 } }), action({ skipped: 'at_limit' })] },
      ],
    };

    it('shows what the saved rule would do, and only asks Zernio to preview and to replay', async () => {
      // A review changes nothing: a suspended workspace has it too.
      h.active.mockRejectedValue(new Error('suspended'));
      zernio({ [`GET ${rulePath}`]: asksFirst(), 'POST /automations/previews': preview, 'POST /automations/backtests': replay });
      const { rule, now, past } = await review();
      expect(rule).toMatchObject({ id: MINE, version: 'v1' });
      expect(now).toEqual({ evaluated: 3, matched: 1, names: ['Brand'] });
      expect(past).toEqual({
        from: '2026-11-14',
        to: '2026-12-13',
        currency: 'EUR',
        total: 2,
        unknown: 0,
        blind: false,
        notes: ['Budgets have no history'],
        changes: [
          { date: '2026-12-02', name: 'Brand', type: 'ads.set_budget', from: 12, to: 14 },
          { date: '2026-12-01', name: 'Brand', type: 'ads.set_budget', from: 10, to: 12 },
        ],
      });
      expect(
        writes()
          .map(({ path }) => path)
          .sort(),
      ).toEqual(['POST /automations/backtests', 'POST /automations/previews']);
      for (const { body } of writes())
        expect(body).toMatchObject({ status: 'paused', steps: [APPROVAL, RAISE, NOTIFY], limits: { cooldown: '1d', maxChangesPerDay: 3 } });
    });

    it('counts the changes that the replay could not work out, and not the ones that would change nothing', async () => {
      const skipped = ['budget_unknown', 'budget_unknown', 'at_limit', 'already_at_amount'].map((reason) =>
        action({ budget: undefined, skipped: reason }),
      );
      zernio({
        [`GET ${rulePath}`]: asksFirst(),
        'POST /automations/previews': preview,
        'POST /automations/backtests': { ...replay, days: [{ date: '2026-12-01', actions: skipped }] },
      });
      expect((await review()).past).toMatchObject({ total: 0, unknown: 2 });
    });

    it.each<[string, Record<string, unknown>, unknown[], boolean]>([
      ['an hourly window', { metric: 'spend', window: 'last_3h' }, [], true],
      ['the hours of today', { metric: 'spend', window: 'today_so_far' }, [], true],
      [
        'a metric that Zernio reads live',
        { metric: 'search_impression_share', window: 'last_3d' },
        [{ code: 'google_metrics_not_replayed', message: 'never match' }],
        true,
      ],
      ['whole days', { metric: 'spend', window: 'last_month' }, [{ code: 'today_whole_day', message: 'whole day' }], false],
      ['days that a person chose', { metric: 'spend', window: '8_to_2_days_ago' }, [], false],
    ])('knows if the replay can see the conditions: %s', async (_name, condition, notes, blind) => {
      zernio({
        [`GET ${rulePath}`]: asksFirst({ conditions: { all: [draft.conditions[0], { ...condition, op: '>', value: 1 }] } }),
        'POST /automations/previews': preview,
        'POST /automations/backtests': { ...replay, days: [], notes },
      });
      expect((await review()).past).toMatchObject({ total: 0, blind });
    });

    it('fails as a whole when one of the two fails, and does not say that something may have changed', async () => {
      zernio({ [`GET ${rulePath}`]: asksFirst(), 'POST /automations/previews': preview, 'POST /automations/backtests': [503, {}] });
      await expect(review()).rejects.toMatchObject({ status: 502, message: 'Zernio did not answer. Try again.' });
    });
  });

  describe('the one switch', () => {
    const named = (id: string, rule: Record<string, unknown>) => ({ ...rule, id, name: id, status: 'active' });
    const stop = () => stopAutomaticRules({ caller });

    it('pauses every active rule that changes ads without asking, and no other', async () => {
      const elsewhere = { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] };
      const otherConnection = { each: 'campaign', adAccounts: [{ accountId: 'other', adAccountId: google.customerId }] };
      zernio({
        'GET /automations': list(
          named('alone', actsAlone()),
          named('asks', asksFirst()),
          named('alerts', automation()),
          { ...actsAlone(), id: 'paused' },
          named('elsewhere', actsAlone({ subjects: elsewhere })),
          named('unknown', automation({ steps: [{ type: 'ads.something_new' }] })),
          named('connection', actsAlone({ subjects: otherConnection })),
        ),
        ...Object.fromEntries(['alone', 'unknown', 'connection'].map((id) => [`POST /automations/${id}/pause`, actsAlone()])),
      });
      expect(await stop()).toEqual({ stopped: ['alone', 'unknown', 'connection'], failed: [], unsure: null });
      expect(writes().map(({ path }) => path)).toEqual([
        'POST /automations/alone/pause',
        'POST /automations/unknown/pause',
        'POST /automations/connection/pause',
      ]);
    });

    /** Whether the Rules page has the button. */
    const offersStop = async () => (await listUserRules({ workspaceId: google.workspaceId })).stopNeeded;

    it('is offered only with a rule that changes ads without asking, also on an ad account that is switched off', async () => {
      zernio({ 'GET /automations': list(named('asks', asksFirst()), named('alerts', automation()), { ...actsAlone(), id: 'paused' }) });
      expect(await offersStop()).toBe(false);
      zernio({ 'GET /automations': list(named('alone', actsAlone())) });
      expect(await offersStop()).toBe(true);
      const account: { enabled: boolean } = google;
      account.enabled = false;
      try {
        const page = await listUserRules({ workspaceId: google.workspaceId });
        expect([page.items, page.stopNeeded]).toEqual([[], true]);
        // Nothing says that no rule is on there.
        zernio({ 'GET /automations': list(), [healthOf(google)]: [404, { error: { code: 'resource_not_found', message: 'Not found' } }] });
        expect(await listUserRules({ workspaceId: google.workspaceId })).toMatchObject({ stopNeeded: true, notReached: null });
      } finally {
        account.enabled = true;
      }
    });

    const gone = [404, { error: { code: 'resource_not_found', message: 'Not found' } }];
    const healthOf = (account: { socialAccountId: string }) => `GET /accounts/${account.socialAccountId}/health`;

    it('does not say that nothing was on when Madison cannot reach the ad accounts in Zernio', async () => {
      zernio({ 'GET /automations': list(), [healthOf(google)]: gone, [healthOf(meta)]: gone });
      expect(await stop()).toEqual({
        stopped: [],
        failed: [],
        unsure: `Madison cannot reach the Google Ads account ${google.customerId} and Meta Ads account ${meta.customerId} in Zernio. Rules that are on there go on. Check Zernio in Settings.`,
      });
      const page = await listUserRules({ workspaceId: google.workspaceId });
      expect(page).toMatchObject({ items: [], canWrite: true, readOnlyBecause: expect.stringContaining('Rules that are on there go on') });
      expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 0, automatic: 0, complete: false });
      expect(await offersStop()).toBe(true);
    });

    it.each([
      ['profiles', { key: { scope: 'profiles' } }, 'This Zernio key sees only some of your profiles. Rules of the others can still be on.'],
      ['full', { key: { scope: 'full' } }, null],
      ['new', { key: { scope: 'new' } }, 'Madison could not check that it sees all your Zernio profiles.'],
      ['unsaid', { key: undefined }, 'Madison could not check that it sees all your Zernio profiles.'],
      // Zernio does not say the profiles of a login.
      ['login', { key: null }, null],
    ])('never says that all are off with a key that sees only some profiles: %s', async (key, said, unsure) => {
      vi.stubEnv('ZERNIO_RULES_API_KEY', `stop-${key}`);
      zernio({ 'GET /automations': list(named('a', actsAlone())), ...pausesOf('a'), 'GET /auth/verify': { ...verifiedKey(), ...said } });
      expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 1, automatic: 1, complete: unsure === null });
      expect(await offersStop()).toBe(true);
      expect(await stop()).toEqual({ stopped: ['a'], failed: [], unsure });
    });

    it('names no ad account that is only built into the code', async () => {
      const accounts: { socialAccountId: string }[] = [google, meta];
      const chosen = accounts.map(({ socialAccountId }) => socialAccountId);
      for (const account of accounts) account.socialAccountId = '0'.repeat(24);
      try {
        zernio({ 'GET /automations': list(), [healthOf(google)]: gone });
        expect(await stop()).toEqual({ stopped: [], failed: [], unsure: null });
        expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 0, automatic: 0, complete: true });
        expect(await offersStop()).toBe(false);
        expect(looks).toEqual([]);
      } finally {
        accounts.forEach((account, index) => (account.socialAccountId = chosen[index]!));
      }
    });

    it('stops what it reaches, and names what it stopped with the ad account that it does not reach', async () => {
      zernio({
        'GET /automations': list(named('alone', actsAlone())),
        'POST /automations/alone/pause': actsAlone(),
        [healthOf(meta)]: gone,
      });
      expect(await stop()).toEqual({
        stopped: ['alone'],
        failed: [],
        unsure: expect.stringMatching(/^Madison cannot reach the Meta Ads account/),
      });
      expect(writes()).toHaveLength(1);
    });

    it.each([403, 429, 503])('is not sure that all are off when Zernio answers %s for an ad account', async (status) => {
      const unsure = `Madison is not sure that all automatic rules are off: Zernio gave no clear answer about the Meta Ads account ${meta.customerId}.`;
      zernio({ 'GET /automations': list(named('asks', asksFirst())), [healthOf(meta)]: [status, {}] });
      expect(await stop()).toEqual({ stopped: [], failed: [], unsure });
      expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 1, automatic: 0, complete: false });
      expect(await offersStop()).toBe(true);
      zernio({
        'GET /automations': list(named('a', actsAlone()), named('b', actsAlone())),
        'POST /automations/a/pause': actsAlone(),
        'POST /automations/b/pause': actsAlone(),
        [healthOf(meta)]: [status, {}],
      });
      expect(await stop()).toEqual({ stopped: ['a', 'b'], failed: [], unsure });
    });

    it('says that the rules go on when Zernio does not answer or is not connected', async () => {
      zernio({ 'GET /automations': [503, {}] });
      await expect(stop()).rejects.toMatchObject({
        status: 502,
        message: 'Zernio did not answer. Try again. Rules that are on go on in Zernio.',
      });
      vi.stubEnv('ZERNIO_API_KEY', '');
      vi.stubEnv('ZERNIO_RULES_API_KEY', '');
      await expect(stop()).rejects.toMatchObject({
        status: 503,
        message: expect.stringMatching(/not connected.* Rules that are on go on in Zernio\.$/),
      });
    });

    it('counts the rules that are on: on the ad accounts, and the own ones on an account of before', async () => {
      const elsewhere = { each: 'campaign', adAccounts: [{ accountId: 'other', adAccountId: 'other' }] };
      h.findAllOwnRuleIds.mockResolvedValue(['old']);
      zernio({
        'GET /automations': list(
          named('alone', actsAlone()),
          named('alerts', automation()),
          { ...actsAlone(), id: 'paused' },
          named('old', automation({ subjects: elsewhere })),
          named('not-ours', actsAlone({ subjects: elsewhere })),
        ),
      });
      expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 3, automatic: 1, complete: true });
      expect(await offersStop()).toBe(true);
    });

    it('works while Madison does not know its own rules, goes on after a failure, and names what is still on', async () => {
      h.findOwnRuleIds.mockResolvedValue(null);
      zernio({
        'GET /automations': list(named('a', actsAlone()), named('b', actsAlone())),
        'POST /automations/a/pause': [503, {}],
        'POST /automations/b/pause': actsAlone(),
      });
      expect(await stop()).toEqual({ stopped: ['b'], failed: ['a'], unsure: null });
    });

    const pausesOf = (...ids: string[]) => Object.fromEntries(ids.map((id) => [`POST /automations/${id}/pause`, { id, status: 'paused' }]));
    const pageTo = (nextCursor: string, ...data: unknown[]) => ({ data, pagination: { nextCursor } });

    it('stops nine rules when one of ten cannot be read, and names that one', async () => {
      const ids = Array.from({ length: 9 }, (_, index) => `r${index}`);
      const odd = { ...named('odd', actsAlone()), subjects: undefined };
      zernio({ 'GET /automations': list(odd, ...ids.map((id) => named(id, actsAlone()))), ...pausesOf(...ids) });
      expect(await countRulesOn({ workspaceId: google.workspaceId })).toEqual({ on: 9, automatic: 9, complete: false });
      expect(await offersStop()).toBe(true);
      expect(await stop()).toEqual({ stopped: ids, failed: ['odd'], unsure: null });
    });

    it('stops a rule whose other fields cannot be read, and names only the rules that can be automatic', async () => {
      const other = { each: 'campaign', adAccounts: [{ accountId: 'other', adAccountId: 'other' }] };
      zernio({
        'GET /automations': list(
          { ...named('no-version', actsAlone()), version: undefined, name: undefined, lastCheckAt: 7 },
          { ...named('no-status', actsAlone()), status: undefined },
          { ...named('new-status', actsAlone()), status: 'running' },
          { ...named('draft', actsAlone()), status: 'draft' },
          { ...named('no-steps', actsAlone()), steps: undefined },
          { ...named('odd-step', actsAlone()), steps: [RAISE, { id: 'x' }] },
          { ...named('asks', asksFirst()), subjects: undefined },
          { ...named('alerts', automation()), subjects: undefined },
          { ...named('off', actsAlone()), status: 'paused', subjects: undefined },
          { ...named('elsewhere', actsAlone({ subjects: other })), steps: undefined },
          { ...named('no-id', actsAlone()), id: undefined },
          null,
          7,
        ),
        ...pausesOf('no-version', 'no-status', 'new-status'),
      });
      expect(await stop()).toEqual({
        stopped: ['no-version', 'no-status', 'new-status'],
        failed: ['no-steps', 'odd-step', 'no-id', '2 rules with no name'],
        unsure: null,
      });
    });

    it('stops 2,500 rules, a few at a time', async () => {
      const ids = Array.from({ length: 2_500 }, (_, index) => `r${index}`);
      const pages = Array.from({ length: 25 }, (_, page) => ids.slice(page * 100, page * 100 + 100).map((id) => named(id, actsAlone())));
      zernio({
        ...Object.fromEntries(
          pages.map((rules, page) => [
            page === 0 ? 'GET /automations' : `GET /automations?p${page}`,
            page === 24 ? list(...rules) : pageTo(`p${page + 1}`, ...rules),
          ]),
        ),
        ...pausesOf(...ids),
      });
      const answer = globalThis.fetch;
      let [under, most] = [0, 0];
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
        most = Math.max(most, ++under);
        await Promise.resolve();
        return answer(...call).finally(() => under--);
      });
      expect(await stop()).toEqual({ stopped: ids, failed: [], unsure: null });
      expect(most).toBeLessThanOrEqual(5);
    });

    it.each([
      ['a server error', [503, {}]],
      ['a refusal', [403, {}]],
      ['no page after it', { data: [], pagination: { nextCursor: 'two' } }],
      ['an answer that is no list', { data: 'no' }],
    ])('stops the rules of the pages before a failure, and says that there can be more: %s', async (_name, second) => {
      zernio({
        'GET /automations': pageTo('two', named('a', actsAlone()), named('b', actsAlone())),
        'GET /automations?two': second,
        ...pausesOf('a', 'b'),
      });
      expect(await stop()).toEqual({
        stopped: ['a', 'b'],
        failed: [],
        unsure: 'Madison could not read all rules in Zernio: rules that it did not read can still change your ads.',
      });
      zernio({ 'GET /automations': pageTo('two', named('a', actsAlone())), 'GET /automations?two': second });
      expect(await stop()).toMatchObject({ stopped: [], failed: ['a'], unsure: expect.stringContaining('could not read all rules') });
    });

    it('goes on with the rest at a second press', async () => {
      const [a, b] = [named('a', actsAlone()), named('b', actsAlone())];
      zernio({ 'GET /automations': list(a, b), ...pausesOf('a'), 'POST /automations/b/pause': [500, {}] });
      expect(await stop()).toEqual({ stopped: ['a'], failed: ['b'], unsure: null });
      sent.length = 0;
      zernio({ 'GET /automations': list({ ...a, status: 'paused' }, b), ...pausesOf('b') });
      expect(await stop()).toEqual({ stopped: ['b'], failed: [], unsure: null });
      expect(writes().map(({ path }) => path)).toEqual(['POST /automations/b/pause']);
    });

    /** Zernio keeps what is on: a pause turns a rule off, and `during` runs once, in the middle of the first pause. */
    function liveRules(rules: ReturnType<typeof named>[], during: (rules: Map<string, Record<string, unknown>>) => void) {
      const kept = new Map<string, Record<string, unknown>>(rules.map((rule) => [rule.id, rule]));
      zernio({});
      const answer = globalThis.fetch;
      let first = true;
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
        const { pathname } = new URL(String(call[0]));
        if (pathname.endsWith('/automations')) return Response.json(list(...kept.values()));
        const id = /automations\/([^/]+)\/pause$/.exec(pathname)?.[1];
        if (!id) return answer(...call);
        kept.set(id, { ...kept.get(id), status: 'paused' });
        if (first) during(kept);
        first = false;
        return Response.json({ id, status: 'paused' });
      });
      return kept;
    }
    const onNow = (kept: Map<string, Record<string, unknown>>) => [...kept.values()].filter(({ status }) => status === 'active');

    it('also stops a rule that a person turns on, or on again, while it runs', async () => {
      const late = { ...named('late', actsAlone()), status: 'paused' };
      const kept = liveRules([named('a', actsAlone()), named('b', actsAlone()), late], (rules) => {
        rules.set('late', { ...late, status: 'active' });
        rules.set('new', named('new', actsAlone()));
        rules.set('a', named('a', actsAlone()));
      });
      expect(await stop()).toEqual({ stopped: ['a', 'b', 'late', 'new'], failed: [], unsure: null });
      expect(onNow(kept)).toEqual([]);
    });

    it('names a rule that is on again and cannot be paused, and does not say that it is stopped', async () => {
      let pauses = 0;
      const [a, b] = [named('a', actsAlone()), named('b', actsAlone())];
      zernio({ 'GET /automations': list(a, b), ...pausesOf('b') });
      const answer = globalThis.fetch;
      let looks = 0;
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
        const url = String(call[0]);
        if (url.endsWith('/automations/a/pause'))
          return ++pauses === 1 ? Response.json({ status: 'paused' }) : Response.json({}, { status: 500 });
        if (url.includes('/automations?')) return Response.json(++looks === 1 ? list(a, b) : list(a, { ...b, status: 'paused' }));
        return answer(...call);
      });
      expect(await stop()).toEqual({ stopped: ['b'], failed: ['a'], unsure: null });
      expect(pauses).toBe(2);
    });

    it.each([
      ['Zernio does not answer', () => Response.json({}, { status: 503 })],
      [
        'Madison itself fails',
        () => {
          throw new Error('no database');
        },
      ],
    ])('is not sure that all are off when it cannot look again after the pauses: %s', async (_name, fails) => {
      zernio({ 'GET /automations': list(named('a', actsAlone())), ...pausesOf('a') });
      const answer = globalThis.fetch;
      let looks = 0;
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) =>
        String(call[0]).includes('/automations?') && ++looks > 1 ? fails() : answer(...call),
      );
      expect(await stop()).toEqual({
        stopped: ['a'],
        failed: [],
        unsure: 'Madison could not look again after the pauses: a rule that was turned on in that time can still change your ads.',
      });
    });

    it('is not sure that all are off when a rule is turned on again after each pause', async () => {
      zernio({ 'GET /automations': list(named('a', actsAlone())), ...pausesOf('a') });
      const answer = globalThis.fetch;
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
        paused.clear();
        return answer(...call);
      });
      expect(await stop()).toEqual({ stopped: [], failed: ['a'], unsure: null });
      expect(writes()).toHaveLength(3);
    });

    it('writes one line in the audit log: who stopped the rules, and which rules are off and still on', async () => {
      zernio({
        'GET /automations': list(named('a', actsAlone()), named('b', actsAlone())),
        ...pausesOf('a'),
        'POST /automations/b/pause': [500, {}],
      });
      await stop();
      expect(h.recordAudit.mock.calls.map(([, entry]) => entry)).toEqual([
        {
          workspaceId: google.workspaceId,
          action: 'rules.stopped',
          actorUserId: 'u1',
          detail: { paused: 1, stillOn: 1, ids: { paused: ['a'], stillOn: ['b'] }, sure: true },
        },
      ]);
    });

    it('names no person in the audit log when the command of the computer stopped them', async () => {
      zernio({ 'GET /automations': list(named('a', actsAlone())), ...pausesOf('a') });
      expect(await stopAutomaticRules({ caller: { ...caller, userId: null } })).toEqual({ stopped: ['a'], failed: [], unsure: null });
      expect(h.recordAudit.mock.calls.map(([, entry]) => entry)).toEqual([
        {
          workspaceId: google.workspaceId,
          action: 'rules.stopped',
          actorUserId: null,
          detail: { paused: 1, stillOn: 0, ids: { paused: ['a'], stillOn: [] }, sure: true, from: 'command' },
        },
      ]);
    });

    it('answers the person also when the audit line cannot be written', async () => {
      h.recordAudit.mockRejectedValueOnce(new Error('no database'));
      zernio({ 'GET /automations': list(named('a', actsAlone())), ...pausesOf('a') });
      expect(await stop()).toEqual({ stopped: ['a'], failed: [], unsure: null });
    });

    it('does not count a rule as stopped without an answer that says it', async () => {
      const ids = ['silent', 'still-on', 'new-status', 'empty', 'refused'];
      zernio({
        'GET /automations': list(...ids.map((id) => named(id, actsAlone()))),
        'POST /automations/still-on/pause': named('still-on', actsAlone()),
        'POST /automations/new-status/pause': { ...named('new-status', actsAlone()), status: 'running' },
        'POST /automations/empty/pause': {},
        'POST /automations/refused/pause': [403, {}],
      });
      const answer = globalThis.fetch;
      vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
        if (String(call[0]).includes('/silent/')) throw new TypeError('no answer');
        return answer(...call);
      });
      expect(await stop()).toEqual({ stopped: [], failed: ids, unsure: null });
    });

    describe('with a clock', () => {
      beforeEach(() => void vi.useFakeTimers());
      afterEach(() => void vi.useRealTimers());

      /** `pause` answers each pause; the time it takes is `ms`. */
      function slowPauses(rules: unknown[], pause: () => Response, ms = 0) {
        zernio({ 'GET /automations': list(...rules) });
        const answer = globalThis.fetch;
        vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
          const id = /automations\/([^/]+)\/pause$/.exec(String(call[0]))?.[1];
          if (!id) return answer(...call);
          await new Promise((resolve) => setTimeout(resolve, ms));
          const said = pause();
          if (said.ok) paused.add(id);
          return said;
        });
      }
      const rules = Array.from({ length: 60 }, (_, index) => named(`r${index}`, actsAlone()));
      const saysPaused = () => Response.json({ status: 'paused' });

      it('waits as long as a busy Zernio says, and goes on', async () => {
        let calls = 0;
        slowPauses(rules, () => (++calls === 3 ? Response.json({}, { status: 429, headers: { 'Retry-After': '20' } }) : saysPaused()));
        const start = Date.now();
        const answer = stop();
        await vi.runAllTimersAsync();
        expect(await answer).toMatchObject({ stopped: { length: 60 }, failed: [] });
        expect(Date.now() - start).toBeGreaterThanOrEqual(20_000);
        expect(calls).toBe(61);
      });

      it.each([
        ['two', '20', 20_000, { stopped: ['a', 'b'], failed: [], unsure: null }],
        ['two', '3600', 0, { stopped: ['a'], failed: [], unsure: expect.stringContaining('could not read all rules') }],
        // The first page, and a time that Zernio does not say.
        ['', null, 5000, { stopped: ['a', 'b'], failed: [], unsure: null }],
      ])('reads page "%s" again when Zernio is free after %s seconds, if that is in time', async (page, seconds, waited, expected) => {
        zernio({
          'GET /automations': pageTo('two', named('a', actsAlone())),
          'GET /automations?two': list(named('b', actsAlone())),
          ...pausesOf('a', 'b'),
        });
        const answer = globalThis.fetch;
        const freeAt = Date.now() + Number(seconds ?? 5) * 1000;
        vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) => {
          const url = new URL(String(call[0]));
          if (Date.now() >= freeAt || !url.pathname.endsWith('/automations') || (url.searchParams.get('cursor') ?? '') !== page)
            return answer(...call);
          return Response.json({}, { status: 429, headers: seconds ? { 'Retry-After': seconds } : {} });
        });
        const start = Date.now();
        const stopping = stop();
        await vi.runAllTimersAsync();
        expect(await stopping).toEqual(expected);
        expect(Date.now() - start).toBe(waited);
      });

      it.each([
        [15, true],
        [25, false],
      ])('counts for 20 seconds at most: Zernio is free after %s seconds', async (seconds, complete) => {
        zernio({ 'GET /automations': pageTo('two', named('a', actsAlone())), 'GET /automations?two': list(named('b', actsAlone())) });
        const answer = globalThis.fetch;
        const freeAt = Date.now() + seconds * 1000;
        vi.stubGlobal('fetch', async (...call: Parameters<typeof fetch>) =>
          String(call[0]).includes('cursor=two') && Date.now() < freeAt
            ? Response.json({}, { status: 429, headers: { 'Retry-After': String(seconds) } })
            : answer(...call),
        );
        const start = Date.now();
        const counting = countRulesOn({ workspaceId: google.workspaceId });
        await vi.runAllTimersAsync();
        expect(await counting).toEqual({ on: complete ? 2 : 1, automatic: complete ? 2 : 1, complete });
        expect(Date.now() - start).toBeLessThanOrEqual(20_000);
      });

      it('waits 10 seconds at most for one pause', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        let waits: number[] = [];
        slowPauses(rules.slice(0, 1), () => {
          waits = timeout.mock.calls.map(([ms]) => ms);
          return saysPaused();
        });
        const answer = stop();
        await vi.runAllTimersAsync();
        await answer;
        // The list, then the pause.
        expect(waits).toEqual([30_000, 10_000]);
        timeout.mockRestore();
      });

      it('ends in time, and names the rules that it did not come to', async () => {
        slowPauses(rules, saysPaused, 20_000);
        const start = Date.now();
        const answer = stop();
        await vi.runAllTimersAsync();
        expect(await answer).toMatchObject({ stopped: { length: 25 }, failed: { length: 35 } });
        expect(Date.now() - start).toBeLessThan(150_000);
      });
    });
  });
});

describe('the rule builder of a self-hosted install', () => {
  const SCOPED = {
    trigger: { type: 'schedule', every: '1h', quietHours: { from: '22:00', to: '06:00' } },
    subjects: {
      each: 'ad',
      adAccounts: [{ accountId: google.socialAccountId, adAccountId: google.customerId }],
      campaignIds: ['11'],
      filters: [
        { field: 'name', op: 'contains', value: 'Brand' },
        { field: 'campaign_id', op: 'not_in', values: ['12', '13'] },
        { field: 'adset_id', op: 'in', values: ['21'] },
        { field: 'ad_id', op: 'in', values: ['31'] },
      ],
    },
  };
  const SCOPE = { campaignIds: ['11'], excludedCampaignIds: ['12', '13'], adSetIds: ['21'], adIds: ['31'] };

  it('reads the choice of campaigns, ad sets and ads, and the quiet hours, into the form', async () => {
    zernio({ 'GET /automations': list(automation(SCOPED)) });
    const {
      items: [rule],
    } = await listUserRules({ workspaceId: google.workspaceId });
    expect(rule.draft).toMatchObject({
      level: 'ad',
      scope: SCOPE,
      quietHours: { from: '22:00', to: '06:00' },
      filters: [{ field: 'name', op: 'contains', value: 'Brand' }],
    });
  });

  it('leaves a rule to Zernio when it holds two id filters of one kind', async () => {
    const twice = { ...SCOPED.subjects, filters: [SCOPED.subjects.filters[2], SCOPED.subjects.filters[2]] };
    zernio({ 'GET /automations': list(automation({ subjects: twice })) });
    expect((await listUserRules({ workspaceId: google.workspaceId })).items[0].draft).toBeNull();
  });

  it("writes the same choice back in Zernio's shapes, and keeps a hold condition that the form does not show", async () => {
    const hold = { all: [{ metric: 'spend', window: 'last_3d', op: '<', value: 5 }] };
    const current = automation({ ...SCOPED, alert: { confirmChecks: 2, hold } });
    zernio({ [`GET /automations/${MINE}`]: current, [`PATCH /automations/${MINE}`]: current });
    await updateUserRule({
      caller,
      ruleId: MINE,
      input: {
        version: 'v1',
        draft: {
          ...draft,
          level: 'ad',
          scope: SCOPE,
          quietHours: { from: '22:00', to: '06:00' },
          filters: [{ field: 'name', op: 'contains', value: 'Brand' }],
          confirmChecks: 3,
        },
      },
    });
    expect(writes()[0].body).toMatchObject({
      trigger: SCOPED.trigger,
      subjects: SCOPED.subjects,
      alert: { confirmChecks: 3, hold },
    });
  });

  it('refuses ad sets on a rule on campaigns, and ads on a rule on ad sets', () => {
    const scope = (extra: object) => ruleDraftSchema.safeParse({ ...draft, level: 'campaign', scope: { ...SCOPE, ...extra } });
    expect(scope({ adSetIds: ['21'], adIds: [] }).error?.issues[0]).toMatchObject({ path: ['scope'] });
    expect(ruleDraftSchema.safeParse({ ...draft, level: 'adset', scope: { ...SCOPE, adIds: ['31'] } }).success).toBe(false);
    expect(ruleDraftSchema.safeParse({ ...draft, level: 'adset', scope: { ...SCOPE, adIds: [] } }).success).toBe(true);
    expect(ruleDraftSchema.safeParse({ ...draft, level: 'ad', scope: SCOPE }).success).toBe(true);
  });

  it('sends no choice and no quiet hours for an empty form', async () => {
    zernio({ [`GET /automations/${MINE}`]: automation(), [`PATCH /automations/${MINE}`]: automation() });
    await updateUserRule({ caller, ruleId: MINE, input: { version: 'v1', draft } });
    const body = writes()[0].body as { subjects: Record<string, unknown>; trigger: Record<string, unknown> };
    expect(body.subjects).not.toHaveProperty('campaignIds');
    expect(body.subjects).not.toHaveProperty('filters');
    expect(body.trigger).not.toHaveProperty('quietHours');
  });

  it("opens Madison's own rules like any rule, and changes and pauses them", async () => {
    const own = automation({ id: OWN, name: 'Madison check', alert: { confirmChecks: 1, hold: { all: [] } } });
    zernio({
      'GET /automations': list(own),
      [`GET /automations/${OWN}`]: own,
      [`PATCH /automations/${OWN}`]: own,
      [`POST /automations/${OWN}/pause`]: own,
    });
    const page = await listUserRules({ workspaceId: google.workspaceId });
    expect(page.items).toEqual([]);
    expect(page.own).toMatchObject([{ id: OWN, draft: { name: 'Madison check' } }]);
    await updateUserRule({ caller, ruleId: OWN, input: { version: 'v1', draft: { ...draft, name: 'Mine now', confirmChecks: 4 } } });
    await setUserRuleStatus({ caller, ruleId: OWN, input: { customerId: google.customerId, active: false } });
    expect(writes().map(({ path }) => path)).toEqual([`PATCH /automations/${OWN}`, `POST /automations/${OWN}/pause`]);
    expect(writes()[0].body).toMatchObject({ alert: { confirmChecks: 4, hold: { all: [] } } });
  });

  it("keeps the level of one of Madison's own rules, whatever the page sends", async () => {
    const own = automation({ id: OWN });
    zernio({ [`GET /automations/${OWN}`]: own, [`PATCH /automations/${OWN}`]: own });
    await expect(
      updateUserRule({ caller, ruleId: OWN, input: { version: 'v1', draft: { ...draft, level: 'adset' } } }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining('keeps its level') });
    expect(writes()).toEqual([]);
    await updateUserRule({ caller, ruleId: OWN, input: { version: 'v1', draft } });
    expect(writes()).toHaveLength(1);
  });

  describe('delete', () => {
    const remove = (ruleId = MINE) => deleteUserRule({ caller, ruleId, customerId: google.customerId });

    it('deletes the rule in Zernio, after reading it', async () => {
      zernio({ [`GET /automations/${MINE}`]: automation(), [`DELETE /automations/${MINE}`]: { id: MINE, deleted: true } });
      await remove();
      expect(writes().map(({ path }) => path)).toEqual([`DELETE /automations/${MINE}`]);
    });

    it("can delete one of Madison's own rules", async () => {
      zernio({ [`GET /automations/${OWN}`]: automation({ id: OWN }), [`DELETE /automations/${OWN}`]: { id: OWN, deleted: true } });
      await remove(OWN);
      expect(writes()).toHaveLength(1);
    });

    it('refuses a rule of another ad account', async () => {
      const other = automation({
        subjects: { each: 'campaign', adAccounts: [{ accountId: google.socialAccountId, adAccountId: 'other' }] },
      });
      zernio({ [`GET /automations/${MINE}`]: other, [`DELETE /automations/${MINE}`]: { id: MINE, deleted: true } });
      await expect(remove()).rejects.toThrow();
      expect(writes()).toEqual([]);
    });

    it('refuses a rule of several ad accounts: it is a rule of the others too', async () => {
      const several = automation({
        subjects: {
          each: 'campaign',
          adAccounts: [
            { accountId: google.socialAccountId, adAccountId: google.customerId },
            { accountId: google.socialAccountId, adAccountId: 'other' },
          ],
        },
      });
      zernio({ [`GET /automations/${MINE}`]: several, [`DELETE /automations/${MINE}`]: { id: MINE, deleted: true } });
      await expect(remove()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('more than one ad account') });
      expect(writes()).toEqual([]);
    });

    it('says what Zernio says when it refuses', async () => {
      zernio({
        [`GET /automations/${MINE}`]: automation(),
        [`DELETE /automations/${MINE}`]: [403, { error: { code: 'forbidden', message: 'This key may not delete.' } }],
      });
      await expect(remove()).rejects.toMatchObject({ message: expect.stringContaining('This key may not delete.') });
    });
  });
});

describe('a member who does not own the workspace', () => {
  const customerId = google.customerId;
  const forbidden = (what: string) => ({ status: 403, message: `Only the owner of the workspace can ${what}` });
  const turnOn = () => setUserRuleStatus({ caller: member, ruleId: MINE, input: { customerId, active: true, version: 'v1' } });

  it.each(['ask', 'automatic'] as const)(
    'makes no rule that changes ads (%s), also paused, and nothing goes to Zernio',
    async (approval) => {
      zernio({ 'POST /automations': changesAds });
      const input = { requestId: REQUEST_ID, active: false, draft: { ...draft, change: { ...change, approval } } };
      await expect(createUserRule({ caller: member, input })).rejects.toMatchObject(forbidden('make a rule that changes ads'));
      expect(sent).toEqual([]);
    },
  );

  it.each([
    ['asks first', asksFirst()],
    ['asks nobody', actsAlone()],
    ['the page cannot show', changesAds],
  ])('turns on no rule that changes ads (%s)', async (_name, saved) => {
    zernio({ [`GET /automations/${MINE}`]: saved, [`PATCH /automations/${MINE}`]: saved });
    await expect(turnOn()).rejects.toMatchObject(forbidden('turn on a rule that changes ads'));
    expect(writes()).toEqual([]);
  });

  it('edits no rule that changes ads, and makes no alert into one, also when an owner turned the alert on', async () => {
    const edit = (to: RuleDraft) => updateUserRule({ caller: member, ruleId: MINE, input: { version: 'v1', draft: to } });
    for (const [saved, to] of [
      [asksFirst({ status: 'active' }), acting],
      [actsAlone({ status: 'active' }), draft],
      [automation({ status: 'active' }), acting],
    ] as const) {
      zernio({ [`GET /automations/${MINE}`]: saved, [`PATCH /automations/${MINE}`]: saved });
      await expect(edit(to)).rejects.toMatchObject(forbidden('edit a rule that changes ads'));
    }
    expect(writes()).toEqual([]);
  });

  it('makes, edits and turns on an alert, and pauses any rule without a look at the role', async () => {
    const on = automation({ status: 'active' });
    zernio({ 'POST /automations': on, [`GET /automations/${MINE}`]: automation(), [`PATCH /automations/${MINE}`]: on });
    await createUserRule({ caller: member, input: { requestId: REQUEST_ID, active: true, draft } });
    await updateUserRule({ caller: member, ruleId: MINE, input: { version: 'v1', draft: { ...draft, name: 'New name' } } });
    expect((await turnOn()).active).toBe(true);
    zernio({ [`GET /automations/${MINE}`]: actsAlone({ status: 'active' }), [`POST /automations/${MINE}/pause`]: actsAlone() });
    const isOwner = vi.fn(async () => Promise.reject(new Error('database down')));
    const paused = await setUserRuleStatus({ caller: { ...member, isOwner }, ruleId: MINE, input: { customerId, active: false } });
    expect(paused.active).toBe(false);
    expect(isOwner).not.toHaveBeenCalled();
  });

  it('a role that cannot be read turns on nothing', async () => {
    zernio({ [`GET /automations/${MINE}`]: actsAlone(), [`PATCH /automations/${MINE}`]: actsAlone({ status: 'active' }) });
    const isOwner = async () => Promise.reject(new Error('database down'));
    const input = { customerId, active: true, version: 'v1' };
    await expect(setUserRuleStatus({ caller: { ...member, isOwner }, ruleId: MINE, input })).rejects.toThrow('database down');
    expect(writes()).toEqual([]);
  });
});
