// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/ui/sonner';
import type {
  ApprovalOutcome,
  RuleAccounts,
  RuleApproval,
  RuleChange,
  RuleComparedTo,
  RuleFilter,
  RuleLogEntry,
  RuleOptions,
  RuleReview,
  RuleSuggestion,
  StoppedRules,
  UndoOutcome,
  UserRule,
  UserRulesPage,
} from '@madison/core/madison/user-rules/contract';
import { diagramOf, type DiagramSource } from '@madison/core/madison/user-rules/rule-diagram';
import { type ConditionValues, conditionsProblem, draftOf, fieldErrorOf, filtersProblem, initialForm } from './rule-form';
import { everyLabel, limitsSentence, reasonLabel, ruleSubject, scheduleLabel } from './rule-words';
import { AccessProvider } from '../access';
import { AccountsProvider, type WatchedAccount } from '../platform';
import { RULES_ON_KEY } from '../settings/cloud-keys-api';
import { RULES_KEY } from './rules-api';
import { RulesView } from './RulesView';

/** A notice is one paragraph: its headline, then the rest. */
const notice = (text: RegExp) => (_: string, node: Element | null) => node?.tagName === 'P' && text.test(node.textContent ?? '');

// The form is long, and a test that fills it in takes seconds on a busy machine.
vi.setConfig({ testTimeout: 15_000 });

/** The parts of Zernio's catalogue that every account of the tests has. */
const CATALOG = { filterOps: ['contains', 'not_contains'] } satisfies Pick<RuleOptions, 'filterOps'>;
const OPTIONS: RuleAccounts = {
  accounts: [
    {
      customerId: 'g1',
      platform: 'google',
      options: {
        every: ['15m', '1h'],
        ...CATALOG,
        levels: [
          {
            level: 'campaign',
            metrics: ['spend', 'cpc'],
            windows: ['today', 'last_3d'],
            changes: ['ads.pause', 'ads.change_budget'],
            filterFields: ['name', 'goal'],
            compareTo: ['usual', 'usual_deviation', 'previous_period'],
            operators: ['>', '>=', '<', '<=', 'top', 'bottom'],
            customWindows: true,
            compareWindows: true,
          },
          {
            level: 'keyword',
            metrics: ['clicks'],
            windows: ['today'],
            changes: [],
            filterFields: ['campaign_name'],
            compareTo: ['campaign'],
            operators: ['>', '>=', '<', '<='],
            customWindows: true,
            compareWindows: false,
          },
        ],
      },
    },
    {
      customerId: 'act_1',
      platform: 'meta',
      options: {
        every: ['1h'],
        ...CATALOG,
        levels: [
          {
            level: 'campaign',
            metrics: ['spend'],
            windows: ['today'],
            changes: ['ads.pause'],
            filterFields: ['name'],
            compareTo: ['usual'],
            operators: ['>', '>=', '<', '<='],
            customWindows: false,
            compareWindows: false,
          },
        ],
      },
    },
  ],
};
const GOOGLE = OPTIONS.accounts[0];
const ZERNIO_NEW = 'https://zernio.test/dashboard/automations/new?kind=ad_rule';
/** A monitoring rule in the shape Zernio gives it, that the diagram is read from. */
const BODY: DiagramSource = {
  status: 'paused',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign' },
  conditions: { all: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }] },
  alert: { confirmChecks: 2 },
  steps: [{ type: 'notify.send' }],
};
const rule = (overrides: Partial<UserRule> = {}): UserRule => ({
  id: 'r1',
  version: 'v1',
  customerId: 'g1',
  platform: 'google',
  name: 'Spend watch',
  active: false,
  level: 'campaign',
  monitoring: true,
  approval: null,
  approvers: [],
  lastCheckAt: null,
  draft: {
    customerId: 'g1',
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
  },
  diagram: diagramOf(BODY),
  editUrl: 'https://zernio.test/dashboard/automations/r1',
  ...overrides,
});
const CHANGE: RuleChange = {
  step: { type: 'ads.change_budget', direction: 'increase', percent: 20, limit: 80 },
  approval: 'ask',
  cooldown: '1d',
  maxChangesPerDay: 3,
};
const acting = (approval: RuleChange['approval'], overrides: Partial<UserRule> = {}) =>
  rule({
    monitoring: false,
    approval,
    approvers: approval === 'ask' ? ['owner@example.com'] : [],
    draft: { ...rule().draft!, change: { ...CHANGE, approval } },
    diagram: diagramOf({
      ...BODY,
      limits: { cooldown: '1d', maxChangesPerDay: 3 },
      steps: [
        ...(approval === 'ask' ? [{ type: 'approval.request', to: ['owner@example.com'], expiresIn: '1d' }] : []),
        { type: 'ads.change_budget', by: '+20%', max: 80 },
        { type: 'notify.send' },
      ],
    }),
    ...overrides,
  });
const reviewOf = (reviewed: UserRule): RuleReview => ({
  rule: reviewed,
  now: { evaluated: 3, matched: 1, names: ['Brand'] },
  past: {
    from: '2026-11-14',
    to: '2026-12-13',
    currency: 'EUR',
    total: 12,
    unknown: 0,
    blind: false,
    changes: [{ date: '2026-12-02', name: 'Brand', type: 'ads.set_budget', from: 10, to: 12 }],
    notes: ['Budgets have no history'],
  },
});

/** The address of the page, as the router of Next keeps it: only the search part matters here. */
const url = vi.hoisted(() => {
  let search = '';
  const listeners = new Set<() => void>();
  return {
    get: () => search,
    set: (next: string) => {
      search = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});
vi.mock('next/navigation', async () => {
  const { useSyncExternalStore } = await import('react');
  const router = { push: (to: string) => url.set(to.split('?')[1] ?? '') };
  return { useSearchParams: () => new URLSearchParams(useSyncExternalStore(url.subscribe, url.get, url.get)), useRouter: () => router };
});

/** The role of the person who looks. Null has every right, as on an install of one person. */
let role: string | null = null;
let page: UserRulesPage & { canDelete?: boolean; canChangeAds?: boolean };
let optionsFail: boolean;
let noAccounts: boolean;
let review: RuleReview | null;
let stopped: StoppedRules;
let approvals: RuleApproval[];
/** The ad accounts of the app layout, with their currencies. */
let watched: WatchedAccount[];
let unread: string[];
let allRules: boolean;
let rulesFail: boolean;
/** What GET /api/setup answers: null answers the page's list, as a test that does not care about the set-up. */
let setupAnswer: Record<string, unknown> | null = null;
let peopleAnswer: Record<string, unknown> = {};
let keysAnswer: Record<string, unknown> = {};
let suggested: RuleSuggestion[];
/** Why no suggestion can be accepted, as Zernio said it for the suggestions. */
let suggestedReadOnly: string | null;
let outcome: ApprovalOutcome;
let log: Record<string, { items: RuleLogEntry[]; nextCursor: string | null }>;
let undone: UndoOutcome;
let refusal: { status: number; body: unknown } | null;
let holdStop: Promise<void> | null;
/** Holds the answer to a rule that is turned on. */
let holdStatus: Promise<void> | null;
let scopeObjects: Record<string, Array<{ id: string; name: string; campaign: string | null }>>;
const sent: Array<{ method: string; path: string; body: { draft?: unknown } & Record<string, unknown> }> = [];
/** Zernio is down for every read of the page: each answer has an error id of its own. */
let zernioDown = false;
/** The list of rules has no answer until this ends. */
let holdRules: Promise<void> | null = null;
let downAnswers = 0;
const FROM_ZERNIO = ['/api/rules', '/api/rules/suggestions', '/api/rules/approvals', '/api/rules/changes', '/api/rules/options'];
let down = FROM_ZERNIO;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (zernioDown && down.includes(url)) {
    downAnswers += 1;
    return Response.json({ error: `Zernio did not answer. Try again. (Error ID: ABCDEFG${downAnswers % 10})` }, { status: 502 });
  }
  if (init?.method && init.method !== 'GET') {
    sent.push({ method: init.method, path: url, body: init.body ? JSON.parse(String(init.body)) : {} });
    if (init.method === 'DELETE' && !refusal) return Response.json({ deleted: true });
    if (url === '/api/rules/stop-automatic') await holdStop;
    if (url === '/api/rules/stop-automatic' && !refusal) return Response.json(stopped);
    if (url.endsWith('/status')) await holdStatus;
    if (url.includes('/approvals/') && !refusal) return Response.json(outcome);
    if (url.endsWith('/undo') && !refusal) return Response.json(undone);
    if (url.endsWith('/follow') && !refusal) {
      const { customerId, follows } = JSON.parse(String(init.body)) as { customerId: string; follows: boolean };
      page = { ...page, items: page.items.map((one) => (one.id === url.split('/')[3] ? { ...one, follows } : one)) };
      return Response.json({ ruleId: url.split('/')[3], customerId, follows, closed: follows ? 0 : 2 });
    }
    return refusal ? Response.json(refusal.body, { status: refusal.status }) : Response.json({ rule: page.items[0] ?? rule() });
  }
  if (url === '/api/setup') return setupAnswer ? Response.json(setupAnswer) : Response.json({ error: 'not here' }, { status: 404 });
  if (url === '/api/workspace/members') return Response.json(peopleAnswer);
  if (url === '/api/settings/keys') return Response.json(keysAnswer);
  if (url === '/api/rules/suggestions')
    return Response.json({ items: suggested, canWrite: suggestedReadOnly === null, readOnlyBecause: suggestedReadOnly });
  if (url === '/api/rules/options' && optionsFail) return Response.json({ error: 'Zernio did not answer' }, { status: 502 });
  if (url.startsWith('/api/rules/scope?')) {
    const level = new URL(url, 'http://madison.test').searchParams.get('level') ?? '';
    return Response.json({ objects: scopeObjects[level] ?? [], cut: false });
  }
  if (url === '/api/rules/approvals') return Response.json({ items: approvals, unread, complete: allRules });
  if (url === '/api/rules') await holdRules;
  if (url === '/api/rules' && rulesFail) return Response.json({ error: 'Zernio did not answer' }, { status: 503 });
  if (url.startsWith('/api/rules/changes')) return Response.json(log[url]);
  if (url.includes('/review'))
    return review ? Response.json(review) : Response.json({ error: 'Zernio does not replay this rule' }, { status: 409 });
  return Response.json(url === '/api/rules/options' ? (noAccounts ? { accounts: [] } : OPTIONS) : page);
});

const show = (readOnly = false, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(
    <QueryClientProvider client={client}>
      <AccountsProvider value={watched}>
        <AccessProvider role={role}>
          <RulesView readOnly={readOnly} />
        </AccessProvider>
      </AccountsProvider>
    </QueryClientProvider>,
  );
/** The page as a reload on the address of one rule shows it: the rule is open. */
const showRule = (id = 'r1', readOnly = false) => {
  url.set(`rule=${id}`);
  return show(readOnly);
};
/** "New rule", set up manually: the empty form. */
const newRuleByHand = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'New rule' }));
  const form = within(await screen.findByRole('dialog', { name: 'New rule' }));
  await userEvent.click(form.getByRole('radio', { name: 'Set it up manually' }));
  return form;
};
/** A click on the row of a rule in the list. */
const openRow = async (name: string) => userEvent.click(await screen.findByRole('button', { name: new RegExp(`Ads${name}Over`) }));

// jsdom has neither, and the select list needs both to open.
Object.assign(Element.prototype, { hasPointerCapture: () => false, scrollIntoView: () => undefined });

beforeEach(() => {
  role = null;
  url.set('');
  page = {
    items: [rule()],
    own: [],
    elsewhere: [],
    unchecked: [],
    canWrite: true,
    canPause: true,
    readOnlyBecause: null,
    notReached: null,
    notShown: null,
    stopNeeded: true,
    newRuleUrl: ZERNIO_NEW,
  };
  refusal = null;
  holdStop = null;
  holdStatus = null;
  scopeObjects = {
    campaign: [
      { id: '11', name: 'Brand search', campaign: null },
      { id: '12', name: 'Summer sale', campaign: null },
    ],
  };
  optionsFail = false;
  noAccounts = false;
  review = null;
  stopped = { stopped: [], failed: [], unsure: null };
  approvals = [];
  watched = [];
  unread = [];
  allRules = true;
  rulesFail = false;
  holdRules = null;
  zernioDown = false;
  downAnswers = 0;
  down = FROM_ZERNIO;
  setupAnswer = null;
  peopleAnswer = {};
  keysAnswer = {};
  suggested = [];
  suggestedReadOnly = null;
  outcome = { done: true, results: [{ name: 'Brand', status: 'applied', reason: null }] };
  log = { '/api/rules/changes': { items: [], nextCursor: null } };
  undone = { status: 'applied', reason: null };
  sent.length = 0;
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const roasLow = (): RuleSuggestion => ({
  id: `${rule().customerId}:roas-low`,
  key: 'roas-low',
  customerId: rule().customerId,
  platform: 'google',
  name: 'ROAS under break-even',
  why: 'Alerts when ROAS over 7 days is under 1.',
  draft: { ...rule().draft!, name: 'ROAS under break-even' },
});

describe('RulesView', () => {
  it('shows the rules first and the suggestions after them, folded under one line; open with no rules; none on a page that only reads', async () => {
    suggested = [roasLow()];
    show();
    const row = await screen.findByRole('button', { name: /Spend watch/ });
    const folded = await screen.findByRole('region', { name: 'Suggested for your account' });
    // The rules list comes before the suggestions in the page.
    expect(row.compareDocumentPosition(folded) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(folded).queryByRole('listitem', { name: 'ROAS under break-even' })).toBeNull();
    expect(within(folded).queryByRole('button', { name: 'Accept all' })).toBeNull();
    await userEvent.click(within(folded).getByRole('button', { name: '1 suggestion' }));
    expect(within(folded).getByRole('listitem', { name: 'ROAS under break-even' })).toBeTruthy();
    expect(within(folded).getByRole('button', { name: 'Accept all' })).toBeTruthy();
    cleanup();

    page = { ...page, items: [] };
    show();
    const list = await screen.findByRole('region', { name: 'Suggested for your account' });
    expect(within(list).getByRole('listitem', { name: 'ROAS under break-even' })).toBeTruthy();
    cleanup();

    page = { ...page, items: [rule()] };
    show(true);
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Suggested for your account' })).toBeNull();
  });

  it.each([
    ['rules', [rule()]],
    ['no rules', []],
  ])('says one time why nothing can be accepted, with %s', async (_name, items) => {
    const why = 'Madison can only read in Zernio.';
    suggested = [roasLow()];
    suggestedReadOnly = why;
    page = { ...page, items, canWrite: false, canPause: false, readOnlyBecause: why };
    show();
    const list = await screen.findByRole('region', { name: 'Suggested for your account' });
    if (items.length > 0) await userEvent.click(within(list).getByRole('button', { name: '1 suggestion' }));
    expect(within(list).getByRole('button', { name: 'Deny' })).toBeTruthy();
    expect(screen.getAllByText(why)).toHaveLength(1);
    expect(within(list).queryByText(why)).toBeNull();
  });

  it('says it over the suggestions when the notice of the page names only an ad account that is not reached', async () => {
    const why = 'Madison can only read in Zernio.';
    const notReached = 'Madison cannot reach the Google Ads account 1234567890.';
    suggested = [roasLow()];
    suggestedReadOnly = why;
    page = { ...page, items: [], canWrite: false, canPause: false, readOnlyBecause: notReached, notReached };
    show();
    const list = await screen.findByRole('region', { name: 'Suggested for your account' });
    expect(within(list).getByText(why)).toBeTruthy();
    expect(screen.getAllByText(why)).toHaveLength(1);
  });

  it('says it over the suggestions when the rules cannot be read', async () => {
    rulesFail = true;
    suggested = [roasLow()];
    suggestedReadOnly = 'Madison can only read in Zernio.';
    show();
    const list = await screen.findByRole('region', { name: 'Suggested for your account' });
    expect(within(list).getByText('Madison can only read in Zernio.')).toBeTruthy();
  });

  it('lists each rule in one row with no diagram, and opens its flow at a click', async () => {
    show();
    const row = await screen.findByRole('button', { name: /Spend watch/ });
    expect(within(row).getByText('Over the last 3 days, spend is above 100')).toBeTruthy();
    expect(within(row).getByText('Paused')).toBeTruthy();
    expect(within(row).getByText('Not checked yet')).toBeTruthy();
    expect(screen.queryByLabelText(/diagram/)).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('link', { name: /Edit in Zernio/ })).toBeNull();
    await userEvent.click(row);
    expect(url.get()).toBe('rule=r1');
    expect(await screen.findByLabelText('Trigger: Every hour. Acts after 2 checks in a row. Turned off.')).toBeTruthy();
    expect(screen.getByLabelText('Applies to: Campaigns in the whole ad account.')).toBeTruthy();
    expect(screen.getByLabelText('If: Over the last 3 days, spend is above 100.')).toBeTruthy();
    expect(screen.getByLabelText('Send a notification: Sends an alert. Never changes your ads.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Edit in Zernio/ }).getAttribute('href')).toBe('https://zernio.test/dashboard/automations/r1');
    await userEvent.click(screen.getByRole('switch', { name: 'Spend watch: on' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/rules/r1/status', body: { customerId: 'g1', active: true } }]));
  });

  it('closes the rule with Back or Escape, and shows it again after a reload', async () => {
    show();
    await openRow('Spend watch');
    expect(await screen.findByLabelText('If: Over the last 3 days, spend is above 100.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Rules' }));
    expect(url.get()).toBe('');
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
    expect(screen.queryByLabelText(/diagram/)).toBeNull();
    await openRow('Spend watch');
    await screen.findByLabelText(/diagram/);
    await userEvent.keyboard('{Escape}');
    expect(url.get()).toBe('');
    cleanup();
    showRule();
    expect(await screen.findByLabelText('If: Over the last 3 days, spend is above 100.')).toBeTruthy();
  });

  it('marks in the list a rule that Madison does not follow', async () => {
    page.items = [rule({ follows: true }), rule({ id: 'r2', name: 'Quiet watch', follows: false })];
    show();
    const quiet = await screen.findByRole('button', { name: /Quiet watch/ });
    expect(within(quiet).getByText('Not followed')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Spend watch/ })).queryByText('Not followed')).toBeNull();
  });

  it("switches Madison's following of a person's rule in the rule, and writes nothing to the rule in Zernio", async () => {
    const success = vi.spyOn(toast, 'success');
    page.items = [rule({ follows: true })];
    showRule();
    const following = await screen.findByRole('switch', { name: 'Madison follows this rule' });
    expect(following.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText("Madison reads this rule's alerts and raises them as problems.")).toBeTruthy();
    await userEvent.click(following);
    await waitFor(() => expect(success).toHaveBeenCalledWith('Madison stops following this rule: 2 open problems closed'));
    expect(sent).toEqual([{ method: 'POST', path: '/api/rules/r1/follow', body: { customerId: 'g1', follows: false } }]);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Madison follows this rule' }).getAttribute('aria-checked')).toBe('false'),
    );
    expect(screen.getByText("Madison ignores this rule's alerts. The rule still runs in Zernio.")).toBeTruthy();
    // The rule's own switch is another one, and says in words what it does.
    expect(screen.getByRole('switch', { name: 'Spend watch: on' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Rule paused in Zernio')).toBeTruthy();
    await userEvent.click(screen.getByRole('switch', { name: 'Madison follows this rule' }));
    await waitFor(() => expect(success).toHaveBeenCalledWith('Madison follows this rule again'));
    success.mockRestore();
  });

  it("reads Madison's other lists again after the follow switch, but not the review of a rule", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    page.items = [rule({ follows: true })];
    url.set('rule=r1');
    render(
      <QueryClientProvider client={client}>
        <AccountsProvider value={watched}>
          <RulesView />
        </AccountsProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('switch', { name: 'Madison follows this rule' }));
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    const [{ queryKey, predicate }] = invalidate.mock.calls.at(-1) as unknown as [
      { queryKey: unknown[]; predicate: (query: { queryKey: unknown[] }) => boolean },
    ];
    expect(queryKey).toEqual(['madison']);
    expect(predicate({ queryKey: ['madison', 'problems', {}, 0] })).toBe(true);
    expect(predicate({ queryKey: ['madison', 'rules'] })).toBe(true);
    expect(predicate({ queryKey: ['madison', 'rule-review', 'r1'] })).toBe(false);
  });

  it("has no follow switch on one of Madison's own rules", async () => {
    page = { ...page, items: [], own: [{ ...rule({ id: 'own1', name: 'Spend pace' }), madison: true }] };
    showRule('own1');
    expect(await screen.findByRole('switch', { name: 'Spend pace: on' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Madison follows this rule' })).toBeNull();
  });

  it('marks in the list a rule that changes ads and asks nobody', async () => {
    page.items = [acting('automatic', { id: 'r2', name: 'Alone' }), acting('ask', { id: 'r3', name: 'Asks' }), rule({ name: 'Watch' })];
    show();
    expect(within(await screen.findByRole('button', { name: /Alone/ })).getByText('Changes ads alone')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Asks/ })).queryByText('Changes ads alone')).toBeNull();
    expect(within(screen.getByRole('button', { name: /Watch/ })).queryByText('Changes ads alone')).toBeNull();
  });

  it("shows in the list a condition that Madison cannot read in Zernio's words, and marks a rule with a filter that it cannot show", async () => {
    page.items = [
      rule({
        name: 'Ranked',
        diagram: diagramOf({ ...BODY, conditions: { all: [{ metric: 'spend', window: 'today', op: 'top', value: 'some' }] } }),
      }),
      rule({
        id: 'r3',
        name: 'Filtered',
        diagram: diagramOf({ ...BODY, subjects: { each: 'campaign', filters: [{ op: 'equals' }] } }),
      }),
      rule({ id: 'r2', name: 'Plain' }),
    ];
    show();
    const ranked = within(await screen.findByRole('button', { name: /Ranked/ }));
    expect(ranked.getByText('spend top some, window today')).toBeTruthy();
    expect(ranked.queryByText('More in Zernio')).toBeNull();
    expect(within(screen.getByRole('button', { name: /Filtered/ })).getByText('More in Zernio')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Plain/ })).queryByText('More in Zernio')).toBeNull();
  });

  it('puts the focus on the rule when it opens, and on its row when it closes', async () => {
    show();
    await openRow('Spend watch');
    const detail = await screen.findByRole('region', { name: 'Spend watch' });
    expect(document.activeElement).toBe(detail);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Spend watch/ })));
  });

  it('lets Escape close the form of a rule and leave the rule open', async () => {
    showRule();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(url.get()).toBe('rule=r1');
    expect(screen.getByLabelText('Spend watch: diagram')).toBeTruthy();
  });

  it('says so when the rule of the address is not in the list', async () => {
    showRule('gone');
    expect(await screen.findByText(/This rule is not in the list/)).toBeTruthy();
    cleanup();
    page.notShown = 'Madison cannot read these rules, look at them in Zernio: Odd rule.';
    showRule('gone');
    expect(await screen.findByText(/look at them in Zernio: Odd rule/)).toBeTruthy();
    expect(screen.queryByText(/may have been deleted/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Back to the rules' }));
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
  });

  it('has a Create a rule link to the rule builder of Zernio when this page cannot make one, and only on the rule list', async () => {
    page = { ...page, canWrite: false };
    show();
    const create = await screen.findByRole('link', { name: /Create in Zernio/ });
    expect(create.getAttribute('href')).toBe(ZERNIO_NEW);
    expect(create.getAttribute('target')).toBe('_blank');
    await openRow('Spend watch');
    expect(screen.queryByRole('link', { name: /Create/ })).toBeNull();
  });

  it('with no Zernio key, opens the set-up instead of an error, and asks Zernio nothing', async () => {
    setupAnswer = { zernio: 'no_key', cloud: true };
    peopleAnswer = { you: 'owner', me: 'u1', members: [], invites: [] };
    fetchMock.mockClear();
    show();
    expect(await screen.findByText('Rules need your Zernio API key')).toBeTruthy();
    expect((await screen.findByRole('link', { name: 'Open the set-up' })).getAttribute('href')).toBe('/setup');
    expect(screen.queryByRole('button', { name: /Stop all automatic rules/ })).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => String(url).startsWith('/api/rules'))).toEqual([]);
  });

  it('with no ad account chosen, says so with one button to connect one, and asks Zernio nothing', async () => {
    setupAnswer = { zernio: 'connected', cloud: true, ads: [{ platform: 'google', state: 'missing', customerId: null, issues: [] }] };
    peopleAnswer = { you: 'owner', me: 'u1', members: [], invites: [] };
    fetchMock.mockClear();
    show();
    expect(await screen.findByText('No ad account is connected yet')).toBeTruthy();
    expect((await screen.findByRole('link', { name: 'Connect an ad account' })).getAttribute('href')).toBe('/ad-accounts');
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => String(url).startsWith('/api/rules'))).toEqual([]);
  });

  it('with no Zernio key, shows no way to the set-up while it does not know the person is an owner', async () => {
    setupAnswer = { zernio: 'no_key', cloud: true };
    let answer: (value: Response) => void = () => {};
    const members = new Promise<Response>((resolve) => (answer = resolve));
    const usual = fetchMock.getMockImplementation()!;
    try {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
        url === '/api/workspace/members' ? members : usual(url, init),
      );
      show();
      expect(await screen.findByText('Rules need your Zernio API key')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Open the set-up' })).toBeNull();
      answer(Response.json({ you: 'owner', me: 'u1', members: [], invites: [] }));
      expect(await screen.findByRole('link', { name: 'Open the set-up' })).toBeTruthy();
    } finally {
      fetchMock.mockImplementation(usual);
    }
  });

  it('with no Zernio key, tells a member of a hosted workspace that an owner adds it', async () => {
    setupAnswer = { zernio: 'no_key', cloud: true };
    peopleAnswer = { you: 'member', me: 'u2', members: [], invites: [] };
    show();
    expect(await screen.findByText(/The owner of the workspace adds it in the set-up/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open the set-up' })).toBeNull();
  });

  it('sends nobody to Zernio while New rule makes the rule here', async () => {
    show();
    expect(await screen.findByRole('button', { name: 'New rule' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Create in Zernio/ })).toBeNull();
    cleanup();
    page = { ...page, canWrite: false };
    show();
    expect(await screen.findByRole('link', { name: /Create in Zernio/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New rule' })).toBeNull();
  });

  it('draws a rule that changes ads with its change, who approves it and its limits', async () => {
    page.items = [acting('automatic')];
    showRule();
    expect(
      await screen.findByLabelText(
        /^Change: Raises the daily budget by 20%, stopping at 80\. Changes ads without asking\. At most 3 changes a day\./,
      ),
    ).toBeTruthy();
  });

  it('never turns on a rule that changes ads in a way the page cannot show', async () => {
    page.items = [rule({ monitoring: false, approval: 'automatic', draft: null })];
    showRule();
    expect(await screen.findByText(/It can change ads\. Edit it in Zernio\./)).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Spend watch: on' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    page.items = [rule({ monitoring: false, draft: null, active: true })];
    showRule();
    expect((await screen.findByRole<HTMLButtonElement>('switch', { name: 'Spend watch: on' })).disabled).toBe(false);
  });

  it('a member of a cloud workspace pauses a rule that changes ads, and cannot turn it on, edit or copy it', async () => {
    page.canChangeAds = false;
    page.items = [acting('automatic')];
    showRule();
    const toggle = () => screen.findByRole<HTMLButtonElement>('switch', { name: 'Spend watch: on' });
    expect((await toggle()).disabled).toBe(true);
    expect(screen.getByText('This rule can change ads. Only the owner of the workspace can edit it or turn it on.')).toBeTruthy();
    for (const name of ['Edit Spend watch', 'Duplicate Spend watch']) expect(screen.queryByRole('button', { name })).toBeNull();
    cleanup();
    page.items = [acting('automatic', { active: true })];
    showRule();
    expect((await toggle()).disabled).toBe(false);
    expect(screen.getByText(/Only the owner of the workspace can edit it or turn it on\. You can pause it\./)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Rules' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop all automatic rules' }));
    expect(
      await screen.findByText(
        'Pauses every rule that changes ads without asking. Post automations and rules that ask first or only alert stay on.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    cleanup();
    page.items = [rule()];
    showRule();
    expect((await toggle()).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Edit Spend watch' })).toBeTruthy();
    expect(screen.queryByText(/Only the owner of the workspace/)).toBeNull();
  });

  it('has only the button for a new rule: the words and the form are in its panel, and Edit opens the form alone', async () => {
    setupAnswer = { cloud: true, zernio: 'ok', ads: [], claude: { state: 'needed' } };
    show();
    const button = await screen.findByRole('button', { name: 'New rule' });
    expect(screen.queryByRole('textbox')).toBeNull();
    await userEvent.click(button);
    const panel = within(await screen.findByRole('dialog', { name: 'New rule' }));
    // With no model key the panel says what is missing.
    expect(panel.getByText('Madison needs your Anthropic API key to write a rule.')).toBeTruthy();
    cleanup();
    showRule();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const edit = within(await screen.findByRole('dialog', { name: 'Edit rule' }));
    expect(edit.queryByRole('radio')).toBeNull();
    expect(edit.getByRole('textbox', { name: /^Name/ })).toBeTruthy();
  });

  it('the form of a member offers only an alert, and says why', async () => {
    page.canChangeAds = false;
    show();
    const form = await newRuleByHand();
    expect(form.getByText('Only the owner of the workspace can make a rule that changes ads.')).toBeTruthy();
    expect(form.queryByText(/saved paused/)).toBeNull();
    await userEvent.click(form.getByRole('combobox', { name: 'When the conditions are true' }));
    expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual(['Only send an alert']);
  });

  it('only reads with a key that can only read, and says why', async () => {
    page = {
      ...page,
      canWrite: false,
      canPause: false,
      readOnlyBecause:
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
    };
    show();
    expect(
      await screen.findByText(
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New rule' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop all automatic rules' })).toBeNull();
    await openRow('Spend watch');
    expect((await screen.findByRole<HTMLButtonElement>('switch', { name: 'Spend watch: on' })).disabled).toBe(true);
    // Madison's follow switch writes only Madison's data, so a key that can only read does not lock it.
    expect((screen.getByRole('switch', { name: 'Madison follows this rule' }) as HTMLButtonElement).disabled).toBe(false);
    expect(
      screen.getByText(
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
      ),
    ).toBeTruthy();
  });

  it('still pauses and stops rules when Zernio does not say what the key may do', async () => {
    page = {
      items: [rule({ name: 'Off' }), rule({ id: 'r2', name: 'On', active: true })],
      own: [],
      elsewhere: [],
      unchecked: [],
      canWrite: false,
      canPause: true,
      readOnlyBecause: 'For now you can only pause rules here.',
      notReached: null,
      notShown: null,
      stopNeeded: true,
      newRuleUrl: ZERNIO_NEW,
    };
    show();
    expect(await screen.findByRole('button', { name: 'Stop all automatic rules' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New rule' })).toBeNull();
    await openRow('On');
    expect((await screen.findByRole<HTMLButtonElement>('switch', { name: 'On: on' })).disabled).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Rules' }));
    await openRow('Off');
    expect((await screen.findByRole<HTMLButtonElement>('switch', { name: 'Off: on' })).disabled).toBe(true);
  });

  it("lists Madison's own checks apart, and says why the list of people's rules is empty", async () => {
    page = {
      ...page,
      items: [],
      own: [rule({ id: 'o1', name: 'Spend pace', active: true, madison: true })],
      elsewhere: [{ customerId: 'g1', platform: 'google', count: 17 }],
    };
    show();
    expect(
      await screen.findByText(/Madison has 1 check of its own on your ad accounts. It is under Madison's checks, not here./),
    ).toBeTruthy();
    expect(screen.getByText(/17 rules on another connection of the Google Ads account g1 are not shown/)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: /Madison's checks/ }));
    expect(screen.queryByLabelText(/diagram/)).toBeNull();
    await openRow('Spend pace');
    const card = (await screen.findByLabelText('Spend pace: diagram')).closest('section')!;
    // The one switch turns the rule on or off. Madison's follow switch is for a person's rule only.
    expect(within(card).getAllByRole('switch')).toEqual([within(card).getByRole('switch', { name: 'Spend pace: on' })]);
    expect(within(card).getByRole('button', { name: 'Edit Spend pace' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('counts the rules on another connection of each ad account, also with no check of its own', async () => {
    page = {
      ...page,
      items: [],
      elsewhere: [
        { customerId: 'g1', platform: 'google', count: 1 },
        { customerId: 'act_1', platform: 'meta', count: 9 },
      ],
    };
    show();
    expect(
      await screen.findByText(
        '1 rule on another connection of the Google Ads account g1 is not shown: Madison reads its ad accounts through its own connection only. ' +
          '9 rules on another connection of the Meta Ads account act_1 are not shown: Madison reads its ad accounts through its own connection only.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Madison has \d+ checks? of its own/)).toBeNull();
    expect(screen.queryByText("Madison's checks")).toBeNull();
  });

  it('says nothing more when the account has no rule at all', async () => {
    page = { ...page, items: [] };
    show();
    expect(await screen.findByText(/No rules yet/)).toBeTruthy();
    expect(screen.queryByText(/not shown/)).toBeNull();
    expect(screen.queryByText("Madison's checks")).toBeNull();
  });

  it('makes a rule from the form, once the person clicks Create', async () => {
    show();
    const form = await newRuleByHand();
    await userEvent.type(form.getByRole('textbox', { name: /^Name/ }), 'High CPC');
    await userEvent.type(form.getByRole('spinbutton', { name: 'Condition 1: value' }), '2.5');
    expect(sent).toEqual([]);
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/api/rules',
      body: {
        active: true,
        draft: {
          customerId: 'g1',
          name: 'High CPC',
          level: 'campaign',
          every: '1h',
          times: [],
          filters: [],
          match: 'all',
          conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 2.5 }],
          confirmChecks: 1,
        },
      },
    });
  });

  it("keeps the form open with Zernio's reason when it refuses the rule", async () => {
    refusal = { status: 400, body: { error: 'Spend has no such window', param: 'conditions.all[0].window' } };
    showRule();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const form = within(await screen.findByRole('dialog'));
    await userEvent.type(form.getByRole('textbox', { name: /^Name/ }), ' 2');
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText('Spend has no such window')).toBeTruthy();
    expect(sent[0]).toMatchObject({ method: 'PATCH', path: '/api/rules/r1', body: { version: 'v1', draft: { name: 'Spend watch 2' } } });
  });
});

describe('RulesView on a self-hosted install', () => {
  it('only lists the rules, shows a rule as a diagram with a link to edit it in Zernio, and has no control to change one', async () => {
    page = {
      ...page,
      items: [rule(), acting('ask', { id: 'r2', name: 'Raise budget' })],
      own: [rule({ id: 'o1', name: 'Spend pace', active: true, madison: true })],
    };
    approvals = [
      {
        id: 'p1',
        ruleId: 'r2',
        ruleName: 'Raise budget',
        customerId: 'g1',
        platform: 'google',
        approvers: ['owner@example.com'],
        canDecide: true,
        emailed: true,
        expiresAt: '2026-12-15T09:00:00.000Z',
        version: 'seen-1',
        changes: [],
      },
    ];
    fetchMock.mockClear();
    show(true);
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Raise budget/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Create a rule/ }).getAttribute('href')).toBe(ZERNIO_NEW);
    expect(screen.queryByLabelText(/diagram/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Edit in Zernio/ })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    for (const name of [/New rule/, /^Edit /, /Stop all automatic rules/, /Approve/])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Changes' })).toBeNull();
    expect(screen.queryByText(/waits? for/i)).toBeNull();
    await openRow('Raise budget');
    expect(await screen.findByLabelText('Ask for approval: Asks owner@example.com. Waits up to 1 day.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Edit in Zernio/ })).toHaveLength(1);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Rules' }));
    await userEvent.click(screen.getByRole('tab', { name: /Madison's checks/ }));
    await openRow('Spend pace');
    expect(await screen.findByLabelText('Spend pace: diagram')).toBeTruthy();
    const asked = fetchMock.mock.calls.map(([url]) => String(url));
    expect([...new Set(asked)]).toEqual(['/api/setup', '/api/rules']);
    expect(sent).toEqual([]);
  });

  it('shows no read-only note about the key: the page never makes a rule', async () => {
    page = {
      ...page,
      canWrite: false,
      canPause: false,
      readOnlyBecause:
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
    };
    showRule('r1', true);
    expect(await screen.findByLabelText('Spend watch: diagram')).toBeTruthy();
    expect(screen.queryByText(/can only read/)).toBeNull();
  });
});

describe('RulesView after a problem', () => {
  it('says once that Zernio does not answer, and reads every part again on Try again', async () => {
    zernioDown = true;
    suggested = [];
    show();
    await screen.findByText(/^Zernio did not answer/);
    // All three reads have failed by then.
    await waitFor(() => expect(downAnswers).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(screen.getAllByText(/^Zernio did not answer/)).toHaveLength(1));
    zernioDown = false;
    fetchMock.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(/^Zernio did not answer/)).toBeNull());
    const read = fetchMock.mock.calls.map(([url]) => url);
    for (const url of ['/api/rules', '/api/rules/approvals', '/api/rules/suggestions', '/api/rules/options']) expect(read).toContain(url);
    await userEvent.click(await screen.findByRole('button', { name: 'New rule' }));
    expect(await screen.findByRole('dialog', { name: 'New rule' })).toBeTruthy();
  });

  it('says it once on the other tabs and on an open rule, too, so that nobody takes old rules for new ones', async () => {
    page = { ...page, items: [rule()], own: [rule({ id: 'o1', name: 'Spend pace', madison: true })] };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AccountsProvider value={watched}>
          <RulesView />
        </AccountsProvider>
      </QueryClientProvider>,
    );
    await openRow('Spend watch');
    expect(await screen.findByRole('switch', { name: /Spend watch/ })).toBeTruthy();
    zernioDown = true;
    // The options of the form are read when it opens, and fail with the same words.
    client.removeQueries({ queryKey: ['madison', 'rule-options'] });
    await act(() => client.invalidateQueries());
    await userEvent.click(screen.getByRole('button', { name: 'Edit Spend watch' }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getAllByText(/^Zernio did not answer/)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Rules' }));
    for (const name of ["Madison's checks", 'Changes']) {
      await userEvent.click(await screen.findByRole('tab', { name: new RegExp(name) }));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.getAllByText(/^Zernio did not answer/)).toHaveLength(1);
    }
  });

  it('says once that the rule catalogue does not answer, also after a click on New rule, and reads both again on Try again', async () => {
    zernioDown = true;
    down = ['/api/rules/suggestions', '/api/rules/options'];
    page = { ...page, items: [rule()] };
    show();
    expect(await screen.findByText('Spend watch')).toBeTruthy();
    await waitFor(() => expect(downAnswers).toBe(2));
    await waitFor(() => expect(screen.getAllByText(/^Zernio did not answer/)).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'New rule' }));
    await waitFor(() => expect(downAnswers).toBe(3));
    await waitFor(() => expect(screen.getAllByText(/^Zernio did not answer/)).toHaveLength(1));
    zernioDown = false;
    fetchMock.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The panel that the person asked for opens now.
    expect(await screen.findByRole('dialog', { name: 'New rule' })).toBeTruthy();
    const read = fetchMock.mock.calls.map(([url]) => url);
    for (const url of down) expect(read).toContain(url);
  });

  it('has Try again on an open rule that could not be read', async () => {
    zernioDown = true;
    page = { ...page, items: [rule()] };
    showRule();
    await screen.findByText(/^Zernio did not answer/);
    zernioDown = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('switch', { name: /Spend watch/ })).toBeTruthy();
  });

  it('keeps what the person typed when a set-up that could not be read is read again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let slow: Promise<void> = Promise.resolve();
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url !== '/api/setup') return fetchMock(url, init);
      await slow;
      return Response.json({ error: 'not here' }, { status: 404 });
    });
    render(
      <QueryClientProvider client={client}>
        <AccountsProvider value={watched}>
          <RulesView />
        </AccountsProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'New rule' }));
    const words = await screen.findByRole('textbox');
    await userEvent.type(words, 'My words');
    let answer = () => {};
    slow = new Promise((resolve) => (answer = resolve));
    void client.invalidateQueries({ queryKey: ['madison-setup'] });
    await waitFor(() => expect(client.getQueryState(['madison-setup'])?.fetchStatus).toBe('fetching'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    answer();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('My words');
    expect(screen.getByRole('textbox')).toBe(words);
  });

  it('opens the form at the next click when the options could not be read', async () => {
    optionsFail = true;
    show();
    const button = await screen.findByRole('button', { name: 'New rule' });
    await userEvent.click(button);
    expect(await screen.findByText('Zernio did not answer')).toBeTruthy();
    optionsFail = false;
    await userEvent.click(button);
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('says why no form opens when no ad account is switched on', async () => {
    noAccounts = true;
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'New rule' }));
    const why = await screen.findByText(/No ad account is switched on/);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Next to the button, above the list: with many rules the end of the page is out of sight.
    const list = await screen.findByRole('list');
    expect(why.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens a rule with the version Zernio has after a refused save', async () => {
    refusal = { status: 409, body: { error: 'Someone changed this rule' } };
    vi.stubGlobal('confirm', () => true); // discard the edits
    showRule();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const save = async () => {
      const form = within(await screen.findByRole('dialog'));
      await userEvent.type(form.getByRole('textbox', { name: /^Name/ }), '!');
      await userEvent.click(form.getByRole('button', { name: 'Save' }));
      expect(await form.findByText('Someone changed this rule')).toBeTruthy();
    };
    page.items = [rule({ version: 'v2', name: 'Changed by someone' })];
    await save();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Changed by someone' }));
    await save();
    expect(sent.map(({ body }) => body.version)).toEqual(['v1', 'v2']);
  });

  it('opens a rule and its form with the keyboard', async () => {
    show();
    (await screen.findByRole('button', { name: /Spend watch/ })).focus();
    await userEvent.keyboard('{Enter}');
    (await screen.findByRole('button', { name: 'Edit Spend watch' })).focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeTruthy();
    cleanup();
    page.items = [rule({ monitoring: false, draft: null })];
    showRule();
    await screen.findByLabelText(/diagram/);
    expect(screen.queryByRole('button', { name: 'Edit Spend watch' })).toBeNull();
  });
});

describe('a rule that changes ads', () => {
  const pick = async (scope: { getByRole: typeof screen.getByRole }, label: string, option: string) => {
    await userEvent.click(scope.getByRole('combobox', { name: label }));
    await userEvent.click(await screen.findByRole('option', { name: option }));
  };
  const openForm = async () => {
    show();
    const form = await newRuleByHand();
    await userEvent.type(form.getByRole('textbox', { name: /^Name/ }), 'Scale');
    await userEvent.type(form.getByRole('spinbutton', { name: 'Condition 1: value' }), '5');
    return form;
  };

  it("makes a rule at a set time, on the campaigns a filter names, with a condition compared to the usual, in Zernio's shapes", async () => {
    const form = await openForm();
    await userEvent.click(form.getByRole('button', { name: 'Add a filter' }));
    await pick(form, 'Filter 1: comparison', 'does not contain');
    await userEvent.type(form.getByRole('textbox', { name: 'Filter 1: text' }), ' Brand ');
    await userEvent.click(form.getByRole('button', { name: 'Compare with…' }));
    await pick(form, 'Condition 1: compared to', '× its usual');
    await pick(form, 'Check', 'At a set time');
    await userEvent.clear(form.getByRole('textbox', { name: /^At/ }));
    await userEvent.type(form.getByRole('textbox', { name: /^At/ }), '7:00');
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    expect(await form.findByText('Write the time as 06:00.')).toBeTruthy();
    await userEvent.clear(form.getByRole('textbox', { name: /^At/ }));
    await userEvent.type(form.getByRole('textbox', { name: /^At/ }), '07:00');
    await pick(form, 'When the conditions are true', 'Pause');
    await userEvent.type(form.getByRole('spinbutton', { name: /^Changes of each one at most, ever/ }), '1');
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({
      active: false,
      draft: {
        every: null,
        times: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '07:00' }],
        filters: [{ field: 'name', op: 'not_contains', value: 'Brand' }],
        conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 5, compareTo: 'usual' }],
        change: { step: { type: 'ads.pause' }, approval: 'ask', cooldown: '1d', maxChangesPerDay: 5, maxChangesPerObject: 1 },
      },
    });
  });

  it('asks first by default, needs the amount it stops at, and is saved off', async () => {
    const success = vi.spyOn(toast, 'success');
    page.items = [rule({ active: false })];
    const form = await openForm();
    await pick(form, 'When the conditions are true', 'Increase or decrease the daily budget');
    expect(form.queryByRole('switch', { name: /Turn on after saving/ })).toBeNull();
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    expect(sent).toEqual([]);
    await userEvent.type(form.getByRole('spinbutton', { name: /^Stop at this amount/ }), '5');
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({
      active: false,
      draft: {
        change: {
          step: { type: 'ads.change_budget', direction: 'decrease', percent: 10, limit: 5 },
          approval: 'ask',
          cooldown: '1d',
          maxChangesPerDay: 5,
        },
      },
    });
    expect(sent[0].body).not.toHaveProperty('automaticConfirmed');
    // The list has no switch: it is in the rule.
    await waitFor(() =>
      expect(success.mock.calls.map(([text]) => text)).toContain('Rule saved, paused. Open it on the Rules page to turn it on.'),
    );
    success.mockRestore();
  });

  it('changes ads without asking only after a second confirmation', async () => {
    const form = await openForm();
    await pick(form, 'When the conditions are true', 'Pause');
    await pick(form, 'Before each change', 'Change ads automatically');
    await userEvent.click(await screen.findByRole('button', { name: 'Keep asking me' }));
    expect(form.queryByText('Nobody approves the changes of this rule.')).toBeNull();
    await pick(form, 'Before each change', 'Change ads automatically');
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, change ads automatically' }));
    expect(await form.findByText('Nobody approves the changes of this rule.')).toBeTruthy();
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({
      active: false,
      automaticConfirmed: true,
      draft: { change: { step: { type: 'ads.pause' }, approval: 'automatic' } },
    });
  });

  it('is turned on only from the screen that shows what it would change, with the version of that screen', async () => {
    page.items = [acting('automatic')];
    review = reviewOf(acting('automatic', { version: 'v2' }));
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('No person approves each change')).toBeTruthy();
    for (const text of [
      /It runs in Zernio, also when Madison is off\.$/,
      /Raises the daily budget by 20%, stopping at 80/,
      /At most 3 changes a day in total, and 1 day between/,
      '1 of 3 match: Brand.',
      /It would have made 12 changes/,
      /Brand: Set a fixed daily budget: 10 EUR to 12 EUR/,
    ])
      expect(dialog.getByText(text)).toBeTruthy();
    expect(sent).toEqual([]);
    const turnOn = dialog.getByRole<HTMLButtonElement>('button', { name: 'Turn on, change ads without asking' });
    await waitFor(() => expect(turnOn.disabled).toBe(false));
    await userEvent.click(turnOn);
    await waitFor(() =>
      expect(sent).toEqual([{ method: 'POST', path: '/api/rules/r1/status', body: { customerId: 'g1', active: true, version: 'v2' } }]),
    );
  });

  it('shows the signs in a name that nobody sees before the rule is turned on', async () => {
    const name = 'Spend\u202E watch';
    const plain = reviewOf(acting('ask', { name }));
    page.items = [acting('ask', { name })];
    review = {
      ...plain,
      rule: { ...plain.rule, draft: { ...plain.rule.draft!, filters: [{ field: 'name', op: 'contains', value: 'Bra\u200Bnd' }] } },
      now: { ...plain.now, names: ['Bra\u2066nd'] },
      past: { ...plain.past, changes: plain.past.changes.map((change) => ({ ...change, name: 'Bra\u00ADnd' })) },
    };
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: /: on$/ }));
    const panel = await screen.findByRole('dialog', { name: 'Turn on "Spend[U+202E] watch"?' });
    await within(panel).findByText('1 of 3 match: Bra[U+2066]nd.');
    for (const shown of ['name contains "Bra[U+200B]nd"', 'Bra[U+00AD]nd: Set a fixed daily budget'])
      expect(panel.textContent).toContain(shown);
  });

  it('names its ad account, with the id when Madison watches two of the platform', async () => {
    page.items = [acting('ask')];
    review = reviewOf(acting('ask'));
    watched = [
      { customerId: 'g1', platform: 'google', currency: 'EUR' },
      { customerId: 'g2', platform: 'google', currency: 'EUR' },
    ];
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    expect(await within(await screen.findByRole('dialog')).findByText(/^Google Ads g1\. .*Every hour\./)).toBeTruthy();
  });

  it('cannot be closed while it is turned on, and says at the button why Zernio refused', async () => {
    let answer = () => {};
    holdStatus = new Promise((resolve) => (answer = resolve));
    refusal = { status: 409, body: { error: 'Someone changed this rule' } };
    page.items = [acting('ask')];
    review = reviewOf(acting('ask'));
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    const panel = await screen.findByRole('dialog');
    const turnOn = await within(panel).findByRole<HTMLButtonElement>('button', { name: 'Turn on' });
    const body = panel.querySelector<HTMLElement>('[data-slot="drawer-body"]')!;
    // The keys that scroll work at once, and the buttons are in the foot, as in every panel.
    expect(body.contains(document.activeElement)).toBe(true);
    expect(body.contains(turnOn)).toBe(false);
    await waitFor(() => expect(turnOn.disabled).toBe(false));
    // A text longer than the panel: the button shows the next part until the end, and a double click turns nothing on.
    Object.defineProperties(body, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
    fireEvent.scroll(body);
    expect(turnOn.disabled).toBe(false);
    expect(within(panel).getByRole('button', { name: 'Show the rest' })).toBe(turnOn);
    turnOn.focus();
    fireEvent.click(turnOn);
    // No line is jumped over, and the focus stays for the next press.
    expect(body.scrollTop).toBe(340);
    fireEvent.scroll(body);
    expect(within(panel).getByRole('button', { name: 'Show the rest' })).toBe(turnOn);
    expect(document.activeElement).toBe(turnOn);
    fireEvent.click(turnOn);
    fireEvent.scroll(body);
    expect(within(panel).getByRole('button', { name: 'Turn on' })).toBe(turnOn);
    expect(turnOn.disabled).toBe(true);
    expect(body.contains(document.activeElement)).toBe(true);
    fireEvent.click(turnOn);
    await waitFor(() => expect(turnOn.disabled).toBe(false));
    expect(sent).toHaveLength(0);
    await userEvent.click(turnOn);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(within(panel).getByText('Turning on the rule…')).toBeTruthy();
    // Not on a button that is off now: Tab would leave the panel from there.
    expect(body.contains(document.activeElement)).toBe(true);
    body.scrollTop = 0;
    await userEvent.keyboard('{Escape}');
    expect((within(panel).getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('dialog')).toBe(panel);
    answer();
    const why = await within(panel).findByRole('alert');
    expect(why.textContent).toContain('Someone changed this rule');
    // The last line of the text, in sight next to the buttons.
    expect(body.scrollTop).toBe(900);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('names who approves, and stays off when the preview fails', async () => {
    page.items = [acting('ask')];
    review = reviewOf(acting('ask'));
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    expect(await screen.findByText(/owner@example.com can approve/)).toBeTruthy();
    cleanup();
    review = null;
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    expect(await screen.findByText('Zernio does not replay this rule')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement).disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('says when Zernio could not work out what the rule would have changed', async () => {
    page.items = [acting('automatic')];
    const known = reviewOf(acting('automatic'));
    review = { ...known, past: { ...known.past, total: 0, unknown: 4, changes: [] } };
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    expect(await screen.findByText(/could not work out 4 changes/)).toBeTruthy();
    expect(screen.getByText('It found no other change.')).toBeTruthy();
  });

  it('does not say that nothing would have changed when Zernio cannot replay the conditions', async () => {
    const rule = acting('automatic');
    page.items = [rule];
    const known = reviewOf({ ...rule, draft: { ...rule.draft!, confirmChecks: 3 } });
    review = { ...known, past: { ...known.past, total: 0, blind: true, changes: [] } };
    showRule();
    await userEvent.click(await screen.findByRole('switch', { name: 'Spend watch: on' }));
    expect(await screen.findByText(/has no past numbers for some of these conditions/)).toBeTruthy();
    expect(screen.getByText(/The replay found no change\..*the rule can still change ads\./)).toBeTruthy();
    expect(screen.getByText(/Every hour\. It acts after 3 checks in a row\./)).toBeTruthy();
  });

  it('keeps the change when the level changes, and does not save it on a level that has no such change', async () => {
    page.items = [acting('ask', { approvers: ['someone@example.com'] })];
    showRule();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const form = within(await screen.findByRole('dialog'));
    expect(form.getByText(/someone@example.com can approve/)).toBeTruthy();
    await pick(form, 'Watch', 'Keywords');
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    expect(await form.findByText(/This level does not have this change/)).toBeTruthy();
    expect(sent).toEqual([]);
    await pick(form, 'Watch', 'Campaigns');
    await userEvent.type(form.getByRole('textbox', { name: /^Name/ }), ' 2');
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ draft: { level: 'campaign', conditions: rule().draft!.conditions, change: CHANGE } });
  });

  it('has the switch only while a rule changes ads without asking, or when the rules were not read', async () => {
    const button = () => screen.queryByRole('button', { name: 'Stop all automatic rules' });
    page.stopNeeded = false;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(false, client);
    expect(await screen.findByRole('button', { name: 'New rule' })).toBeTruthy();
    expect(await screen.findByText('Spend watch')).toBeTruthy();
    expect(button()).toBeNull();
    const readAgain = () => act(() => client.refetchQueries({ queryKey: RULES_KEY }));
    // Somebody turns one on while the page is open: the next read of the list brings the switch.
    page = { ...page, stopNeeded: true };
    await readAgain();
    await waitFor(() => expect(button()).toBeTruthy());
    page = { ...page, stopNeeded: false };
    await readAgain();
    await waitFor(() => expect(button()).toBeNull());
    // The list of before stays on the page, and says nothing of now.
    rulesFail = true;
    await readAgain();
    await waitFor(() => expect(button()).toBeTruthy());
    cleanup();
    // Nothing was ever read.
    show();
    expect(await screen.findByRole('button', { name: 'Stop all automatic rules' })).toBeTruthy();
  });

  it('has the switch while Zernio is slow, and while the page reads again after a first read that failed', async () => {
    const button = () => screen.queryByRole('button', { name: 'Stop all automatic rules' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const readAgain = () => void client.refetchQueries({ queryKey: RULES_KEY });
    page.stopNeeded = false;
    let answer = () => {};
    const hold = () => (holdRules = new Promise((resolve) => (answer = resolve)));
    hold();
    rulesFail = true;
    show(false, client);
    await waitFor(() => expect(client.getQueryState(RULES_KEY)?.fetchStatus).toBe('fetching'));
    expect(button()).toBeNull();
    await waitFor(() => expect(button()).toBeTruthy(), { timeout: 5_000 });
    answer();
    await waitFor(() => expect(client.getQueryState(RULES_KEY)?.status).toBe('error'));
    expect(button()).toBeTruthy();
    // The next read runs, and nothing was ever read.
    hold();
    act(readAgain);
    await waitFor(() => expect(client.getQueryState(RULES_KEY)).toMatchObject({ status: 'pending', fetchStatus: 'fetching' }));
    expect(button()).toBeTruthy();
    rulesFail = false;
    answer();
    await waitFor(() => expect(button()).toBeNull());
    // An answer that does not say it leaves the switch.
    delete (page as Partial<typeof page>).stopNeeded;
    act(readAgain);
    await waitFor(() => expect(button()).toBeTruthy());
  }, 15_000);

  it('keeps the names of the rules that are still on, also when the list says that none is', async () => {
    stopped = { stopped: [], failed: ['Night budget'], unsure: null };
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop all automatic rules' }));
    page = { ...page, stopNeeded: false };
    await userEvent.click(await screen.findByRole('button', { name: 'Stop them all' }));
    expect(await screen.findByText('Night budget')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows the signs that nobody sees in the name of a rule that is still on', async () => {
    stopped = { stopped: [], failed: ['Night\u200B budget'], unsure: null };
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop all automatic rules' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop them all' }));
    expect(await screen.findByText('Night[U+200B] budget')).toBeTruthy();
  });

  it('stops with one switch, after a click, and the names of the rules that are still on stay on the screen', async () => {
    stopped = { stopped: ['a'], failed: ['Night budget'], unsure: 'Madison could not read all rules in Zernio.' };
    const renewed = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop all automatic rules' }));
    expect(sent).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Stop them all' }));
    expect(
      await screen.findByText(
        /^Paused 1 automatic rule\. Madison could not read all rules in Zernio\. These rules can still change your ads\./,
      ),
    ).toBeTruthy();
    expect(within(screen.getByRole('dialog', { name: 'Automatic rules can still be on' })).getByText('Night budget')).toBeTruthy();
    refusal = { status: 502, body: { error: 'Zernio did not answer' } };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // Only what is true after this try, and once.
    expect(await screen.findByText('Zernio did not answer These rules, and maybe others, can still change your ads:')).toBeTruthy();
    expect(screen.queryByText(/Paused 1 automatic rule|could not read all rules/)).toBeNull();
    expect(screen.getByText('Night budget')).toBeTruthy();
    // With the X.
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    // The count in Settings too.
    expect(renewed).toHaveBeenCalledWith({ queryKey: RULES_ON_KEY });
    renewed.mockRestore();
    // A new try keeps this on the screen until it has its answer.
    let release = () => {};
    holdStop = new Promise((resolve) => (release = resolve));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(screen.getByText('Zernio did not answer These rules, and maybe others, can still change your ads:')).toBeTruthy();
    holdStop = null;
    release();
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Try again' }).disabled).toBe(false));
    refusal = null;
    stopped = { stopped: ['Night budget'], failed: [], unsure: null };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.map(({ path }) => path)).toEqual(Array(4).fill('/api/rules/stop-automatic'));
  });

  it('never says that all are off when Madison is not sure, and offers another try', async () => {
    const unsure = 'Madison is not sure that all automatic rules are off: Zernio gave no clear answer.';
    stopped = { stopped: [], failed: ['Night budget'], unsure };
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop all automatic rules' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop them all' }));
    expect(await screen.findByText('Night budget')).toBeTruthy();
    // The second try pauses the rule: its name goes, and the doubt stays.
    stopped = { stopped: ['Night budget'], failed: [], unsure };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(`Paused 1 automatic rule. ${unsure} Try again, or pause your rules in Zernio.`)).toBeTruthy();
    expect(screen.queryByText('Night budget')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Automatic rules can still be on' })).toBeTruthy();
    stopped = { stopped: [], failed: [], unsure: null };
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('a rule that Madison cannot read', () => {
  it('leaves the others on the page, which names it', async () => {
    page.notShown = 'Madison cannot read these rules, look at them in Zernio: Odd rule.';
    show();
    expect(await screen.findByText(/look at them in Zernio: Odd rule/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
    cleanup();
    page.items = [];
    show();
    expect(await screen.findByText(/look at them in Zernio: Odd rule/)).toBeTruthy();
    expect(screen.queryByText('No rules yet')).toBeNull();
  });
});

describe('the changes that wait for a person', () => {
  const held = (overrides: Partial<RuleApproval> = {}): RuleApproval => ({
    id: 'p1',
    ruleId: 'r1',
    ruleName: 'Spend watch',
    customerId: 'g1',
    platform: 'google',
    approvers: ['owner@example.com'],
    canDecide: true,
    emailed: true,
    expiresAt: '2026-12-15T09:00:00.000Z',
    version: 'seen-1',
    changes: [{ id: 'c1-0', name: 'Brand', type: 'ads.set_budget', from: 50, to: 40, money: true, others: [] }],
    ...overrides,
  });

  it('are approved after a look at what changes, and rejected at a click', async () => {
    page.items = [acting('ask')];
    approvals = [held()];
    outcome = { done: true, results: [{ name: 'Brand', status: 'applied', reason: null }] };
    show();
    expect(await screen.findByText('Brand: Set a fixed daily budget: 50 to 40')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Brand: Set a fixed daily budget: 50 to 40')).toBeTruthy();
    expect(sent).toEqual([]);
    await userEvent.click(dialog.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(({ path, body }) => [path, body.decision, body.customerId])).toEqual([
      ['/api/rules/r1/approvals/p1', 'approve', 'g1'],
      ['/api/rules/r1/approvals/p1', 'reject', 'g1'],
    ]);
    expect(sent[0].body.requestId).not.toBe(sent[1].body.requestId);
    expect(sent[0].body.version).toBe('seen-1');
  });

  it('show each value that a change holds, in the list and before the approval', async () => {
    watched = [{ customerId: 'g1', platform: 'google', currency: 'EUR' }];
    page.items = [acting('ask')];
    const [change] = held().changes;
    const others = [
      { name: 'bidAmount', from: 1, to: 2.5, money: true },
      { name: 'status', from: null, to: 'ACTIVE', money: false },
      { name: 'bidStrategy', from: 'COST_CAP', to: null, money: false },
      { name: 'strategyType', from: 'TARGET_CPA', to: 'TARGET_CPA', money: false },
    ];
    approvals = [held({ changes: [{ ...change!, others }] })];
    show();
    const text =
      'Brand: Set a fixed daily budget: 50 EUR to 40 EUR, bid amount: 1 EUR to 2.50 EUR, status: Active, bid strategy now: Maximize conversions with a target CPA, strategy type stays Target CPA';
    expect(await screen.findByText(text)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(within(await screen.findByRole('dialog')).getByText(text)).toBeTruthy();
  });

  it('say the bid strategy of Meta in the words of Meta, and keep a name as it is written', async () => {
    watched = [{ customerId: 'm1', platform: 'meta', currency: 'USD' }];
    page.items = [acting('ask')];
    const others = [
      { name: 'bidStrategy', from: 'LOWEST_COST_WITH_BID_CAP', to: 'COST_CAP', money: false },
      { name: 'name', from: 'SALES_2026', to: 'SALES_2027', money: false },
    ];
    approvals = [
      held({
        customerId: 'm1',
        platform: 'meta',
        changes: [{ id: 'c1-0', name: 'BRAND_ES', type: 'ads.set_bid', from: 1, to: 2, money: true, others }],
      }),
    ];
    show();
    expect(
      await screen.findByText(
        'BRAND_ES: Set a fixed bid cap: 1 USD to 2 USD, bid strategy: Bid cap to Cost per result goal, name: SALES_2026 to SALES_2027',
      ),
    ).toBeTruthy();
  });

  it('say in plain words why a change was not made', () => {
    expect(
      ['portfolio_bid_strategy', 'daily_limit_reached', 'no_target_cpa', 'a_new_code', 'The ad set is archived.'].map(reasonLabel),
    ).toEqual([
      'Its target is in a portfolio bid strategy',
      'The rule reached its limit of changes for the day',
      'It has no target CPA',
      'a new code',
      'The ad set is archived.',
    ]);
  });

  it('show an amount with all its decimals, and the signs of a name that do not show', async () => {
    watched = [{ customerId: 'g1', platform: 'google', currency: 'USD' }];
    page.items = [acting('ask')];
    approvals = [
      held({ changes: [{ id: 'c1-0', name: 'Brand\u202E', type: 'ads.set_bid', from: 0.121, to: 0.124, money: true, others: [] }] }),
    ];
    show();
    expect(await screen.findByText('Brand[U+202E]: Set a fixed bid cap: 0.121 USD to 0.124 USD')).toBeTruthy();
  });

  it('name the currency of the ad account of each request, in the list and in the question', async () => {
    watched = [
      { customerId: 'g1', platform: 'google', currency: 'EUR' },
      { customerId: 'm1', platform: 'meta', currency: 'USD' },
    ];
    page.items = [acting('ask')];
    approvals = [
      held(),
      held({
        id: 'p2',
        customerId: 'm1',
        platform: 'meta',
        canDecide: false,
        changes: [{ id: 'c2-0', name: 'Sale', type: 'ads.set_budget', from: 5, to: 7.5, money: true, others: [] }],
      }),
    ];
    show();
    expect(await screen.findByText('Brand: Set a fixed daily budget: 50 EUR to 40 EUR')).toBeTruthy();
    expect(screen.getByText('Sale: Set a fixed daily budget: 5 USD to 7.50 USD')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Brand: Set a fixed daily budget: 50 EUR to 40 EUR')).toBeTruthy();
  });

  it.each<[string, ApprovalOutcome, RegExp]>([
    ['Zernio did not say yet what it changed', { done: false, results: [] }, /did not say yet what it changed/],
    [
      'a change was left out',
      { done: true, results: [{ name: 'Brand', status: 'skipped', reason: 'automation_off' }] },
      /0 of 1 changes made\. Brand: The rule was off/,
    ],
  ])('are no success when %s', async (_name, answer, text) => {
    const warning = vi.spyOn(toast, 'warning');
    const success = vi.spyOn(toast, 'success');
    page.items = [acting('ask')];
    approvals = [held()];
    outcome = answer;
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringMatching(text), expect.anything()));
    expect(success).not.toHaveBeenCalled();
    warning.mockRestore();
    success.mockRestore();
  });

  it('keep the dialog open with the reason when the approval is refused', async () => {
    page.items = [acting('ask')];
    approvals = [held()];
    refusal = { status: 409, body: { error: 'Nobody needs to decide this any more: it is expired.' } };
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = within(await screen.findByRole('dialog'));
    approvals = []; // The next read of the list no longer has it.
    await userEvent.click(dialog.getByRole('button', { name: 'Approve' }));
    expect(await dialog.findByText(/it is expired/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Waiting for approval')).toBeNull());
    expect(dialog.getByText(/it is expired/)).toBeTruthy();
  });

  it('have no buttons for a person who is not an approver', async () => {
    page.items = [acting('ask')];
    approvals = [held({ canDecide: false, emailed: false })];
    show();
    expect(await screen.findByText(/owner@example.com can decide/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('tell an approver who cannot decide here where to decide', async () => {
    page.items = [acting('ask')];
    approvals = [held({ canDecide: false })];
    show();
    expect(await screen.findByText(/You decide this with the link in Zernio's email/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('still show when the rules cannot be read, with the rules that were not read in full', async () => {
    rulesFail = true;
    approvals = [held()];
    unread = ['Other rule'];
    allRules = false;
    show();
    expect(await screen.findByText(/more changes can wait for approval/)).toBeTruthy();
    expect(await screen.findByText('Waiting for approval')).toBeTruthy();
    expect(
      screen.getByText(notice(/Not every change that waits for approval could be read\. Look in Zernio for: Other rule/)),
    ).toBeTruthy();
    expect(screen.getByText('Zernio did not answer')).toBeTruthy();
    // The rules are read again, slowly: the changes stay.
    let reads = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url !== '/api/rules') return fetchMock(url, init);
      reads += 1;
      return new Promise<Response>(() => {});
    });
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
    focusManager.setFocused(undefined);
  });
});

describe('the log of changes', () => {
  const entry = (overrides: Partial<RuleLogEntry> = {}): RuleLogEntry => ({
    id: 'c1-0',
    ruleId: 'r1',
    ruleName: 'Night budget',
    customerId: 'g1',
    platform: 'google',
    name: 'Brand',
    type: 'ads.set_budget',
    status: 'applied',
    reason: null,
    from: 50,
    to: 40,
    money: true,
    currency: 'EUR',
    createdAt: '2026-12-13T09:00:00.000Z',
    canUndo: true,
    ...overrides,
  });

  it('shows the old and the new value, reads older ones, and undoes one after a confirmation', async () => {
    log = {
      '/api/rules/changes': { items: [entry()], nextCursor: 'older' },
      '/api/rules/changes?cursor=older': {
        items: [entry({ id: 'c0-0', name: 'Generic', status: 'skipped', reason: 'at_limit', to: null, canUndo: false })],
        nextCursor: null,
      },
    };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('Set a fixed daily budget: 50 EUR to 40 EUR. Rule: Night budget')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show older changes' }));
    expect(await screen.findByText('It was at the limit already')).toBeTruthy();
    expect(screen.getByText('Set a fixed daily budget, was 50 EUR. Rule: Night budget')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo the change of Generic' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Undo the change of Brand' }));
    expect(sent).toEqual([]);
    expect(await screen.findByText(/"Brand" goes back from 40 EUR to 50 EUR\./)).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo it' }));
    await waitFor(() =>
      expect(sent).toEqual([
        { method: 'POST', path: '/api/rules/changes/c1-0/undo', body: { ruleId: 'r1', createdAt: '2026-12-13T09:00:00.000Z' } },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the signs in a name that nobody sees, in the list and in the question before an undo', async () => {
    log = { '/api/rules/changes': { items: [entry({ name: 'Bra\u202End', ruleName: 'Night\u200B budget' })], nextCursor: null } };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('Bra[U+202E]nd')).toBeTruthy();
    expect(screen.getByText(/Rule: Night\[U\+200B\] budget$/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Undo the change of Bra[U+202E]nd' }));
    expect(await screen.findByText(/"Bra\[U\+202E\]nd" goes back from 40 EUR to 50 EUR\./)).toBeTruthy();
  });

  it('has no Undo for a person who may not approve, and says whom to ask', async () => {
    role = 'member';
    page.canChangeAds = false;
    log = { '/api/rules/changes': { items: [entry()], nextCursor: null } };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText(/let you undo a change/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo the change of Brand' })).toBeNull();
  });

  it('has the Undo for a teammate who may approve, who may not edit a rule that changes ads', async () => {
    role = 'approver';
    page.canChangeAds = false;
    log = { '/api/rules/changes': { items: [entry()], nextCursor: null } };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    expect(await screen.findByRole('button', { name: 'Undo the change of Brand' })).toBeTruthy();
    expect(screen.queryByText(/let you undo a change/)).toBeNull();
  });

  it('shows a person who only views each rule with no button and no switch, and one line with whom to ask', async () => {
    role = 'viewer';
    page.canChangeAds = false;
    page.canDelete = false;
    showRule();
    expect(await screen.findByText(/let you change rules/)).toBeTruthy();
    expect(await screen.findByText(/^Madison reads this rule's alerts/)).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toEqual([]);
    for (const name of [/New rule/, /^Edit/, /^Delete/, /Stop/, /Create in Zernio/])
      expect(screen.queryByRole('button', { name, hidden: true })).toBeNull();
  });

  it('keeps the decimals of large amounts', async () => {
    log = { '/api/rules/changes': { items: [entry({ from: 1250.5, to: 1251.4 })], nextCursor: null } };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText(/1,250\.50 EUR to 1,251\.40 EUR/)).toBeTruthy();
  });

  it("keeps the dialog open with Zernio's reason when it refuses the undo", async () => {
    log = { '/api/rules/changes': { items: [entry()], nextCursor: null } };
    refusal = { status: 409, body: { error: 'This change was already undone.' } };
    show();
    await userEvent.click(await screen.findByRole('tab', { name: 'Changes' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo the change of Brand' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo it' }));
    expect(await screen.findByText('This change was already undone.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo it' })).toBeTruthy();
  });
});

describe('the rule form', () => {
  it('gives back the draft it was opened with', () => {
    const atTimes = rule({
      draft: {
        ...acting('ask').draft!,
        every: null,
        times: [{ days: ['fri', 'mon'], at: '06:30' }],
        filters: [{ field: 'goal', op: 'equals', value: 'LEADS' }],
        conditions: [{ metric: 'spend', window: 'today', op: '>=', value: 3, compareTo: 'usual_deviation' }],
        change: { ...CHANGE, step: { type: 'ads.activate' }, maxChangesPerObject: 2 },
      },
    });
    for (const saved of [rule(), acting('ask'), acting('automatic'), atTimes])
      expect(draftOf(initialForm({ rule: saved, account: GOOGLE }))).toEqual(saved.draft);
  });

  it('refuses a metric or days that only another level has, and keeps what a person wrote in Zernio', () => {
    const problem = (condition: { metric: string; window: string }, level: string) =>
      conditionsProblem({
        values: { ...initialForm({ rule: rule(), account: GOOGLE }), level, conditions: [{ ...condition, op: '>', value: 5 }] },
        accounts: OPTIONS.accounts,
      });
    expect(problem({ metric: 'spend', window: 'today' }, 'keyword')).toContain('cannot use "Spend (today)"');
    expect(problem({ metric: 'clicks', window: 'last_3d' }, 'keyword')).toContain('cannot use');
    expect(problem({ metric: 'clicks', window: '8_to_2_days_ago' }, 'keyword')).toBeNull();
    expect(problem({ metric: 'spend', window: 'last_3d' }, 'campaign')).toBeNull();
  });

  it('refuses a comparison or a filter field that the level does not have', () => {
    const form = initialForm({ rule: rule(), account: GOOGLE });
    const compared = (compareTo: RuleComparedTo, level: string, metric = 'spend') =>
      conditionsProblem({
        values: { ...form, level, conditions: [{ metric, window: 'yesterday', op: '>', value: 1, compareTo }] },
        accounts: OPTIONS.accounts,
      });
    expect(compared('usual', 'campaign')).toBeNull();
    expect(compared('campaign', 'campaign')).toContain('cannot compare "Spend" ');
    expect(compared('campaign', 'keyword', 'clicks')).toBeNull();
    expect(compared('usual', 'keyword', 'clicks')).toContain('Pick another comparison.');
    const google = OPTIONS.accounts[0].options;
    expect(filtersProblem({ level: 'keyword', filters: [{ field: 'campaign_name', op: 'contains', value: 'Brand' }] }, google)).toBeNull();
    expect(filtersProblem({ level: 'keyword', filters: [{ field: 'goal', op: 'contains', value: 'LEADS' }] }, google)).toContain(
      'cannot be filtered by',
    );
    expect(filtersProblem({ level: 'keyword', filters: [{ field: 'goal', op: 'contains', value: ' ' }] }, google)).toBeNull();
  });

  it('checks a rank, days a person wrote and what goes together, in groups too, before Zernio does', () => {
    const form = initialForm({ rule: rule(), account: GOOGLE });
    const problem = (condition: Partial<ConditionValues>) =>
      conditionsProblem({
        values: {
          ...form,
          conditions: [
            { metric: 'spend', window: 'last_3d', op: '>', value: 1 },
            { match: 'any', conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 1, ...condition }] },
          ],
        },
        accounts: OPTIONS.accounts,
      });
    expect(problem({})).toBeNull();
    expect(problem({ op: 'top', value: 3 })).toBeNull();
    expect(problem({ op: 'top', value: 2.5 })).toContain('whole number from 1 to 100');
    expect(problem({ op: 'bottom', value: 0 })).toContain('whole number from 1 to 100');
    expect(problem({ value: null })).toContain('a value of 0 or more');
    expect(problem({ window: '14_to_8_days_ago', compareTo: 'last_3d' })).toBeNull();
    expect(problem({ window: '2_to_8_days_ago' })).toContain('from 14 to 8 days ago');
    expect(problem({ compareTo: '95_to_8_days_ago' })).toContain('from 14 to 8 days ago');
    // Zernio's own rules: today is not over, so it has no usual yet.
    expect(problem({ window: 'today', compareTo: 'usual' })).toContain('cannot be read or compared this way');
    expect(problem({ of: 'usual' })).toBeNull();
    // A rank kept from a rule on campaigns is not one that keywords have.
    expect(
      conditionsProblem({
        values: { ...form, level: 'keyword', conditions: [{ metric: 'clicks', window: 'today', op: 'top', value: 3 }] },
        accounts: OPTIONS.accounts,
      }),
    ).toBe('Keywords cannot use "in the top". Pick another comparison.');
    // An empty group is left out at the save, so the rule's own condition is enough; with nothing at all, the form says so.
    expect(conditionsProblem({ values: { ...form, conditions: [{ match: 'any', conditions: [] }] }, accounts: OPTIONS.accounts })).toBe(
      'Add a condition.',
    );
  });

  it('finds the field of a refusal, and none for a path it does not know', () => {
    expect(fieldErrorOf({ message: 'no', param: 'trigger.every' })).toEqual({ every: 'no' });
    expect(fieldErrorOf({ message: 'no', param: 'draft.conditions.0.value' })).toEqual({ conditions: 'no' });
    expect(fieldErrorOf({ message: 'no', param: 'draft.change.cooldown' })).toEqual({ cooldown: 'no' });
    expect(fieldErrorOf({ message: 'no', param: 'steps[1].max' })).toEqual({ limit: 'no' });
    expect(fieldErrorOf({ message: 'no', param: 'orTriggers' })).toBeNull();
  });

  it('writes what a rule looks at, when it checks and its limits in words', () => {
    const filters: RuleFilter[] = [{ field: 'campaign_name', op: 'contains', value: 'Brand' }];
    expect(ruleSubject({ level: 'ad', filters })).toBe('Ads with campaign name contains "Brand"');
    expect(ruleSubject({ level: 'campaign', filters: [] })).toBe('Campaigns');
    expect([everyLabel('15m'), everyLabel('1d'), everyLabel('odd')]).toEqual(['Every 15 minutes', 'Every day', 'odd']);
    expect(limitsSentence({ ...CHANGE, maxChangesPerObject: 1 })).toContain(', 1 change of each one in the whole life of the rule,');
    expect(scheduleLabel({ every: null, times: [{ days: ['mon', 'wed', 'fri'], at: '06:30' }] })).toBe(
      'On Monday, Wednesday and Friday at 06:30',
    );
    expect(scheduleLabel({ every: null, times: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], at: '06:00' }] })).toBe(
      'Every day at 06:00',
    );
  });
});

describe('RulesView with its whole form', () => {
  const madisonRule = (): UserRule => rule({ id: 'o1', name: 'Spend pace', active: true, madison: true });

  it('has no Delete for a person who may not delete (a member of a cloud workspace)', async () => {
    page = { ...page, canDelete: false };
    showRule('r1');
    expect(await screen.findByRole('button', { name: 'Edit Spend watch' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
  });

  it('shows the signs in the name of a rule that nobody sees, in the list, in the open rule and before a delete', async () => {
    const name = 'Spend\u202E watch';
    const shown = 'Spend[U+202E] watch';
    page.items = [rule({ name })];
    const list = show();
    expect(await screen.findByText(shown)).toBeTruthy();
    list.unmount();
    showRule('r1');
    expect(await screen.findByText(shown)).toBeTruthy();
    for (const button of ['Edit', 'Duplicate']) expect(screen.getByRole('button', { name: `${button} ${shown}` })).toBeTruthy();
    expect(screen.getByRole('switch', { name: `${shown}: on` })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: `Delete ${shown}` }));
    expect(await within(await screen.findByRole('dialog')).findByText(`Delete "${shown}"?`)).toBeTruthy();
  });

  it('deletes a rule after a question that names it, and goes back to the list', async () => {
    showRule('r1');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Spend watch' }));
    const question = within(await screen.findByRole('dialog'));
    expect(question.getByText('Delete "Spend watch"?')).toBeTruthy();
    expect(question.getByText(/It stops running and is removed from Zernio. The changes it already made to your ads stay./)).toBeTruthy();
    await userEvent.click(question.getByRole('button', { name: 'Keep it' }));
    expect(sent).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Delete Spend watch' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(sent).toEqual([{ method: 'DELETE', path: '/api/rules/r1?customerId=g1', body: {} }]));
    await waitFor(() => expect(url.get()).toBe(''));
  });

  it('keeps the question open with the reason when Zernio refuses the delete', async () => {
    refusal = { status: 403, body: { error: 'Zernio refused this: This key may not delete.' } };
    showRule('r1');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Spend watch' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete rule' }));
    expect(await within(await screen.findByRole('dialog')).findByText('Zernio refused this: This key may not delete.')).toBeTruthy();
    expect(url.get()).toBe('rule=r1');
  });

  it('opens a copy of a rule in the form, as a new rule that is paused', async () => {
    showRule('r1');
    await userEvent.click(await screen.findByRole('button', { name: 'Duplicate Spend watch' }));
    const form = within(await screen.findByRole('dialog'));
    expect(form.getByText('New rule')).toBeTruthy();
    expect((form.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe('Spend watch (copy)');
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: '/api/rules',
      body: { active: false, draft: { name: 'Spend watch (copy)', level: 'campaign', every: '1h', confirmChecks: 2 } },
    });
  });

  it('gives no copy of a rule with a hold or critical condition, which the form cannot hold', async () => {
    page.items = [
      rule({
        diagram: diagramOf({
          ...BODY,
          alert: { confirmChecks: 2, hold: { all: [{ metric: 'spend', window: 'today', op: '<', value: 5 }] } },
        }),
      }),
    ];
    showRule('r1');
    expect(await screen.findByRole('button', { name: 'Edit Spend watch' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Duplicate Spend watch' })).toBeNull();
  });

  it("opens one of Madison's own rules like any rule, says so in the form, and warns before it is deleted", async () => {
    page = { ...page, items: [], own: [madisonRule()] };
    showRule('o1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend pace' }));
    const form = within(await screen.findByRole('dialog'));
    expect(form.getByText('Madison made this rule. Its checks follow your changes.')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('switch', { name: 'Spend pace: on' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete Spend pace' }));
    expect(await within(await screen.findByRole('dialog')).findByText(/This is a rule of Madison's: its check goes quiet./)).toBeTruthy();
  });

  it("keeps the level of one of Madison's own rules: its check reads the ids of that level", async () => {
    page = { ...page, items: [], own: [madisonRule()] };
    showRule('o1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend pace' }));
    const form = within(await screen.findByRole('dialog'));
    expect((form.getByRole('combobox', { name: 'Watch' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the rule as the form holds it, and the quiet hours that the person sets', async () => {
    showRule('r1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const form = within(await screen.findByRole('dialog'));
    const preview = within(await form.findByTestId('rule-preview'));
    expect(await preview.findByLabelText(/^Trigger: Every hour\./)).toBeTruthy();
    // The preview draws what the rule does; whether it runs is the switch of the page.
    expect(preview.queryByLabelText(/Turned off/)).toBeNull();
    await userEvent.click(form.getByRole('switch', { name: 'Do not check at night' }));
    expect((form.getByLabelText('Quiet from') as HTMLInputElement).value).toBe('22:00');
    await waitFor(() => expect(preview.getByLabelText(/^Trigger: Every hour\. Quiet from 22:00 to 06:00\./)).toBeTruthy());
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ draft: { quietHours: { from: '22:00', to: '06:00' } } });
  });

  it('shows the money of the preview in the currency of the ad account', async () => {
    url.set('rule=r1');
    render(
      <AccountsProvider value={[{ customerId: 'g1', platform: 'google', currency: 'EUR' }]}>
        <QueryClientProvider client={new QueryClient()}>
          <RulesView />
        </QueryClientProvider>
      </AccountsProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const preview = within(await within(await screen.findByRole('dialog')).findByTestId('rule-preview'));
    expect(await preview.findByText(/^Spend.>.\d+.EUR$/)).toBeTruthy();
  });

  it('picks campaigns by name, and sends their ids', async () => {
    showRule('r1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Spend watch' }));
    const form = within(await screen.findByRole('dialog'));
    const picked = form.getByRole('group', { name: 'Only these campaigns' });
    // Each choice has its own label, with no heading that says it again. The rule is on campaigns, so there are no ad sets to pick.
    expect(form.getAllByText(/^Only these|^Leave out these/).map(({ textContent }) => textContent)).toEqual([
      'Only these campaigns',
      'Leave out these campaigns',
    ]);
    await userEvent.click(within(picked).getByRole('button', { name: /All campaigns/ }));
    await userEvent.click(await screen.findByText('Brand search'));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ draft: { scope: { campaignIds: ['11'], excludedCampaignIds: [], adSetIds: [], adIds: [] } } });
  });
});

describe('an ad account with no check of Madison', () => {
  const READ_ONLY = 'Madison can only read in Zernio.';
  const ads = [{ platform: 'google', state: 'ready', customerId: 'g1', issues: [] }];
  const cloud = (canChange = true, mayWrite = false) => {
    setupAnswer = { zernio: 'connected', cloud: true, ads };
    keysAnswer = { keys: {}, canChange, zernioLogin: { state: 'connected', workspaceName: 'Acme', mayWrite, connectedBy: 'u1' } };
  };
  const reading = { items: [], canWrite: false, canPause: false, readOnlyBecause: READ_ONLY };
  const finding = (rules = 0, asks = false) => ({ platform: 'google' as const, state: 'finding' as const, rules, asks });
  const none = { platform: 'google' as const, state: 'none' as const, rules: 0, asks: false };

  it.each([
    ['before the first check', finding()],
    ['after it', none],
  ])('gives an owner whose login may only read the title and the button of Monitoring, %s', async (_name, account) => {
    cloud();
    page = { ...page, ...reading, unchecked: [account] };
    const fetched = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      url === '/api/settings/zernio-login' ? Response.json({ error: 'busy' }, { status: 503 }) : fetched(url, init),
    );
    try {
      show();
      expect(await screen.findByText('Madison does not watch your ads yet')).toBeTruthy();
      expect(screen.queryByText('No rules yet')).toBeNull();
      expect(screen.queryByText(READ_ONLY)).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Allow changes' }));
      const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/settings/zernio-login')!;
      expect(JSON.parse(String(init?.body))).toEqual({ from: 'rules', wish: 'allow' });
    } finally {
      fetchMock.mockImplementation(fetched);
    }
  });

  it('tells a member that an owner allows it, with no button', async () => {
    cloud(false);
    page = { ...page, ...reading, unchecked: [none] };
    show();
    expect(
      await screen.findByText(
        'Madison can see your ads, but can’t create alerts or change anything. Ask the owner of the workspace to allow it.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow changes' })).toBeNull();
  });

  it.each([
    ['rules wait for the right', { ...none, rules: 3 }, 'Rules'],
    ['there are none', none, 'Rules0'],
  ])('gives the tab no number while %s, and "0" only when that is so', async (_name, account, text) => {
    cloud();
    page = { ...page, ...reading, unchecked: [account] };
    show();
    await screen.findByText('Madison does not watch your ads yet');
    expect(screen.getByRole('tab', { name: /^Rules/ }).textContent).toBe(text);
  });

  it('keeps the bar over an open rule, and says it when rules are on another connection', async () => {
    cloud();
    page = { ...page, ...reading, items: [rule()], unchecked: [none] };
    showRule('r1');
    expect(await screen.findByText('Madison does not watch your ads yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow changes' })).toBeTruthy();
    cleanup();
    url.set('');
    page = { ...page, items: [], elsewhere: [{ customerId: 'g1', platform: 'google', count: 2 }] };
    show();
    expect(await screen.findByText(/2 rules on another connection/)).toBeTruthy();
  });

  it('keeps the list of a person, with the button over it', async () => {
    cloud();
    page = { ...page, ...reading, items: [rule()], unchecked: [none] };
    show();
    expect(await screen.findByText('Madison does not watch your ads yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Allow changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Spend watch/ })).toBeTruthy();
    expect(screen.getByText(/To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio\.$/)).toBeTruthy();
  });

  it('says why with the words of the server, where Madison works with a key', async () => {
    page = { ...page, ...reading, unchecked: [none] };
    show();
    expect(await screen.findByText('Madison does not watch your ads yet')).toBeTruthy();
    expect(screen.getByText(READ_ONLY)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow changes' })).toBeNull();
  });

  it('says that Madison sets its checks up and how many rules wait, then shows the rules by itself', async () => {
    cloud(true, true);
    page = { ...page, items: [], unchecked: [finding(2)] };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show(false, client);
    expect(await screen.findByText('Madison is setting up its checks')).toBeTruthy();
    expect(screen.getByText('2 rules in Zernio show here when that is done.')).toBeTruthy();
    expect(screen.queryByText('No rules yet')).toBeNull();
    const suggestionReads = () => fetchMock.mock.calls.filter(([url]) => url === '/api/rules/suggestions').length;
    const before = suggestionReads();
    page = { ...page, items: [rule()], unchecked: [] };
    await act(() => client.invalidateQueries({ queryKey: RULES_KEY }));
    expect(await screen.findByRole('button', { name: /Spend watch/ })).toBeTruthy();
    expect(screen.queryByText(/setting up its checks/)).toBeNull();
    await waitFor(() => expect(suggestionReads()).toBeGreaterThan(before));
  });

  describe('after a first try that failed', () => {
    const BUSY = 'Zernio is busy.';
    const failed = { problem: BUSY };

    it('says what Monitoring says, and why, with the number of rules that wait', async () => {
      cloud(true, true);
      page = { ...page, items: [], unchecked: [{ ...finding(2), failed }] };
      show();
      expect(await screen.findByText('Madison does not watch your ads yet')).toBeTruthy();
      expect(screen.getByText(BUSY)).toBeTruthy();
      expect(screen.getByText("2 rules in Zernio show here after Madison's next check.")).toBeTruthy();
      expect(screen.queryByText(/setting up its checks|when that is done/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Allow changes' })).toBeNull();
    });

    it('goes on to say it after a check that found none, and not only that there are no rules', async () => {
      cloud(true, true);
      page = { ...page, items: [], unchecked: [{ ...none, failed }] };
      show();
      expect(await screen.findByText('Madison does not watch your ads yet')).toBeTruthy();
      expect(screen.getByText(BUSY)).toBeTruthy();
      expect(screen.queryByText('No rules yet')).toBeNull();
    });

    it('keeps the list of a person, and an open rule, with the bar over it', async () => {
      cloud(true, true);
      page = { ...page, items: [rule()], unchecked: [{ ...none, failed }] };
      show();
      expect(await screen.findByText('Madison does not watch your ads yet.')).toBeTruthy();
      expect(screen.getByText(BUSY)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Spend watch/ })).toBeTruthy();
      cleanup();
      showRule('r1');
      expect(await screen.findByText('Madison does not watch your ads yet.')).toBeTruthy();
    });

    it('has the sentence of Monitoring for a try that stopped with no reason', async () => {
      cloud(true, true);
      page = { ...page, items: [], unchecked: [{ ...finding(), failed: { problem: null } }] };
      show();
      expect(await screen.findByText("Madison's alerts in Zernio are missing or turned off.")).toBeTruthy();
    });

    it('comes before the ad account that is on its way, and names its platform', async () => {
      cloud(true, true);
      watched = [
        { customerId: 'g1', platform: 'google', currency: 'EUR' },
        { customerId: 'act_1', platform: 'meta', currency: 'EUR' },
      ];
      page = { ...page, items: [], unchecked: [finding(1), { ...finding(), platform: 'meta', failed }] };
      show();
      expect(await screen.findByText('Madison does not watch your Meta Ads yet')).toBeTruthy();
      expect(screen.queryByText(/setting up its checks/)).toBeNull();
    });
  });

  it('says "No rules yet" when Madison made its alerts and none is left', async () => {
    cloud(true, true);
    page = { ...page, items: [], unchecked: [none] };
    show();
    expect(await screen.findByText('No rules yet')).toBeTruthy();
    expect(screen.queryByText(/does not watch|setting up its checks/)).toBeNull();
  });

  it('does not say of an open rule that it may be deleted, while Madison finds its own rules', async () => {
    cloud(true, true);
    page = { ...page, items: [], unchecked: [finding(1)] };
    showRule('r1');
    expect(await screen.findByText('Madison is setting up its checks')).toBeTruthy();
    expect(screen.getByText('1 rule in Zernio shows here when that is done.')).toBeTruthy();
    expect(screen.queryByText(/may have been deleted/)).toBeNull();
  });

  it('says that a change can wait for approval, when a rule that is in no list yet asks first', async () => {
    cloud(true, true);
    allRules = false;
    page = { ...page, unchecked: [finding(1, true)] };
    show();
    expect(await screen.findByText('Not every rule is read yet, so more changes can wait for approval.')).toBeTruthy();
    expect(screen.getByText('Madison is setting up its checks.')).toBeTruthy();
  });

  it('says that rules go on at Zernio, also to an owner whose login may only read', async () => {
    cloud();
    const notReached = 'Madison cannot reach the Google Ads account g1 in Zernio. Rules that are on there go on.';
    page = { ...page, ...reading, readOnlyBecause: notReached, notReached, unchecked: [none] };
    show();
    expect(await screen.findByRole('button', { name: 'Allow changes' })).toBeTruthy();
    expect(screen.getAllByText(notReached)).toHaveLength(1);
  });
});
