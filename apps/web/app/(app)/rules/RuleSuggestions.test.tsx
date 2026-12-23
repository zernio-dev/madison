// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuleDraft, RuleSuggestion, RuleSuggestions as Page } from '@madison/core/madison/user-rules/contract';
import { RuleSuggestions } from './RuleSuggestions';

const draft = (name: string): RuleDraft => ({
  customerId: '1234567890',
  name,
  level: 'campaign',
  every: '1d',
  times: [],
  scope: { campaignIds: [], excludedCampaignIds: [], adSetIds: [], adIds: [] },
  quietHours: null,
  filters: [],
  match: 'all',
  conditions: [{ metric: 'cpa', window: 'last_7d', op: '>', value: 36.75 }],
  confirmChecks: 1,
  change: null,
});
const suggestion = (key: string, name: string, why: string): RuleSuggestion => ({
  id: `1234567890:${key}`,
  key,
  customerId: '1234567890',
  platform: 'google',
  name,
  why,
  draft: draft(name),
});
const CPA = suggestion(
  'cpa-high',
  'Cost per conversion too high',
  'Cost per conversion was 24.50 USD from 30 Nov to 20 Dec. Alerts above 36.75 USD over 7 days.',
);
const BUDGET = suggestion('budget-almost-spent', 'Budget almost spent', 'Alerts when a campaign has used 90% of its daily budget.');

/** The fake server: the list shrinks as the clicks take suggestions out, as the real one does. */
let page: Page;
let refuse: string | null;
const sent: Array<Record<string, unknown>> = [];
beforeEach(() => {
  page = {
    items: [CPA, BUDGET],
    accounts: [{ customerId: '1234567890', platform: 'google', name: 'Example Shop' }],
    canWrite: true,
    readOnlyBecause: null,
  };
  refuse = null;
  sent.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/rules/suggestions') return Response.json({ items: [] });
      if (init?.method !== 'POST') return Response.json(page);
      const body = JSON.parse(String(init.body)) as { key: string; decision: string };
      sent.push(body);
      if (refuse === body.key) return Response.json({ error: 'This suggestion is no longer offered' }, { status: 409 });
      page = { ...page, items: page.items.filter(({ key }) => key !== body.key) };
      return Response.json({ rule: body.decision === 'accept' ? { id: 'r' } : null }, { status: body.decision === 'accept' ? 201 : 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (hideWhenEmpty?: boolean) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RuleSuggestions hideWhenEmpty={hideWhenEmpty} />
    </QueryClientProvider>,
  );

describe('RuleSuggestions', () => {
  it('folded, shows one line that opens the list; a list that showed open stays open when it is asked folded later', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (folded: boolean) => (
      <QueryClientProvider client={client}>
        <RuleSuggestions folded={folded} />
      </QueryClientProvider>
    );
    render(view(true));
    const line = await screen.findByRole('button', { name: '2 suggestions' });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(CPA.why)).toBeNull();
    await userEvent.click(line);
    expect(screen.getByText(CPA.why)).toBeTruthy();
    cleanup();

    // The person had no rules, so the list showed open; the first accept gives them one and the page asks for it folded.
    const again = render(view(false));
    await screen.findByRole('region', { name: 'Suggested for your account' });
    again.rerender(view(true));
    expect(screen.getByRole('button', { name: '2 suggestions' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(CPA.why)).toBeTruthy();
  });

  it('a folded list that showed open after the last rule was deleted stays open when the next accept folds it again', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (folded: boolean) => (
      <QueryClientProvider client={client}>
        <RuleSuggestions folded={folded} />
      </QueryClientProvider>
    );
    // The person has rules: the list is folded and closed.
    const page = render(view(true));
    expect((await screen.findByRole('button', { name: '2 suggestions' })).getAttribute('aria-expanded')).toBe('false');
    // They delete their last rule: the list shows open.
    page.rerender(view(false));
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeTruthy();
    // They accept a suggestion, which gives them a rule: the page asks for the list folded, and it stays open.
    page.rerender(view(true));
    expect(screen.getByRole('button', { name: '2 suggestions' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(CPA.why)).toBeTruthy();
  });

  it('lists each suggestion with the numbers behind it', async () => {
    show();
    const list = await screen.findByRole('region', { name: 'Suggested for your account' });
    expect(within(list).getByText(CPA.why)).toBeTruthy();
    expect(within(list).getByText(BUDGET.why)).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Accept all' })).toBeTruthy();
  });

  it('groups the suggestions by ad account, titled with its name, or its platform and id when Zernio gives none', async () => {
    const meta = {
      ...suggestion('spend-spike', 'Spend spike', 'Alerts on a jump.'),
      id: 'act_9:spend-spike',
      customerId: 'act_9',
      platform: 'meta' as const,
    };
    page = { ...page, items: [CPA, meta, BUDGET], accounts: [...page.accounts, { customerId: 'act_9', platform: 'meta', name: null }] };
    show();
    const shop = await screen.findByRole('group', { name: 'Example Shop' });
    expect(
      within(shop)
        .getAllByRole('listitem')
        .map((row) => row.getAttribute('aria-label')),
    ).toEqual([CPA.name, BUDGET.name]);
    const other = screen.getByRole('group', { name: 'Meta Ads act_9' });
    expect(
      within(other)
        .getAllByRole('listitem')
        .map((row) => row.getAttribute('aria-label')),
    ).toEqual(['Spend spike']);
    // The id is no longer written before each line.
    expect(screen.queryByText(/^1234567890:/)).toBeNull();
  });

  it('accepts one: it is sent with a request id, and it leaves the list', async () => {
    show();
    const row = await screen.findByRole('listitem', { name: CPA.name });
    await userEvent.click(within(row).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: CPA.name })).toBeNull());
    expect(sent).toEqual([{ customerId: '1234567890', key: 'cpa-high', decision: 'accept', requestId: expect.any(String) }]);
    expect(screen.getByRole('listitem', { name: BUDGET.name })).toBeTruthy();
  });

  it('denies one: it leaves the list and comes back no more', async () => {
    show();
    const row = await screen.findByRole('listitem', { name: BUDGET.name });
    await userEvent.click(within(row).getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: BUDGET.name })).toBeNull());
    expect(sent).toEqual([expect.objectContaining({ key: 'budget-almost-spent', decision: 'deny' })]);
  });

  it('accepts all, one by one, and says which one failed', async () => {
    refuse = 'budget-almost-spent';
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Accept all' }));
    await waitFor(() => expect(screen.queryByRole('listitem', { name: CPA.name })).toBeNull());
    expect(sent.map(({ key, decision }) => `${decision} ${key}`)).toEqual(['accept cpa-high', 'accept budget-almost-spent']);
    expect(screen.getByRole('listitem', { name: BUDGET.name })).toBeTruthy();
  });

  it('hides when there is nothing to suggest, or says so when asked to', async () => {
    page = { items: [], accounts: [], canWrite: true, readOnlyBecause: null };
    const { container } = show();
    expect(screen.getByRole('status').textContent).toBe('Loading the suggested rules…');
    await waitFor(() => expect(container.textContent).toBe(''));
    cleanup();
    show(false);
    expect(await screen.findByText(/No suggestions right now/)).toBeTruthy();
  });

  it('accepts nothing when the key may not make rules, and says why; a deny still works', async () => {
    page = { ...page, canWrite: false, readOnlyBecause: 'The Zernio key may only read rules.' };
    show();
    expect(await screen.findByText('The Zernio key may only read rules.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Accept all' }) as HTMLButtonElement).disabled).toBe(true);
    const row = screen.getByRole('listitem', { name: CPA.name });
    expect((within(row).getByRole('button', { name: 'Accept' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row).getByRole('button', { name: 'Deny' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
