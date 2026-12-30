// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import type { FeedItem, ReportEntry, StreamEntry } from '@madison/core/madison';
import { StreamList } from './StreamList';
import { AccessProvider } from './access';
import { AccountsProvider } from './platform';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => vi.unstubAllEnvs());

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));

vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div> }));

const item = (overrides: Partial<FeedItem> = {}): FeedItem => ({
  id: 'i1',
  platform: 'google',
  currency: 'EUR',
  kind: 'alert',
  importance: 'high',
  campaignId: 'c1',
  campaignName: 'Bike bags',
  title: 'Bike bags is overspending',
  body: '**Spend** is at 1.8x the usual pace.',
  actions: [
    { label: 'Lower the budget', action: 'Set the daily budget back to 40', target: 'Bike bags', rationale: 'Nobody asked for the raise.' },
  ],
  findingIds: ['f1'],
  period: '2026-10-14',
  publishedAt: '2026-10-14T09:00:00.000Z',
  sourceJobId: 'j1',
  feedback: null,
  feedbackNote: null,
  feedbackBy: null,
  feedbackAt: null,
  dismissedAt: null,
  dismissedBy: null,
  ...overrides,
});
const zones = [
  { customerId: 'g', platform: 'google' as const, timeZone: 'Europe/Madrid' },
  { customerId: 'm', platform: 'meta' as const, timeZone: 'America/Los_Angeles' },
];
const pager = { page: 1, limit: 20, loading: false, onPageChange: () => {} };

const entryOf = (found: FeedItem): StreamEntry => ({ type: 'item', id: found.id, at: found.publishedAt, kind: found.kind, item: found });
const daily: ReportEntry['report'] = { kind: 'daily', date: '2026-10-12' };
const reportOf = (written: FeedItem | null): StreamEntry => ({
  type: 'report',
  id: 's1',
  at: '2026-10-14T06:21:00.000Z',
  kind: 'brief',
  entry: {
    id: 's1',
    platform: 'google',
    currency: 'EUR',
    builtAt: '2026-10-14T06:21:00.000Z',
    report: daily,
    figures: null,
    kpis: null,
    item: written ? { ...written, writeup: null } : null,
    writeUp: written ? 'written' : 'waiting',
    campaign: null,
  },
});

function showEntries({
  entries,
  filtered = false,
  pending = null,
  reviewing = null,
  role = null,
}: {
  entries: StreamEntry[];
  filtered?: boolean;
  pending?: string | null;
  reviewing?: string | null;
  /** Null has every right, as on an install of one person. */
  role?: string | null;
}) {
  const onFeedback = vi.fn();
  const onDismiss = vi.fn();
  const onReview = vi.fn();
  const onOpenCampaign = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ date: null, rows: [] })),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountsProvider value={zones}>
        <AccessProvider role={role}>
          <StreamList
            page={{ items: entries, total: entries.length }}
            pager={pager}
            filtered={filtered}
            currency="EUR"
            timeZone="Europe/Madrid"
            empty="Nothing published yet."
            pending={pending}
            reviewing={reviewing}
            onFeedback={onFeedback}
            onDismiss={onDismiss}
            onReview={onReview}
            onOpenCampaign={onOpenCampaign}
          />
        </AccessProvider>
      </AccountsProvider>
    </QueryClientProvider>,
  );
  return { onFeedback, onDismiss, onReview, onOpenCampaign };
}
const show = ({
  items,
  filtered = false,
  pending = null,
  reviewing = null,
}: {
  items: FeedItem[];
  filtered?: boolean;
  pending?: string | null;
  reviewing?: string | null;
}) => showEntries({ entries: items.map(entryOf), filtered, pending, reviewing });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.push.mockReset();
  sessionStorage.clear();
});

describe('StreamList', () => {
  it('shows each item with its kind, importance, campaign, body and proposed actions', () => {
    show({ items: [item()] });

    expect(screen.getByRole('article').textContent).toContain('High\u00a0importance');
    expect(screen.getByRole('heading', { name: 'Bike bags is overspending' })).toBeTruthy();
    expect(screen.getByTestId('markdown').textContent).toBe('**Spend** is at 1.8x the usual pace.');
    expect(screen.getByRole('list', { name: 'Proposed actions' }).textContent).toContain(
      'Lower the budget: Set the daily budget back to 40 (Bike bags). Nobody asked for the raise.',
    );
  });

  it("says when an alert came in the clock of the person who looks, and names the zone where it is not the ad account's", () => {
    show({ items: [item()] });
    expect(screen.getByText('Wed 14 Oct, 11:00')).toBeTruthy();
    cleanup();
    vi.stubEnv('TZ', 'America/New_York');
    show({ items: [item()] });
    // Her text says "doubled at 09:12", which is the account's time.
    expect(screen.getByText('Wed 14 Oct, 05:00 GMT-4')).toBeTruthy();
  });

  it('compares the clock with the account that the alert is about', () => {
    show({ items: [item({ platform: 'meta' })] });

    expect(screen.getByText(/^Wed 14 Oct, 11:00 (CEST|GMT\+2)$/)).toBeTruthy();
  });

  it("keeps the ad account's day as the date of a report, whoever looks", () => {
    // 23:21 of the day before in Los Angeles.
    vi.stubEnv('TZ', 'America/Los_Angeles');
    showEntries({ entries: [reportOf(null)] });
    expect(screen.getByRole('button', { name: /Daily report/ }).textContent).toContain('Wed 14 Oct · figures 6 to 12 Oct');
  });

  it('opens the campaign from the item', async () => {
    const { onOpenCampaign } = show({ items: [item()] });
    await userEvent.click(screen.getByRole('button', { name: 'Bike bags' }));

    expect(onOpenCampaign).toHaveBeenCalledWith('c1', 'google');
  });

  it('shows an account-wide item without a campaign or a normal importance badge, and no action list when there is none', () => {
    show({ items: [item({ kind: 'brief', importance: 'normal', campaignId: null, campaignName: null, actions: [] })] });

    expect(screen.getByText('Daily brief')).toBeTruthy();
    expect(screen.queryByText('High')).toBeNull();
    expect(screen.queryByRole('button', { name: /Campaign/ })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Proposed actions' })).toBeNull();
  });

  it('rates an alert with one click, and only then asks for a reason', async () => {
    const { onFeedback } = show({ items: [item()] });
    expect(screen.queryByPlaceholderText('Why? (optional)')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Not useful' }));
    expect(onFeedback).toHaveBeenNthCalledWith(1, 'i1', 'disagree', undefined);
    await userEvent.type(screen.getByPlaceholderText('Why? (optional)'), 'The raise was planned');
    await userEvent.click(screen.getByRole('button', { name: 'Send reason' }));

    expect(onFeedback).toHaveBeenNthCalledWith(2, 'i1', 'disagree', 'The raise was planned');
    expect(screen.queryByPlaceholderText('Why? (optional)')).toBeNull();
  });

  it('keeps the reason already given when the vote changes, and lets it be edited away', async () => {
    const { onFeedback } = show({ items: [item({ feedback: 'agree', feedbackBy: 'mia@example.com', feedbackNote: 'Caught it' })] });
    await userEvent.click(screen.getByRole('button', { name: 'Edit reason' }));
    await userEvent.clear(screen.getByPlaceholderText('Why? (optional)'));
    await userEvent.click(screen.getByRole('button', { name: 'Send reason' }));
    expect(onFeedback).toHaveBeenNthCalledWith(1, 'i1', 'agree', undefined);
    await userEvent.click(screen.getByRole('button', { name: 'Not useful' }));
    expect(onFeedback).toHaveBeenNthCalledWith(2, 'i1', 'disagree', 'Caught it');
  });

  it('says who already rated an alert and locks the buttons while another answer is being saved', () => {
    show({
      items: [item({ feedback: 'agree', feedbackBy: 'mia@example.com', feedbackNote: 'Caught it' }), item({ id: 'i2', title: 'Other' })],
      pending: 'i2',
    });

    expect(screen.getByText('mia@example.com found it useful: Caught it')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Useful' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
  });

  it('says "You" for the owner of a self-hosted Madison, never the internal email', () => {
    show({ items: [item({ feedback: 'agree', feedbackBy: 'local-owner', feedbackNote: 'Caught it' })] });

    expect(screen.getByText('You found it useful: Caught it')).toBeTruthy();
    expect(document.body.textContent).not.toContain('madison.local');
  });

  it('puts her longer account and the numbers of the alert under Details, never the whole body again', async () => {
    const assessment = {
      escalated: false,
      verdict: null,
      reason: 'Spend is at 1.8x.',
      recommendation: null,
      explanation: 'The budget was doubled at 09:12 and nobody planned it.',
      details: '| Spend | 80 |\n|---|---|',
    };
    render(
      <StreamList
        page={{ items: [entryOf(item({ assessment }))], total: 1 }}
        pager={pager}
        filtered={false}
        currency="EUR"
        timeZone="Europe/Madrid"
        empty=""
        pending={null}
        reviewing={null}
        onFeedback={vi.fn()}
        onDismiss={vi.fn()}
        onReview={vi.fn()}
        onOpenCampaign={vi.fn()}
      />,
    );
    expect(screen.queryByText('The budget was doubled at 09:12 and nobody planned it.')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Details' }));

    expect(screen.getByText('The budget was doubled at 09:12 and nobody planned it.')).toBeTruthy();
    expect(
      screen
        .getAllByTestId('markdown')
        .map((node) => node.textContent)
        .at(-1),
    ).toBe('| Spend | 80 |\n|---|---|');
    expect(screen.queryByText(/the usual pace/)).toBeNull();
  });

  it('lays an alert out as cause, recommendation and reason, keeps the rest of the write-up and other options under Details, and shows how staff rated the alerts', async () => {
    const assessment = {
      escalated: true,
      verdict: 'real' as const,
      reason: 'Budget doubled at 09:12',
      recommendation: { action: 'Set the daily budget back to 40', target: 'Bike bags', rationale: 'Not planned.' },
      explanation: null,
      details: '**Spend** is at 1.8x the usual pace.',
    };
    const actions = [
      {
        label: 'Lower the budget',
        action: 'Set the daily budget back to 40',
        target: 'Bike bags',
        rationale: 'Nobody asked for the raise.',
      },
      {
        label: 'Cap the bids',
        action: 'Set a max CPC of 2',
        target: 'Bike bags',
        rationale: 'Keeps the pace without touching the budget.',
      },
    ];
    render(
      <StreamList
        page={{ items: [entryOf(item({ assessment, actions }))], total: 1, usefulness: { useful: 2, notUseful: 1, unrated: 4 } }}
        pager={pager}
        filtered={false}
        currency="EUR"
        timeZone="Europe/Madrid"
        empty=""
        pending={null}
        reviewing={null}
        onFeedback={vi.fn()}
        onDismiss={vi.fn()}
        onReview={vi.fn()}
        onOpenCampaign={vi.fn()}
      />,
    );

    expect(screen.getByText('Escalated')).toBeTruthy();
    expect(screen.getByText('Cause')).toBeTruthy();
    expect(screen.getByText('Budget doubled at 09:12')).toBeTruthy();
    expect(screen.getByText('Set the daily budget back to 40')).toBeTruthy();
    expect(screen.queryByText(/on Bike bags/)).toBeNull();
    expect(screen.getByText('Not planned.')).toBeTruthy();
    expect(screen.queryByText(/the usual pace/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Other options' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/the usual pace/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Other options' }).textContent).not.toContain('Lower the budget');
    expect(screen.getByRole('list', { name: 'Other options' }).textContent).toContain('Cap the bids');
    expect(screen.getByText('Rated by staff: 2 useful · 1 not useful · 4 not rated yet')).toBeTruthy();
  });

  it('asks Madison about the item: a reference to it waits under a token and the chat opens on it', async () => {
    show({ items: [item()] });
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison' }));

    const [href] = nav.push.mock.calls[0] as [string];
    const token = new URL(href, 'https://madison.example.com').searchParams.get('ask') ?? '';
    expect(href.startsWith('/chat?ask=')).toBe(true);
    const ask = JSON.parse(sessionStorage.getItem(`madison-ask:${token}`) ?? '{}') as { title: string; text: string };
    expect(ask).toEqual({ title: 'Bike bags is overspending', text: `@alert/${item().id} ` });
  });

  it("asks about a report's brief by the brief's own kind and id, not the report's", async () => {
    const brief = item({ id: 'b1', kind: 'brief', title: 'A steady Monday', actions: [] });
    showEntries({ entries: [reportOf(brief)] });
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison' }));

    const token = new URL(nav.push.mock.calls[0][0] as string, 'https://madison.example.com').searchParams.get('ask') ?? '';
    expect(JSON.parse(sessionStorage.getItem(`madison-ask:${token}`) ?? '{}')).toEqual({ title: 'A steady Monday', text: '@brief/b1 ' });
  });

  it('asks Madison to review an alert, and offers no review on a brief', async () => {
    const { onReview } = show({ items: [item(), item({ id: 'b1', kind: 'brief', title: 'A steady Monday' })] });
    expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Review' }));

    expect(onReview).toHaveBeenCalledWith('i1');
  });

  it('shows Reviewing... and locks the button while a review is running or being requested', () => {
    show({
      items: [item({ review: { status: 'running', error: null, finishedAt: null } }), item({ id: 'i2', title: 'Other' })],
      reviewing: 'i2',
    });

    const buttons = screen.getAllByRole('button', { name: 'Reviewing...' }) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  });

  it('says why a review failed under the buttons and lets it be asked again', () => {
    show({
      items: [item({ review: { status: 'failed', error: 'The agent did not take the job. (Error ID: ABCD2345)', finishedAt: null } })],
    });

    const alert = within(screen.getByRole('alert'));
    alert.getByText('Review failed: The agent did not take the job. (Error ID: ABCD2345)');
    // An error with an id: support can find it.
    alert.getByRole('link', { name: 'Contact support' });
    expect((screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears an item, and restores a cleared one', async () => {
    const { onDismiss } = show({
      items: [item(), item({ id: 'i2', title: 'Old alert', dismissedAt: '2026-10-15T09:00:00.000Z', dismissedBy: 'mia@example.com' })],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }));

    expect(onDismiss).toHaveBeenNthCalledWith(1, 'i1', true);
    expect(onDismiss).toHaveBeenNthCalledWith(2, 'i2', false);
  });

  it('shows a daily report with the brief written on it and the same feedback and chat actions, in the one list with the alerts', async () => {
    const brief = item({
      id: 'b1',
      kind: 'brief',
      importance: 'normal',
      campaignId: null,
      campaignName: null,
      title: 'A steady Monday',
      body: 'Spend was close to usual.',
      actions: [],
    });
    const { onFeedback } = showEntries({ entries: [entryOf(item()), reportOf(brief)] });

    expect(screen.getByRole('heading', { name: 'Bike bags is overspending' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'A steady Monday' })).toBeTruthy();
    expect(screen.getByText('Spend was close to usual.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Ask Madison' })).toHaveLength(2);
    const rails = screen.getAllByRole('group', { name: 'Was this useful?' });
    expect(rails).toHaveLength(2);
    await userEvent.click(within(rails[1]).getByRole('button', { name: 'Useful' }));
    expect(onFeedback).toHaveBeenCalledWith('b1', 'agree', undefined);
    expect(screen.queryByRole('button', { name: 'Feedback' })).toBeNull();
  });

  it('says Madison is still writing a report, with no feedback buttons but a way to ask her', () => {
    showEntries({ entries: [reportOf(null)] });

    expect(screen.getByText('Madison is still writing about this report.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Ask Madison' })).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Was this useful?' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Useful' })).toBeNull();
  });

  it('has one empty state for filters that match nothing and another before Madison published anything', () => {
    show({ items: [], filtered: true });
    expect(screen.getByText('Nothing matches these filters.')).toBeTruthy();
    cleanup();
    show({ items: [] });
    expect(screen.getByText('Nothing published yet.')).toBeTruthy();
  });
});

describe('for a person who only views', () => {
  it('shows an alert with the reason of a vote, and no button that changes or asks', () => {
    showEntries({
      role: 'viewer',
      entries: [
        entryOf(item()),
        entryOf(
          item({
            id: 'i2',
            feedback: 'disagree',
            feedbackNote: 'We knew this.',
            feedbackBy: 'olga@a.example',
            feedbackAt: '2026-10-14T10:00:00.000Z',
          }),
        ),
        reportOf(null),
      ],
    });
    expect(screen.getByText(/We knew this\./)).toBeTruthy();
    for (const name of [/Ask Madison/, /^Clear/, /^Review/, /useful$/i, /reason/i])
      expect(screen.queryAllByRole('button', { name })).toEqual([]);
  });
});
