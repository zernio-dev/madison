// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Problem } from '@madison/core/madison';
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
import { ProblemFilters, ProblemsPanel } from './ProblemsPanel';
import { AccountsProvider } from './platform';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => vi.unstubAllEnvs());

const problem = (overrides: Partial<Problem>): Problem => ({
  platform: 'google',
  currency: 'EUR',
  id: 'a',
  key: 'spend-pace:1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 'Spend pace',
  scope: {},
  severity: 'warn',
  state: 'open',
  firstSeenAt: '2026-10-12T08:00:00.000Z',
  lastSeenAt: '2026-10-13T08:00:00.000Z',
  occurrences: 3,
  snoozedUntil: null,
  resolvedAt: null,
  ackedBy: null,
  evidence: {} as Problem['evidence'],
  baseline: null,
  headline: 'Spend is twice the usual',
  detail: '',
  review: null,
  ...overrides,
});
const review = (overrides: Partial<NonNullable<Problem['review']>> = {}): NonNullable<Problem['review']> => ({
  id: 'r1',
  important: true,
  verdict: 'real',
  confidence: 0.82,
  cause: 'The daily budget was doubled at 09:12',
  explanation: 'Spend follows the new budget, so the pace is not a fault.',
  proposedFix: { action: 'Lower the daily budget back to €40', target: 'Bike bags', rationale: 'Nobody asked for the raise.' },
  reviewedAt: '2026-10-13T08:10:00.000Z',
  stands: true,
  ...overrides,
});
const zones = [
  { customerId: 'g', platform: 'google' as const, timeZone: 'Europe/Madrid' },
  { customerId: 'm', platform: 'meta' as const, timeZone: 'America/Los_Angeles' },
];
const pager = { page: 1, limit: 25, loading: false, onPageChange: () => {} };

function show({ items }: { items: Problem[] }) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountsProvider value={zones}>
        <ProblemsPanel
          empty={{ checked: true, only: null }}
          page={{ items, total: items.length, live: [], matching: [] }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered={false}
          checks={[{ key: 'spend-pace', label: 'Spend pace', kind: 'hourly', state: 'ok', reason: null, lastRunAt: null }]}
        />
      </AccountsProvider>
    </QueryClientProvider>,
  );
}

/** The list, with its first problem opened. */
async function showOpened({ items }: { items: Problem[] }) {
  show({ items });
  await userEvent.click(screen.getByText(items[0].headline));
}

describe('ProblemsPanel signals', () => {
  it('has no button to mark a signal resolved or snooze it', async () => {
    await showOpened({ items: [problem({})] });

    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Snooze/ })).toBeNull();
  });

  it('says how long an open signal has been going on, in the list and in the detail', async () => {
    await showOpened({ items: [problem({})] });

    expect(screen.getByText('24h')).toBeTruthy();
    expect(screen.getByText(/Ongoing since /)).toBeTruthy();
  });

  it('says since when in the clock of the person who looks, with its zone beside the text of Madison', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    await showOpened({ items: [problem({})] });

    expect(screen.getByText('Ongoing since Mon 12 Oct, 04:00 GMT-4')).toBeTruthy();
  });

  it('says when a signal went back to normal, and offers no Clear on it', async () => {
    await showOpened({ items: [problem({ state: 'resolved', resolvedAt: '2026-10-13T09:00:00.000Z' })] });

    expect(screen.getByText('Back to normal')).toBeTruthy();
    expect(screen.getByText(/^Back to normal \S/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('clears a live signal off the open problems', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ids: ['a'] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await showOpened({ items: [problem({})] });
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/findings/clear',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['a'], cleared: true }) }),
    );
    vi.unstubAllGlobals();
  });

  it('says who cleared a signal and offers to restore it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ids: ['a'] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await showOpened({ items: [problem({ state: 'acked', ackedBy: 'mia@example.com' })] });

    expect(screen.getByText(/Cleared by mia@example.com, ongoing since /)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/findings/clear',
      expect.objectContaining({ body: JSON.stringify({ ids: ['a'], cleared: false }) }),
    );
    vi.unstubAllGlobals();
  });
});

describe('ProblemsPanel Madison review', () => {
  it('asks Madison about the signal by a reference to it, in a new conversation', async () => {
    await showOpened({ items: [problem({ review: review() })] });
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison' }));

    const [href] = nav.push.mock.calls[0] as [string];
    const token = new URL(href, 'https://madison.example.com').searchParams.get('ask') ?? '';
    const ask = JSON.parse(sessionStorage.getItem(`madison-ask:${token}`) ?? '{}') as { title: string; text: string };
    expect(ask).toEqual({ title: 'Spend is twice the usual', text: '@signal/a ' });
  });

  it('says Madison has not reviewed a problem yet', async () => {
    await showOpened({ items: [problem({})] });

    expect(screen.getByText(/Madison has not looked at this one yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Agree' })).toBeNull();
  });

  it('shows the verdict, cause, explanation and proposed fix', async () => {
    await showOpened({ items: [problem({ review: review() })] });

    expect(screen.getByText('Real problem')).toBeTruthy();
    expect(screen.getByText('The daily budget was doubled at 09:12')).toBeTruthy();
    expect(screen.getByText('Spend follows the new budget, so the pace is not a fault.')).toBeTruthy();
    expect(screen.getByText('Suggested fix')).toBeTruthy();
    expect(screen.getByText('Lower the daily budget back to €40')).toBeTruthy();
    expect(screen.getByText('82% sure')).toBeTruthy();
  });

  it('has no agree or disagree: staff answer on the feed, not on a signal', async () => {
    await showOpened({ items: [problem({ review: review() })] });

    expect(screen.queryByRole('button', { name: 'Agree' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disagree' })).toBeNull();
    expect(screen.queryByPlaceholderText('Add a note for Madison (optional)')).toBeNull();
  });
});

describe('ProblemsPanel Review button', () => {
  it('asks Madison to review a live signal', async () => {
    const fetchMock = vi.fn(async () => new Response('{"jobId":"j1"}', { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    await showOpened({ items: [problem({ id: 'f1' })] });
    await userEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/findings/f1/review', expect.objectContaining({ method: 'POST' }));
    vi.unstubAllGlobals();
  });

  it('reads where a review stands from the list, so it survives a tab switch, and only on the signal it was asked for', async () => {
    await showOpened({
      items: [
        problem({ id: 'f1', headline: 'First', reviewRequest: { status: 'running', error: null, finishedAt: null } }),
        problem({ id: 'f2', headline: 'Second' }),
      ],
    });
    expect(screen.getByRole('button', { name: 'Reviewing...' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByText('Second'));

    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
  });

  it('says when a review came back, and why one failed', async () => {
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ProblemsPanel
          empty={{ checked: true, only: null }}
          page={{
            items: [problem({ reviewRequest: { status: 'done', error: null, finishedAt: '2026-10-13T08:12:00.000Z' } })],
            total: 1,
            live: [],
            matching: [],
          }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered={false}
          checks={[]}
        />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByText('Spend is twice the usual'));
    expect(screen.getByText('Reviewed Tue 13 Oct, 10:12')).toBeTruthy();
    unmount();
    await showOpened({
      items: [
        problem({ reviewRequest: { status: 'failed', error: 'The agent did not take the job. (Error ID: ABCD2345)', finishedAt: null } }),
      ],
    });
    expect(screen.getByRole('alert').textContent).toContain('Review failed');
  });

  it('leaves the button off a cleared signal', async () => {
    await showOpened({ items: [problem({ state: 'resolved', resolvedAt: '2026-10-13T09:00:00.000Z' })] });
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  });
});

describe('the order of the list', () => {
  it('numbers the problems and puts a real one before a critical one that Madison expected', () => {
    show({
      items: [
        problem({ id: 'e', headline: 'Quiet weekend', severity: 'critical', review: review({ verdict: 'expected' }) }),
        problem({ id: 'r', headline: 'Real one' }),
      ],
    });
    const [, first, second] = screen.getAllByRole('row');
    expect(first.textContent).toContain('Real one');
    expect(first.textContent).toContain('Warning');
    expect(second.textContent).toContain('2Quiet weekend');
    expect(second.textContent).toContain('Expected');
    expect(second.textContent).not.toContain('Critical');
  });

  it('opens a problem from the keyboard', async () => {
    show({ items: [problem({ review: review() })] });
    screen.getByRole('button', { name: 'Spend is twice the usual' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Spend is twice the usual');
  });
});

describe('ProblemsPanel with nothing important', () => {
  const live = [{ checkKey: 'spend-pace' as const, severity: 'warn' as const, state: 'open' as const, count: 2 }];

  it('says the live problems were judged not important', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProblemsPanel
          empty={{ checked: true, only: null }}
          page={{ items: [], total: 0, live, matching: [] }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered={false}
          checks={[]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Nothing important right now')).toBeTruthy();
    expect(screen.queryByText('No open problems')).toBeNull();
    expect(screen.getByText('Madison judged the 2 live problems not important.')).toBeTruthy();
  });

  it('still says there are no open problems when nothing is live', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProblemsPanel
          empty={{ checked: true, only: null }}
          page={{ items: [], total: 0, live: [], matching: [] }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered={false}
          checks={[]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('No open problems')).toBeTruthy();
  });

  it('does not say that nothing is wrong before a check has ended well', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProblemsPanel
          empty={{ checked: false, only: null }}
          page={{ items: [], total: 0, live: [], matching: [] }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered={false}
          checks={[]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('No results yet.')).toBeTruthy();
    expect(screen.queryByText('No open problems')).toBeNull();
  });
});

describe('ProblemFilters', () => {
  const filters = (overrides: Partial<Parameters<typeof ProblemFilters>[0]> = {}) => (
    <ProblemFilters
      openOnly="true"
      severity="all"
      checkKey="all"
      showCleared={false}
      checks={[]}
      onOpenOnly={vi.fn()}
      onSeverity={vi.fn()}
      onCheckKey={vi.fn()}
      onShowCleared={vi.fn()}
      {...overrides}
    />
  );

  it('offers no importance choice, and hides the status while the cleared ones are shown', () => {
    const { rerender } = render(filters());
    expect(screen.queryByText('Important')).toBeNull();
    expect(screen.queryByText('All problems')).toBeNull();
    expect(screen.getByText('Open now')).toBeTruthy();
    rerender(filters({ showCleared: true }));
    expect(screen.queryByText('Open now')).toBeNull();
  });

  it('says nothing is cleared, not that nothing matches, when the cleared list is empty', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProblemsPanel
          empty={{ checked: true, only: null }}
          page={{ items: [], total: 0, live: [], matching: [] }}
          now="2026-10-13T08:00:00.000Z"
          pager={pager}
          filtered
          showingCleared
          checks={[]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Nothing cleared here/)).toBeTruthy();
  });
});
