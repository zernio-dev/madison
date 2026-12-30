// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';

import { type DecideChange, useAdBatch, useBatchNotice } from './ad-batch';
import { AdChangesPanel as Panel, statusLabel } from './AdChangesPanel';
import type { StagedAdChange } from './ad-change-tree';
import { ChatApiError } from './chat-api';
import { DEMO_AD_CHANGES } from './demo-ad-changes';

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));

const NONE = new Map();
/** The panel in its sidebar, which tells the end of a batch. */
function AdChangesPanel({ onRunning, ...props }: Parameters<typeof Panel>[0] & { onRunning?: (running: boolean) => void }) {
  useBatchNotice({ chat: 'demo', standing: NONE });
  const batch = useAdBatch('demo');
  onRunning?.(batch !== null && !batch.finished);
  return <Panel {...props} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe('statusLabel', () => {
  it("reads the networks' words and Zernio's own as words", () => {
    expect(
      ['active', 'enabled', 'paused', 'pending_review', 'cancelled', 'completed', 'error', 'rejected', 'removed'].map(statusLabel),
    ).toEqual(['Active', 'Active', 'Paused', 'In review', 'Deleted', 'Ended', 'Error', 'Rejected', 'Removed']);
  });

  it('turns an unknown stored word into words', () => {
    expect(statusLabel('limited_by_budget')).toBe('Limited by budget');
  });
});

describe('deciding all the changes', () => {
  it('tells the result in a toast, and the sidebar knows the batch runs and then ends', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({ ok: true });
      }),
    );
    const running = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={[DEMO_AD_CHANGES.budget]} loading={false} error={null} busy={false} onRunning={running} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard 1' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard 1 change' }));
    await vi.waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('1 change discarded.', expect.anything()));
    expect(running).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(running).toHaveBeenLastCalledWith(false));
  });
  it('tells a refused change in one short line, and its row has the reason', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ message: 'The campaign was changed since it was staged' }, { status: 409 })),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={[DEMO_AD_CHANGES.budget]} loading={false} error={null} busy={false} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 change' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm 1 change' }));
    await vi.waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(h.toast.error.mock.calls).toEqual([['The change was not confirmed.']]);
    expect(screen.getByText('The campaign was changed since it was staged')).toBeTruthy();
    expect(h.toast.success).not.toHaveBeenCalled();
  });
});

describe('a confirm sends the values that the person saw', () => {
  const change = DEMO_AD_CHANGES.budget;
  const confirmWith = async (changes: StagedAdChange[], answer: DecideChange = async () => {}) => {
    const decide = vi.fn(answer);
    const name = `Confirm ${changes.length === 1 ? '1 change' : `${changes.length} changes`}`;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={changes} loading={false} error={null} busy={false} decide={decide} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name }));
    const dialog = await screen.findByRole('dialog');
    const text = dialog.textContent;
    fireEvent.click(within(dialog).getByRole('button', { name }));
    return { decide, text };
  };

  it('sends them with the approve, and the change and the dialog name the other chat', async () => {
    const own = { ...change, alsoIn: ['Budgets of May'], version: 'v1' };
    const { decide, text } = await confirmWith([own]);
    expect(text).toContain('Another chat also has a change for this campaign: “Budgets of May”.');
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith({ changeId: own.id, decision: 'approve', seen: 'v1' }));
    expect(screen.getAllByText(/Another chat also has a change for this campaign/).length).toBeGreaterThan(0);
  });

  it('names the other chat in the dialog also past the changes it lists', async () => {
    const rename = { ...change, diff: [{ field: 'name', before: 'A', after: 'B', beforeAvailable: true }] };
    const many = Array.from({ length: 14 }, (_, at) => ({ ...rename, id: `c${at}`, ...(at === 13 ? { alsoIn: ['Budgets of May'] } : {}) }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={many} loading={false} error={null} busy={false} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 14 changes' }));
    const text = (await screen.findByRole('dialog')).textContent;
    expect(text).toContain('“Budgets of May”');
    expect(text).toContain('and 1 other change');
  });

  it('confirms the others when the server refuses one whose values changed, and says which one', async () => {
    const other = { ...change, id: 'other', targetName: 'Brand search' };
    const { decide } = await confirmWith([change, other], async ({ changeId }) => {
      if (changeId === 'other')
        throw new ChatApiError({
          message: 'Not confirmed. Its values changed. Look at the list and confirm it again.',
          status: 409,
          param: null,
        });
    });
    await vi.waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(decide).toHaveBeenCalledTimes(2);
    expect(h.toast.error.mock.calls).toEqual([['1 of 2 changes not confirmed.']]);
    expect(screen.getByText(/^Not confirmed\. Its values changed\./)).toBeTruthy();
    // The refused one is not ticked any more: a second click does not send it again.
    expect(screen.getByText('0 of 1 change selected')).toBeTruthy();
  });
});

describe('choosing the changes', () => {
  const renderPanel = (changes = [DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.campaignCreate, DEMO_AD_CHANGES.adSetCreate], onAsk = vi.fn()) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={changes} loading={false} error={null} busy={false} onAsk={onAsk} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
  const impact = () => screen.getByLabelText('Budget impact of the selection').textContent;

  it('counts the selection and its daily budget per currency, and follows each box', () => {
    renderPanel();
    expect(screen.getByText('3 of 3 changes selected')).toBeTruthy();
    expect(impact()).toBe('Daily budget: +€45.00 a day (EUR)Daily budget: +$30.00 a day (USD)');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create ad set' }));
    expect(screen.getByText('2 of 3 changes selected')).toBeTruthy();
    expect(impact()).toBe('Daily budget: +€45.00 a day (EUR)');
    expect(screen.getByRole('button', { name: 'Confirm 2 changes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('3 of 3 changes selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select none' }));
    expect(screen.getByText('0 of 3 changes selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm 0 changes' }).hasAttribute('disabled')).toBe(true);
  });

  it('a teammate who does not approve sees the changes, no way to decide, and whom to ask', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={[DEMO_AD_CHANGES.budget]} loading={false} error={null} busy={false} canDecide={false} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: /Confirm|Discard/ })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('note').textContent).toBe('Ask the owner of the workspace to let you approve ad changes.');
  });

  it('says where the changes outside the count went, so the list and the selection add up', () => {
    renderPanel([DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.metaEdit, DEMO_AD_CHANGES.metaFailed, DEMO_AD_CHANGES.unread]);
    expect(screen.getByText('1 of 2 changes selected')).toBeTruthy();
    expect(screen.getByText('2 cannot be decided here: 1 expired, 1 failed.')).toBeTruthy();
    expect(screen.getByText('1 not ticked: Zernio did not give its values. It cannot be confirmed now.')).toBeTruthy();
  });

  it('confirms only the selection', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    renderPanel();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create ad set' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create campaign' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 change' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm 1 change' }));
    await vi.waitFor(() => expect(h.toast.success).toHaveBeenCalledWith('1 change confirmed on the ad network.', expect.anything()));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/api/ad-changes/${DEMO_AD_CHANGES.budget.id}`]);
  });

  it('writes the confirm text one sentence a line, each with its full stop', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true })),
    );
    renderPanel();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create ad set' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create campaign' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 change' }));
    const dialog = await screen.findByRole('dialog');
    const lines = [...dialog.querySelectorAll('span.block')].map((line) => line.textContent ?? '');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/[.!?]$/);
    expect(lines.some((line) => /^Daily budget: .* a day \([A-Z]{3}\)\.$/.test(line))).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });

  it('Cancel or Escape in the confirm dialog confirms nothing, and keeps the selection', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    renderPanel();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Create ad set' }));
    // Cancel.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 changes' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Escape, on the discard too.
    fireEvent.click(screen.getByRole('button', { name: 'Discard 2' }));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(screen.getByText('2 of 3 changes selected')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Select Create ad set' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('false');
  });

  it('a change Zernio says failed: its reason in view, and no box or discard, since it is past deciding', () => {
    renderPanel([DEMO_AD_CHANGES.metaFailed]);
    expect(screen.getByText('Failed')).toBeTruthy();
    expect(screen.getByText('Meta refused the budget: an ad set with a cost cap needs at least $5.00 a day.')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /^Select Update/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Discard Update/ })).toBeNull();
    expect(screen.getByText('0 of 0 changes selected')).toBeTruthy();
  });

  it('"Ask Madison to change this" hands the composer a request that names the change', () => {
    const onAsk = vi.fn();
    renderPanel([DEMO_AD_CHANGES.budget], onAsk);
    fireEvent.click(screen.getByRole('button', { name: 'Ask Madison to change this' }));
    expect(onAsk).toHaveBeenCalledWith(
      expect.stringMatching(/^Please change the staged change "Update campaign" on the campaign "Search - Brand"/),
    );
  });

  it('says plainly when a value before is unknown', () => {
    renderPanel([DEMO_AD_CHANGES.metaBudget]);
    expect(within(screen.getByLabelText('Changed values')).getByText('Before: unknown')).toBeTruthy();
    expect(impact()).toBe('1 daily budget has no known value before: not in the sum.');
  });
});

describe('what a batch takes', () => {
  const renderPanel = (changes: Parameters<typeof AdChangesPanel>[0]['changes']) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ConfirmProvider>
          <AdChangesPanel changes={changes} loading={false} error={null} busy={false} />
        </ConfirmProvider>
      </QueryClientProvider>,
    );

  it('leaves a change whose values Zernio did not give out until someone ticks it', () => {
    renderPanel([DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.unread]);
    expect(screen.getByText('1 of 2 changes selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('2 of 2 changes selected')).toBeTruthy();
  });

  it('takes only the changes of the level tab on screen', () => {
    renderPanel([DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.adPause, DEMO_AD_CHANGES.adEdit]);
    expect(screen.getByText('3 of 3 changes selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Ads/ }));
    expect(screen.getByText('2 of 2 changes selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm 2 changes' })).toBeTruthy();
  });

  it.each([
    ['only deletes', [DEMO_AD_CHANGES.groupDelete], 'This cannot be undone.'],
    ['a delete with others', [DEMO_AD_CHANGES.groupDelete, DEMO_AD_CHANGES.budget], 'A delete cannot be undone.'],
    ['no delete', [DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.keywordDelete], null],
  ])('the confirm dialog says once that a delete cannot be undone: %s', async (_name, changes, said) => {
    renderPanel(changes);
    fireEvent.click(screen.getByRole('button', { name: /^Confirm \d+ changes?$/ }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryAllByText(/cannot be undone/).map((line) => line.textContent)).toEqual(said ? [said] : []);
  });

  it('the confirm dialog lists every delete of a long batch, and the discard dialog only what it throws away', async () => {
    const many = Array.from({ length: 14 }, (_, index) => ({ ...DEMO_AD_CHANGES.keywords, id: `many-${index}` }));
    renderPanel([...many, DEMO_AD_CHANGES.groupDelete]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 15 changes' }));
    const dialog = within(await screen.findByRole('dialog'));
    const rows = dialog.getAllByRole('listitem').map((item) => item.textContent);
    expect(rows).toHaveLength(14);
    expect(rows.slice(-2)).toEqual([expect.stringContaining('Old test group'), 'and 2 other changes']);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Discard 15' }));
    expect((await screen.findByRole('dialog')).textContent).not.toMatch(/Deletes \d/);
  });

  it('the confirm dialog of a long batch lists each change of a budget or a status, and each new ad', async () => {
    const { keywords, budget, adPause, searchAd } = DEMO_AD_CHANGES;
    const rename = { ...budget, diff: [{ field: 'name', before: 'A', after: 'B', beforeAvailable: true }] };
    const late = (change: StagedAdChange, at: number) => ({ ...change, id: `late-${at}`, createdAt: `2027-01-0${at}T00:00:00.000Z` });
    const many = Array.from({ length: 12 }, (_, index) => ({ ...rename, id: `many-${index}`, createdAt: '2026-01-01T00:00:00.000Z' }));
    renderPanel([...many, late(rename, 1), late(budget, 2), late(adPause, 3), late(searchAd, 4), late(keywords, 5)]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 17 changes' }));
    const rows = within(await screen.findByRole('dialog'))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(rows.slice(12)).toEqual([
      expect.stringContaining('Budget: '),
      expect.stringContaining('Status: Active → Paused'),
      expect.stringContaining('Status: Active'),
      'and 2 other changes',
    ]);
  });

  it('the confirm dialog shows each bid, cap and end date, what a change does past its object, and the id of an object with no name', async () => {
    const value = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: true });
    const { budget, metaEdit, negatives } = DEMO_AD_CHANGES;
    const name = value('name', 'A', 'B');
    const first = (change: StagedAdChange, at: number) => ({ ...change, id: `row-${at}`, createdAt: `2026-01-0${at}T00:00:00.000Z` });
    renderPanel([
      first({ ...budget, diff: [name, value('description', 'a', 'b'), value('spendCap', 100, null), value('bidAmount', 2, 9)] }, 1),
      first({ ...budget, diff: [name, value('endDate', '2027-01-01', '2027-06-01'), value('roasAverageFloor', 4, 1.2)] }, 2),
      first({ ...metaEdit, expiresAt: undefined, diff: [value('budget.amount', 10, 90)] }, 3),
      first({ ...budget, targetName: null, campaign: { id: '11009', name: null, status: null }, targetId: '11009', diff: [name] }, 4),
      first(negatives, 5),
      first(
        { ...budget, diff: [name, value('bidStrategy', 'COST_CAP', 'LOWEST_COST_WITHOUT_CAP'), value('resetAmountSpent', false, true)] },
        6,
      ),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 6 changes' }));
    const rows = within(await screen.findByRole('dialog'))
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    const row = (text: string) => rows.find((one) => one.includes(text)) ?? '';
    expect(row('Spend cap')).toMatch(/Max CPC|Bid|Target CPA/);
    expect(row('Spend cap')).toContain('and 1 other value');
    expect(row('End date')).toContain('ROAS');
    expect(row('Bid strategy')).toContain('Maximize conversions');
    expect(row('Bid strategy')).not.toContain('other value');
    expect(row('Static A')).toContain('Changes the budget of the whole ad set, not only of this ad.');
    expect(row('ID 11009')).toContain('Update campaign');
    expect(rows.filter((one) => one.includes('ID '))).toHaveLength(1);
  });

  it('the confirm dialog shows each budget and status of a change, counts its other values, and names a delete by its id', async () => {
    const value = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: true });
    const { budget, groupDelete, adEdit } = DEMO_AD_CHANGES;
    renderPanel([
      {
        ...budget,
        diff: [value('name', 'A', 'B'), value('budget.amount', 40, 60), value('status', 'paused', 'active'), value('note', 'c', 'd')],
      },
      adEdit,
      { ...groupDelete, targetName: null, adGroup: { id: '12002', name: null, status: null } },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 3 changes' }));
    const rows = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Google Ads · Acme Search · Search - BrandUpdate campaign: Name: A → B; Budget: €40.00 a day → €60.00 a day; Status: Paused → Active, and 1 other value',
      expect.stringMatching(/Update ad: .*, and \d other values?$/),
      'Google Ads · Acme Search · Search - Generic · ID 12002Delete ad group',
    ]);
  });

  it.each([
    ['google', 'ad group'],
    ['facebook', 'ad set'],
  ])('on %s the confirm dialog calls the object of every change "%s", in its count and in its row', async (platform, word) => {
    const { groupDelete, budget } = DEMO_AD_CHANGES;
    const status = (after: string) => [{ field: 'status', before: null, after, beforeAvailable: true }];
    const typed = (type: string, over: Partial<StagedAdChange> = {}) => ({
      ...budget,
      level: 'ad_group' as const,
      request: null,
      type,
      ...over,
    });
    const changes = [
      groupDelete,
      typed('ad_set_create', { creates: true }),
      typed('ad_set_update'),
      typed('ad_set_status', { diff: status('paused') }),
      typed('ad_set_status', { diff: status('active') }),
    ].map((change, at) => ({ ...change, platform, id: `word-${at}`, targetId: `object-${at}` }));
    renderPanel(changes);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 5 changes' }));
    const dialog = await screen.findByRole('dialog');
    for (const action of ['Create', 'Update', 'Pause', 'Resume', 'Delete']) expect(dialog.textContent).toContain(`${action} ${word}`);
    for (const action of ['Creates', 'Edits', 'Pauses', 'Resumes', 'Deletes']) expect(dialog.textContent).toContain(`${action} 1 ${word}.`);
    expect(dialog.textContent).not.toContain(word === 'ad set' ? 'ad group' : 'ad set');
  });

  it('the confirm dialog says when a value before is unknown', async () => {
    renderPanel([DEMO_AD_CHANGES.metaBudget]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 change' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Update ad set: Budget: before unknown → $45.00 a day')).toBeTruthy();
  });
});
