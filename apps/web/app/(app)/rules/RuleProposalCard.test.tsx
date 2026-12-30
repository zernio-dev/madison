// @vitest-environment jsdom
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_SCOPE, type RuleAccounts, type RuleDraft, type UserRule, type UserRulesPage } from '@madison/core/madison/user-rules/contract';
import { diagramOf, type DiagramSource } from '@madison/core/madison/user-rules/rule-diagram';
import { ToolCall } from '../chat/ToolCall';
import { AccountsProvider, type WatchedAccount } from '../platform';
import { RULE_TOOL } from '../chat/tool-names';
import { listRules, OPTIONS_QUERY, RULES_KEY, SUGGESTIONS_KEY } from './rules-api';

const LEVEL = {
  level: 'campaign',
  metrics: ['spend'],
  windows: ['last_3d'],
  changes: ['ads.pause', 'ads.change_budget'] as const,
  filterFields: ['name' as const],
  compareTo: [],
  operators: ['>' as const, '<' as const],
  customWindows: false,
  compareWindows: false,
};
const OPTIONS: RuleAccounts = {
  accounts: [
    {
      customerId: 'act_1',
      platform: 'meta',
      options: { every: ['1h'], filterOps: ['contains'], levels: [{ ...LEVEL, changes: ['ads.pause'] }] },
    },
    {
      customerId: 'g1',
      platform: 'google',
      options: { every: ['1h'], filterOps: ['contains'], levels: [{ ...LEVEL, changes: [...LEVEL.changes] }] },
    },
  ],
};
const alert = {
  why: 'Spend doubled last week.',
  customerId: 'g1',
  name: 'Spend watch',
  level: 'campaign',
  every: '1h',
  conditions: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }],
};
const change = { step: { type: 'ads.change_budget', direction: 'decrease', percent: 20, limit: 30 }, cooldown: '1d', maxChangesPerDay: 3 };

const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
let optionsStatus: number;
let page: UserRulesPage & { canChangeAds?: boolean };
const BODY: DiagramSource = {
  status: 'paused',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign' },
  conditions: { all: [] },
  steps: [{ type: 'notify.send' }],
};
const ruleOf = (draft: RuleDraft, active = false) =>
  ({
    id: 'r1',
    version: 'v1',
    customerId: draft.customerId,
    platform: 'google',
    name: draft.name,
    active,
    level: draft.level,
    monitoring: !draft.change,
    approval: draft.change?.approval ?? null,
    approvers: [],
    draft,
    lastCheckAt: null,
    diagram: diagramOf(BODY),
    editUrl: 'https://zernio.test/dashboard/automations/r1',
  }) as UserRule;
beforeEach(() => {
  sent.length = 0;
  optionsStatus = 200;
  page = {
    items: [],
    own: [],
    elsewhere: [],
    unchecked: [],
    canWrite: true,
    canPause: true,
    readOnlyBecause: null,
    notReached: null,
    notShown: null,
    stopNeeded: false,
    newRuleUrl: 'https://zernio.test/dashboard/automations/new?kind=ad_rule',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        sent.push({ path: url, body });
        return Response.json({ rule: ruleOf(body.draft, body.active) }, { status: 201 });
      }
      if (url === '/api/rules') return Response.json(page);
      return optionsStatus === 200 ? Response.json(OPTIONS) : Response.json({ error: 'Zernio did not answer' }, { status: optionsStatus });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (input: Record<string, unknown>, isError = false, accounts: WatchedAccount[] = []) => {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <AccountsProvider value={accounts}>
        <ToolCall
          block={{ type: 'tool_use', id: 't1', name: RULE_TOOL, input }}
          result={{ content: '', isError } as never}
          permissions={{}}
        />
      </AccountsProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
};
const openForm = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
  return within(await screen.findByRole('dialog'));
};

describe('a rule that Madison proposes in the chat', () => {
  it('names the ad account as the rule form does, and writes its money in its currency, and nothing else', () => {
    const conditions = [
      { metric: 'spend', window: 'last_3d', op: '>', value: 100 },
      { metric: 'cpc', window: 'today', op: '>', value: 2, compareTo: 'usual' },
      { metric: 'clicks', window: 'today', op: '<', value: 10 },
    ];
    const google: WatchedAccount = { customerId: 'g1', platform: 'google', currency: 'EUR' };
    show({ ...alert, conditions, change }, false, [google, { customerId: 'act_1', platform: 'meta', currency: 'USD' }]);
    expect(screen.getByText(/^Google Ads\. Campaigns\. /)).toBeTruthy();
    for (const text of ['Spend > 100 EUR', 'Last 3 days', 'CPC > 2 × usual', 'Clicks < 10']) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/Lowers the daily budget by 20%, stopping at 30 EUR\./)).toBeTruthy();
    cleanup();
    const small = [{ metric: 'cpc', window: 'today', op: '<', value: 0.004 }];
    show({ ...alert, conditions: small }, false, [google]);
    expect(screen.getByText('CPC < 0.004 EUR')).toBeTruthy();
    cleanup();
    show(alert, false, [google, { customerId: 'g2', platform: 'google', currency: 'EUR' }]);
    expect(screen.getByText(/^Google Ads g1\. /)).toBeTruthy();
  });

  it('is a card that says what the rule does, and sends nothing by itself', async () => {
    show({ ...alert, change, confirmChecks: 5 });
    for (const text of [
      'Proposed rule: Spend watch',
      'Spend doubled last week.',
      'Ad account g1. Campaigns. Every hour. It acts after 5 checks in a row.',
      'Spend > 100',
      'Last 3 days',
      /Lowers the daily budget by 20%, stopping at 30\. .*It asks before each change\./,
    ])
      expect(screen.getByText(text)).toBeTruthy();
    await openForm();
    expect(sent).toEqual([]);
  });

  it('opens the form filled in, and a person saves it: paused, and asking first', async () => {
    const { client } = show({ ...alert, change, active: true, approval: 'automatic' });
    client.setQueryData(SUGGESTIONS_KEY, []);
    const form = await openForm();
    expect((form.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe('Spend watch');
    // The smaller form: the larger parts are on the Rules page.
    expect(form.queryByText('Quiet hours')).toBeNull();
    expect(form.queryByText('Only these campaigns')).toBeNull();
    expect(form.queryByTestId('rule-preview')).toBeNull();
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    // The Rules page then asks again what it can suggest.
    await waitFor(() => expect(client.getQueryState(SUGGESTIONS_KEY)?.isInvalidated).toBe(true));
    expect(sent[0]).toMatchObject({
      path: '/api/rules',
      body: { active: false, draft: { customerId: 'g1', conditions: alert.conditions, change: { ...change, approval: 'ask' } } },
    });
    expect(sent[0].body).not.toHaveProperty('automaticConfirmed');
    expect(await screen.findByText(/You saved this rule, paused/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open in the form' })).toBeNull();
  });

  it('opens no form for a member when the rule changes ads, and opens it for an alert', async () => {
    page.canChangeAds = false;
    const { unmount } = show({ ...alert, change });
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Only the owner of the workspace can make a rule that changes ads\./);
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    show(alert);
    expect((await openForm()).getByRole('button', { name: 'Create rule' })).toBeTruthy();
  });

  it('shows the rule as the person saved it, not as it was proposed', async () => {
    show(alert);
    const form = await openForm();
    const value = form.getByRole('spinbutton', { name: 'Condition 1: value' });
    await userEvent.clear(value);
    await userEvent.type(value, '500');
    await userEvent.click(form.getByRole('switch', { name: /Turn on after saving/ }));
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    expect(await screen.findByText('Spend > 500')).toBeTruthy();
    expect(screen.queryByText('Spend > 100')).toBeNull();
    expect(screen.getByText(/You saved this rule, turned on/)).toBeTruthy();
  });

  it('shows the signs in the name that nobody sees: as proposed, in a copy, and as saved', async () => {
    const named = { ...alert, name: 'Spend\u202E watch' };
    const shown = 'Spend[U+202E] watch';
    const { unmount } = show(named);
    expect(screen.getByText(`Proposed rule: ${shown}`)).toBeTruthy();
    await userEvent.click((await openForm()).getByRole('button', { name: 'Create rule' }));
    expect(await screen.findByText(`Saved rule: ${shown}`)).toBeTruthy();
    unmount();
    const draft = { ...named, times: [], filters: [], scope: NO_SCOPE, quietHours: null, match: 'all', confirmChecks: 1, change: null };
    page.items = [ruleOf(draft as RuleDraft)];
    show(named);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect((await screen.findByRole('alert')).textContent).toContain(`already has a rule like this one: ${shown}.`);
  });

  it('shows the signs that nobody sees in the reason and in the filter', () => {
    show({ ...alert, why: 'Spend dou\u200Bbled.\nLook at it.', campaignName: 'Bra\u202End' });
    expect(screen.getByText(/^Spend dou\[U\+200B\]bled\.\s+Look at it\.$/)).toBeTruthy();
    expect(screen.getByText(/name contains "Bra\[U\+202E\]nd"/)).toBeTruthy();
  });

  it('warns before a second copy of the rule, as after a reload of the chat', async () => {
    page.items = [
      ruleOf({
        ...alert,
        times: [],
        filters: [],
        scope: NO_SCOPE,
        quietHours: null,
        match: 'all',
        confirmChecks: 1,
        change: null,
      } as RuleDraft),
    ];
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(await screen.findByText(/already has a rule like this one: Spend watch/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'make another one' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('says that a rule which the list cannot show can be this one, before the form opens', async () => {
    page.notShown = 'Madison cannot read these rules, look at them in Zernio: Odd rule.';
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect((await screen.findByRole('alert')).textContent).toContain('look at them in Zernio: Odd rule. One of them can be this rule.');
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open the form' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('says it too while Madison has not found its own rules on the ad account: the first save can be among them', async () => {
    page.unchecked = [{ platform: 'google', state: 'finding', rules: 1, asks: false }];
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect((await screen.findByRole('alert')).textContent).toContain('so some rules are in no list yet. One of them can be this rule.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not say that Madison sets up its checks after a try that failed', async () => {
    page.unchecked = [{ platform: 'google', state: 'finding', rules: 1, asks: false, failed: { problem: 'Zernio is busy.' } }];
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    const said = (await screen.findByRole('alert')).textContent;
    expect(said).toContain('Madison does not watch your Google Ads yet, and some rules are in no list yet. One of them can be this rule.');
    expect(said).not.toContain('setting up its checks');
  });

  it('opens the form only at a click: not when the window gets focus after an error or a warning', async () => {
    const button = () => screen.getByRole('button', { name: 'Open in the form' });
    const focus = async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
    };
    optionsStatus = 502;
    show(alert);
    await userEvent.click(button());
    await screen.findByText('Zernio did not answer');
    optionsStatus = 200;
    await focus();
    expect(screen.queryByRole('dialog')).toBeNull();

    page.items = [
      ruleOf({
        ...alert,
        times: [],
        filters: [],
        scope: NO_SCOPE,
        quietHours: null,
        match: 'all',
        confirmChecks: 1,
        change: null,
      } as RuleDraft),
    ];
    await userEvent.click(button());
    await screen.findByText(/already has a rule like this one: Spend watch/);
    page.items = [];
    await focus();
    expect(screen.queryByRole('dialog')).toBeNull();
    focusManager.setFocused(undefined);
  });

  it('opens one form when two cards are in the chat: the one of the last click', async () => {
    const card = (id: string, name: string) => (
      <ToolCall
        block={{ type: 'tool_use', id, name: RULE_TOOL, input: { ...alert, name } }}
        result={{ content: '', isError: false } as never}
        permissions={{}}
      />
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        {card('t1', 'First')}
        {card('t2', 'Second')}
      </QueryClientProvider>,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Open in the form' });
    optionsStatus = 502;
    await userEvent.click(first);
    await screen.findByText('Zernio did not answer');
    optionsStatus = 200;
    fireEvent.click(first);
    fireEvent.click(second);
    const form = within(await screen.findByRole('dialog'));
    expect((form.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe('Second');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('opens no second form when another card is still reading', async () => {
    const card = (id: string, name: string) => (
      <ToolCall
        block={{ type: 'tool_use', id, name: RULE_TOOL, input: { ...alert, name } }}
        result={{ content: '', isError: false } as never}
        permissions={{}}
      />
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        {card('t1', 'First')}
        {card('t2', 'Second')}
      </QueryClientProvider>,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Open in the form' });
    page.items = [
      ruleOf({
        ...alert,
        name: 'First',
        times: [],
        filters: [],
        scope: NO_SCOPE,
        quietHours: null,
        match: 'all',
        confirmChecks: 1,
        change: null,
      } as RuleDraft),
    ];
    await userEvent.click(first);
    const another = await screen.findByRole('button', { name: 'make another one' });
    page.items = [];
    let answer = () => {};
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const quick = fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await slow;
      return quick(...args);
    });
    fireEvent.click(second);
    fireEvent.click(another);
    await screen.findByRole('dialog');
    answer();
    await waitFor(() => expect(second.getAttribute('aria-busy')).not.toBe('true'));
    expect((screen.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe('First');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('says at once that the read failed when the browser is offline', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    onlineManager.setOnline(false);
    try {
      show(alert);
      await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not wait with a read that the Rules page left waiting for the network', async () => {
    const { client } = show(alert);
    client.setQueryData(OPTIONS_QUERY.queryKey, OPTIONS);
    client.setQueryData(RULES_KEY, page);
    onlineManager.setOnline(false);
    try {
      void client.fetchQuery({ queryKey: RULES_KEY, queryFn: listRules }).catch(() => undefined);
      expect(client.getQueryState(RULES_KEY)?.fetchStatus).toBe('paused');
      vi.stubGlobal('fetch', async () => {
        throw new TypeError('Failed to fetch');
      });
      await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
      expect(await screen.findByRole('alert')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens no form on a Madison that can only read rules', async () => {
    page = {
      ...page,
      canWrite: false,
      canPause: false,
      readOnlyBecause:
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
    };
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(
      await screen.findByText(
        'Madison can only read in Zernio. To make rules here, use a read-write key, or connect Zernio again and set “Ads” and “Accounts and profiles” to “Read and write” there.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks to try again when Zernio did not say what the key may do', async () => {
    page = { ...page, canWrite: false, canPause: true, readOnlyBecause: 'For now you can only pause rules here.' };
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(await screen.findByText(/cannot save a rule now. Try again/)).toBeTruthy();
    expect(screen.queryByText(/pause rules/)).toBeNull();
    page = { ...page, canWrite: true, readOnlyBecause: null };
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('starts a rule that only alerts switched off too', async () => {
    show(alert);
    const form = await openForm();
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ active: false, draft: { change: null } });
  });

  it('does not save a level that the ad account does not have', async () => {
    show({ ...alert, level: 'adset' });
    const form = await openForm();
    await userEvent.click(form.getByRole('button', { name: 'Create rule' }));
    expect(await form.findByText('This is not available here. Pick another.')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('says why no form opens, and tries again at the next click', async () => {
    optionsStatus = 502;
    show(alert);
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(await screen.findByText('Zernio did not answer')).toBeTruthy();
    optionsStatus = 200;
    expect(await openForm()).toBeTruthy();
    cleanup();
    show({ ...alert, customerId: 'other' });
    await userEvent.click(screen.getByRole('button', { name: 'Open in the form' }));
    expect(await screen.findByText(/Madison does not watch this ad account/)).toBeTruthy();
  });

  it('shows no card for a call that the service refused, and no button for one the form cannot open', () => {
    const { container } = show(alert, true);
    expect(container.textContent).toBe('');
    cleanup();
    for (const input of [
      { ...alert, conditions: [] },
      { ...alert, change: 'pause' },
      { ...alert, change: { ...change, approval: 'automatic' } },
      {},
    ]) {
      show(input);
      expect(screen.getByText(/cannot be shown/)).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      cleanup();
    }
  });
});
