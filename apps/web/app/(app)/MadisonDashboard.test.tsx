// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeedResponse, LiveCount, Problem, StreamEntry } from '@madison/core/madison';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { toast } from '@/components/ui/sonner';
import { MadisonDashboard } from './MadisonDashboard';
import { AccountsProvider } from './platform';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const kind = { last: null, nextAt: null, running: false, lastJob: null };
/** Both accounts are watched, and the first checks have ended. */
const FINE: FeedResponse = {
  status: {
    campaignsWatched: 3,
    checks: [{ key: 'spend-pace', label: 'Spend pace', kind: 'hourly', state: 'ok', reason: null, lastRunAt: '2026-10-13T07:07:00.000Z' }],
    failedSources: [],
    firstCheck: 'done',
    hadResults: true,
    unwatched: null,
    kinds: {
      hourly: { ...kind, last: {} as NonNullable<FeedResponse['status']['kinds']['hourly']['last']> },
      daily: kind,
      weekly: kind,
    },
    jobs: { last24h: { count: 0, costUsd: 0 }, last30d: { count: 0, costUsd: 0 }, lastFailed: null },
  },
  scopes: { campaigns: [], adGroups: [] },
  accounts: (['google', 'meta'] as const).map((platform) => ({
    platform,
    customerId: platform,
    currency: 'EUR',
    timeZone: 'Europe/Madrid',
    campaignsWatched: 3,
    firstCheck: 'done' as const,
    running: [],
  })),
  timeZone: 'Europe/Madrid',
  currency: 'EUR',
  customerId: 'google',
  generatedAt: '2026-10-13T08:00:00.000Z',
};
const NOTHING = { items: [], total: 0, live: [], matching: [] };

const critical = (overrides: Partial<Problem>) =>
  ({
    platform: 'google',
    currency: 'EUR',
    id: 'p',
    checkKey: 'spend-pace',
    scope: {},
    severity: 'critical',
    state: 'open',
    firstSeenAt: '2026-10-12T08:00:00.000Z',
    evidence: {},
    headline: 'Spend is three times the usual',
    detail: '',
    review: null,
    ...overrides,
  }) as unknown as Problem;
const reviewed = (stands: boolean) =>
  ({
    verdict: 'expected',
    important: false,
    stands,
    confidence: 0.9,
    cause: '',
    explanation: '',
    proposedFix: null,
  }) as unknown as Problem['review'];

const down = () => new Response('{}', { status: 502 });
type Answer = (url: URL) => Response | undefined;

function show(answer: Answer, platforms: ('google' | 'meta')[] = ['google', 'meta'], cloud = false) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'https://madison.example');
      const own = answer(url);
      if (own) return own;
      if (url.pathname === '/api/feed') return Response.json(FINE);
      return Response.json(NOTHING);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AccountsProvider value={platforms.map((platform) => ({ customerId: platform, platform }))}>
        <MadisonDashboard cloud={cloud} />
      </AccountsProvider>
    </QueryClientProvider>,
  );
}
const at =
  (pathname: string, body: unknown): Answer =>
  (url) =>
    url.pathname === pathname ? Response.json(body) : undefined;
const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });

describe('the count at the top', () => {
  it('is every open problem in the headline, the severities, the list that a click opens and the chart over it, past the 100 loaded', async () => {
    const matching: LiveCount[] = [
      { checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 120 },
      { checkKey: 'zero-delivery', severity: 'warn', state: 'open', count: 30 },
    ];
    const items = Array.from({ length: 100 }, (_, index) => critical({ id: `p${index}`, review: reviewed(index < 90) }));
    show(at('/api/problems', { items, total: 150, live: matching, matching }));

    expect(await heading('You have 150 open problems')).toBeTruthy();
    await screen.findByRole('button', { name: 'List the critical problems (120)' });
    expect((await screen.findByTestId('ring-middle')).textContent).toBe('Fix now 120 critical');
    await userEvent.click(screen.getByRole('button', { name: 'List the warning problems (30)' }));
    // None of the 30 is among the 100 loaded: Signals reads them.
    expect(screen.getByRole('tab', { name: 'Signals' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.click(await screen.findByRole('button', { name: 'List the zero-delivery problems (30 warning)' }));
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(asked.some((url) => url.includes('severity=warn') && url.includes('checkKey=zero-delivery'))).toBe(true);
  });

  it('has a problem whose verdict no longer stands, and proposes it, though Madison once expected it', async () => {
    const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
    show(at('/api/problems', { items: [critical({ review: reviewed(false) })], total: 1, live: matching, matching }));

    expect(await heading('You have 1 open problem')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Spend is three times the usual' })).toBeTruthy();
    expect(screen.queryByText('Nothing to fix right now.')).toBeNull();
  });
});

describe('the actions beside the ring', () => {
  const matching: LiveCount[] = [
    { checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 7 },
    { checkKey: 'spend-pace', severity: 'info', state: 'open', count: 1 },
  ];
  const items = [
    ...Array.from({ length: 7 }, (_, index) => critical({ id: `p${index}`, headline: `Problem ${index}` })),
    critical({ id: 'i', severity: 'info', headline: 'Only to know' }),
  ];
  const listed = () => screen.getAllByRole('button', { name: /^(Problem \d|Only to know)$/ }).map(({ textContent }) => textContent);

  it('come four at a time', async () => {
    show(at('/api/problems', { items, total: 8, live: matching, matching }));
    await screen.findByRole('button', { name: 'Problem 0' });
    expect(listed()).toHaveLength(4);
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(listed()).toEqual(['Problem 4', 'Problem 5', 'Problem 6']);
  });

  it('are the problems of the severity picked, from its first page, and all actions again after', async () => {
    show(at('/api/problems', { items, total: 8, live: matching, matching }));
    await userEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await userEvent.click(screen.getByRole('button', { name: 'List the info problems (1)' }));
    // In place: Signals is one click further.
    expect(screen.getByRole('tab', { name: 'Feed' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Open in Signals' })).toBeTruthy();
    expect(listed()).toEqual(['Only to know']);
    await userEvent.click(screen.getByRole('button', { name: 'Show all actions' }));
    expect(listed()[0]).toBe('Problem 0');
    await userEvent.click(await screen.findByTestId('ring-middle'));
    expect(screen.getByRole('button', { name: 'List the critical problems (7)' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('are all of them again when a new read no longer has every problem of the severity picked', async () => {
    let body = { items, total: 8, live: matching, matching };
    show((url) => (url.pathname === '/api/problems' ? Response.json(body) : undefined));
    await userEvent.click(await screen.findByRole('button', { name: 'List the info problems (1)' }));
    expect(listed()).toEqual(['Only to know']);
    // The problem of this severity is now past the ones loaded, and there is a second.
    const more = [matching[0]!, { ...matching[1]!, count: 2 }];
    body = { items: items.slice(0, 7), total: 9, live: more, matching: more };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('button', { name: 'List the info problems (2)' });
    expect(listed()[0]).toBe('Problem 0');
    expect(screen.queryByText('Nothing to fix right now.')).toBeNull();
  });
});

describe('an action of a daily report', () => {
  const reportOf = ({ id, platform, builtAt }: { id: string; platform: 'google' | 'meta'; builtAt: string }) =>
    ({
      type: 'report',
      id,
      at: builtAt,
      kind: 'brief',
      entry: {
        id,
        platform,
        currency: 'EUR',
        builtAt,
        report: { kind: 'daily', date: '2026-10-11' },
        figures: null,
        kpis: null,
        writeUp: 'written',
        campaign: { id: 'c1', name: `${platform} only` },
        item: {
          id: `item-${id}`,
          platform,
          kind: 'brief',
          title: `What happened on ${platform}`,
          body: `The read of ${platform}`,
          findingIds: [],
          dismissedAt: null,
          publishedAt: builtAt,
          writeup: null,
          // Madison can give two actions the same label.
          actions: ['first', 'second'].map((nth) => ({
            label: 'Bids',
            action: `Raise the ${nth} bid on ${platform}`,
            target: `${nth} on ${platform}`,
            rationale: 'It sells.',
          })),
        },
      },
    }) as unknown as StreamEntry;
  const items = [
    reportOf({ id: 'g', platform: 'google', builtAt: '2026-10-13T06:20:00.000Z' }),
    reportOf({ id: 'm', platform: 'meta', builtAt: '2026-10-13T06:10:00.000Z' }),
  ];
  const openReports = () =>
    screen
      .getAllByRole('button', { name: /Daily report/, expanded: true })
      .map(({ textContent }) => /google|meta/.exec(textContent ?? '')?.[0]);

  it('has a row for each, and opens its own report, again after that one was folded', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    show((url) =>
      url.pathname === '/api/stream' && !url.searchParams.has('showCleared') ? Response.json({ items, total: 2 }) : undefined,
    );
    expect(await screen.findAllByRole('button', { name: /^Raise the (first|second) bid on (google|meta)$/ })).toHaveLength(4);
    // On its own, the feed opens the newest.
    await waitFor(() => expect(openReports()).toEqual(['google']));
    await userEvent.click(screen.getByRole('button', { name: 'Raise the second bid on meta' }));
    await waitFor(() => expect(openReports()).toEqual(['meta']));
    expect(scrolled.mock.contexts.some((element) => (element as Element).textContent?.includes('The read of meta'))).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: /Daily report.*meta only/, expanded: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Raise the first bid on meta' }));
    await waitFor(() => expect(openReports()).toEqual(['meta']));
    scrolled.mockRestore();
  });
});

describe('a review of an open problem', () => {
  it('is read every few seconds, not once a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
      let asked: Problem['reviewRequest'] = { status: 'running', error: null, finishedAt: null };
      show((url) =>
        url.pathname === '/api/problems'
          ? Response.json({ items: [critical({ reviewRequest: asked })], total: 1, live: matching, matching })
          : undefined,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Spend is three times the usual' }));
      expect(await screen.findByRole('button', { name: 'Reviewing...' })).toBeTruthy();
      asked = { status: 'done', error: null, finishedAt: '2026-10-13T08:12:00.000Z' };
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await screen.findByRole('button', { name: 'Review' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the problems by check beside the feed', () => {
  it('lists the problems of a check in Signals', async () => {
    const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 2 }];
    show(at('/api/problems', { items: [critical({})], total: 2, live: matching, matching }));
    await userEvent.click(await screen.findByRole('button', { name: /^List the .* problems \(2 critical\)$/ }));
    expect(screen.getByRole('tab', { name: 'Signals' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: /^Filters/ }).textContent).toContain('1');
  });
});

describe('a workspace with no ad account', () => {
  it('says when the checks start, in words that are true for an owner and for a member', async () => {
    show(() => undefined, []);
    expect(await heading('No ad account yet')).toBeTruthy();
    expect(screen.getByText('Madison starts its checks when an ad account is connected.')).toBeTruthy();
  });
});

describe('the reads of the page', () => {
  it('reads the reports of both platforms, also with many of one', async () => {
    show(() => undefined);
    await heading('No open problems');
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), 'https://madison.example'));
    const reports = asked.filter(({ pathname, searchParams }) => pathname === '/api/stream' && searchParams.get('days') === '2');
    expect(reports.map(({ searchParams }) => searchParams.get('limit'))).toEqual(['10', '10']);
  });

  it('shows the error of a failed read of the problems, and no list that loads for ever', async () => {
    show((url) => (url.pathname === '/api/problems' ? down() : undefined));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull());
    expect(screen.queryByText('Recommended actions')).toBeNull();
  });
});

describe('a check by hand', () => {
  const RUN = {
    id: 's',
    platform: 'google' as const,
    kind: 'hourly' as const,
    trigger: 'cron' as const,
    startedAt: '2026-10-13T08:00:10.000Z',
    report: null,
    error: null,
  };
  const ENDED = {
    ...RUN,
    status: 'ok' as const,
    finishedAt: '2026-10-13T08:01:00.000Z',
    counts: { opened: 2, escalated: 0, resolved: 0, refreshed: 0 },
  };
  const feedOf = (
    last: typeof ENDED | null,
    running: boolean,
    firstCheck: FeedResponse['status']['firstCheck'] = 'done',
  ): FeedResponse => ({
    ...FINE,
    status: {
      ...FINE.status,
      firstCheck,
      hadResults: firstCheck === 'done',
      kinds: { ...FINE.status.kinds, hourly: { ...kind, last, running } },
    },
    accounts: FINE.accounts.map((account) => ({ ...account, firstCheck, running: running ? ['hourly'] : [] })),
  });
  const openRuns = async () => userEvent.click(await screen.findByRole('tab', { name: 'Runs' }));
  const runHourly = { name: 'Run the hourly checks now' };

  it('says of a check that ended before the press that it ran already, with its time and what it found', async () => {
    const pressed: string[] = [];
    show((url) => {
      if (url.pathname === '/api/feed') return Response.json(feedOf(ENDED, false));
      if (url.pathname !== '/api/sweep') return undefined;
      pressed.push(url.pathname);
      return Response.json({ since: { google: ENDED.startedAt } });
    });
    await openRuns();
    await userEvent.click(await screen.findByRole('button', runHourly));
    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.info).mock.calls[0]).toEqual([
      expect.stringMatching(/^The hourly check ran already\. It ended .*\d\d:01.*\.$/),
      { description: '2 new problems' },
    ]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(pressed).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByRole('button', runHourly)).toBeTruthy();
  });

  it.each([
    ['by itself', false],
    ['while the daily check still runs', true],
  ])('says to a new person that the first check runs, at the top and in Runs, and brings the result %s', async (_when, daily) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const withDaily = (feed: FeedResponse) => {
        feed.status.kinds.daily = { ...kind, running: daily };
        return feed;
      };
      let feed = withDaily(feedOf(null, true, 'running'));
      let found: unknown = NOTHING;
      show((url) =>
        url.pathname === '/api/feed' ? Response.json(feed) : url.pathname === '/api/problems' ? Response.json(found) : undefined,
      );
      const seen: string[] = [];
      expect(await heading('Your first check is running')).toBeTruthy();
      expect(screen.queryByTestId('ring-middle')).toBeNull();
      const watch = new MutationObserver(() => seen.push(screen.queryByRole('heading', { level: 1 })?.textContent ?? ''));
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
      // Nobody has looked yet: nothing says that all is well.
      for (const text of ['Nothing to fix right now.', 'No results yet.']) expect(screen.queryByText(text)).toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
      expect(await screen.findAllByText('Your first check is running')).toHaveLength(daily ? 3 : 2);
      expect(screen.queryByRole('button', runHourly)).toBeNull();
      fireEvent.click(screen.getByRole('tab', { name: 'Signals' }));
      expect(await screen.findByText('No results yet.')).toBeTruthy();

      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
      found = { items: [critical({})], total: 1, live: matching, matching };
      feed = withDaily(feedOf(ENDED, false));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await heading('You have 1 open problem')).toBeTruthy();
      expect(await screen.findByTestId('ring-middle')).toBeTruthy();
      watch.disconnect();
      // Not even for a moment.
      expect(seen).not.toContain('No open problems');
      fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
      expect(await screen.findByRole('button', runHourly)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['failed', 'Your first check did not finish'],
    ['none', 'Madison has not checked your ads yet'],
  ] as const)('with the first check %s, says so with the next time, and not that nothing is to fix', async (state, title) => {
    const feed = feedOf(null, false, state);
    feed.status.kinds.hourly.nextAt = '2026-10-13T09:00:00.000Z';
    show((url) => (url.pathname === '/api/feed' ? Response.json(feed) : undefined));
    expect(await heading(title)).toBeTruthy();
    expect(screen.getByText(state === 'failed' ? /^Madison tries again at \d\d:00\.$/ : /^The next check is at \d\d:00\.$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run check' })).toBeNull();
    expect(await screen.findByText('No results yet.')).toBeTruthy();
    expect(screen.queryByTestId('ring-middle')).toBeNull();
    expect(screen.queryByText('Nothing to fix right now.')).toBeNull();
  });

  it.each([
    ['running', 'The check is running'],
    ['failed', 'The last check did not finish'],
    ['none', 'Madison has not checked this ad account yet'],
  ] as const)('calls no check the first one after a change of the ad account: %s', async (state, title) => {
    const feed = feedOf(null, state === 'running', state);
    feed.status.hadResults = true;
    show((url) => (url.pathname === '/api/feed' ? Response.json(feed) : undefined));
    expect(await heading(title)).toBeTruthy();
    expect(screen.queryByTestId('ring-middle')).toBeNull();
    await openRuns();
    expect(screen.queryByText(/first check/)).toBeNull();
    expect(screen.queryByText('No open problems')).toBeNull();
  });

  it('shows the error of a check that failed, and says nothing new when an account was left out', async () => {
    const answers = [
      { accounts: [{ status: 'parked', counts: null }] },
      {
        accounts: [
          { status: 'skipped', counts: null },
          { status: 'ok', counts: { opened: 1 } },
        ],
      },
    ];
    vi.mocked(toast.success).mockClear();
    show((url) => (url.pathname === '/api/sweep' ? Response.json(answers.shift()) : undefined));
    await openRuns();
    await userEvent.click(await screen.findByRole('button', runHourly));
    // No hourly check is planned here, so nothing is said of a next one.
    expect((await screen.findByRole('alert')).textContent).toBe('The hourly check could not read the campaigns.Try again');
    expect(toast.success).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.success).mock.calls[0]![1]).toEqual({ description: undefined });
  });
});

describe('a check by hand that starts none', () => {
  const refuse = (message: string, reason: string) => (url: URL) =>
    url.pathname === '/api/sweep' ? Response.json({ error: message, details: { reason } }, { status: 409 }) : undefined;
  const press = async () => {
    await userEvent.click(await screen.findByRole('tab', { name: 'Runs' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Run the hourly checks now' }));
  };
  const alertText = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);

  it('says that it ran often enough, and not as an error', async () => {
    show(refuse('This check ran twice in the last 20 hours. The next one starts by itself at 2099-12-22 06:00 UTC.', 'ran-enough'));
    await press();
    expect(await screen.findByText(/^This check ran twice in the last 20 hours\. The next one starts by itself on /)).toBeTruthy();
    expect(alertText()).toEqual([]);
  });

  it('says nothing of an error when one runs already', async () => {
    show(refuse('The hourly check is running.', 'runs'));
    await press();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run the hourly checks now' })).toBeTruthy());
    expect(alertText()).toEqual([]);
    expect(screen.queryByText('The hourly check is running.')).toBeNull();
  });

  it.each([
    ['no-account', 'Madison has no ad account to check. Choose one.', 'Choose ad account', '/ad-accounts'],
    ['no-key', 'The daily check needs an AI key: Madison writes a review with it.', 'Add AI key', '/settings#keys'],
  ])('has the way to what is missing: %s', async (reason, message, button, href) => {
    show(refuse(message, reason));
    await press();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole('link', { name: button }).getAttribute('href')).toBe(href);
    expect(alertText()).toEqual([]);
  });

  it('tells a member of a hosted workspace who does it, and has no button for them', async () => {
    const refused = refuse('Madison has no ad account to check. Choose one.', 'no-account');
    show(
      (url) => (url.pathname === '/api/workspace/members' ? Response.json({ you: 'member', members: [] }) : refused(url)),
      undefined,
      true,
    );
    await press();
    expect(await screen.findByText('Madison has no ad account to check. The owner of the workspace connects one.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Choose ad account' })).toBeNull();
  });

  it('starts one check for two presses at the same time', async () => {
    show((url) => (url.pathname === '/api/sweep' ? Response.json({ accounts: [{ status: 'ok', counts: { opened: 0 } }] }) : undefined));
    await userEvent.click(await screen.findByRole('tab', { name: 'Runs' }));
    const button = await screen.findByRole('button', { name: 'Run the hourly checks now' });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/sweep')).toHaveLength(1);
  });

  it('offers no check from the top of the page while the ad accounts are switched off', async () => {
    const accounts = FINE.accounts.map((account) => ({ ...account, firstCheck: 'off' as const }));
    const feed = { ...FINE, accounts, status: { ...FINE.status, firstCheck: 'failed' as const, hadResults: false } };
    show(at('/api/feed', feed));
    expect(await heading('Your first check did not finish')).toBeTruthy();
    expect(screen.getByText('These ad accounts are switched off in Madison.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run check' })).toBeNull();
  });

  it('runs the first check again from the top of the page while no other one is planned', async () => {
    const feed = { ...FINE, status: { ...FINE.status, firstCheck: 'failed' as const, hadResults: false } };
    show((url) =>
      url.pathname === '/api/feed'
        ? Response.json(feed)
        : url.pathname === '/api/sweep'
          ? Response.json({ accounts: [{ status: 'ok', counts: { opened: 0 } }] })
          : undefined,
    );
    expect(await heading('Your first check did not finish')).toBeTruthy();
    expect(screen.getByText('Run a check to try again.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Run check' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === '/api/sweep')).toBe(true));
  });
});

describe('two ad accounts, with a good check of one', () => {
  type Of = Partial<FeedResponse['accounts'][number]>;
  /** The daily check of the day after the feed was read. */
  const TOMORROW = { nextAt: '2026-10-14T08:20:00.000Z' };
  /** The feed of both, as the server joins them: Google was checked, and `meta` is the other one. */
  const feedWith = (
    meta: Of,
    { google = {}, ...over }: { google?: Of } & Partial<Pick<FeedResponse['status'], 'firstCheck' | 'hadResults'>> = {},
  ): FeedResponse => {
    const accounts = FINE.accounts.map((account) => ({ ...account, ...(account.platform === 'meta' ? meta : google) }));
    const hourly = {
      ...FINE.status.kinds.hourly,
      nextAt: '2026-10-13T09:00:00.000Z',
      running: accounts.some(({ running }) => running.includes('hourly')),
    };
    return { ...FINE, accounts, status: { ...FINE.status, ...over, kinds: { ...FINE.status.kinds, hourly } } };
  };

  it.each([
    ['failed', [], /^The check of Meta Ads did not finish\. The next check is at \d\d:00\.$/],
    ['none', [], /^Madison has not checked Meta Ads yet\. The next check is at \d\d:00\.$/],
    ['running', ['hourly'], /^The check of Meta Ads is running\.$/],
  ] as const)('says what is known of each one, with the other one %s', async (firstCheck, running, text) => {
    show(at('/api/feed', feedWith({ firstCheck, running: [...running] })));
    expect(await heading('No open problems on Google Ads')).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
    expect(await screen.findByText('Nothing to fix on Google Ads right now.')).toBeTruthy();
    expect(screen.queryByText('Nothing to fix right now.')).toBeNull();
    expect(await screen.findByTestId('ring-middle')).toBeTruthy();
  });

  it.each([
    ['of both', { dailyWaits: TOMORROW }, { google: { dailyWaits: TOMORROW } }],
    ['of the new one of two', { dailyWaits: TOMORROW }, {}],
  ] as const)('says "so far" while the daily alerts %s were not judged, with the reason in one place', async (_, meta, over) => {
    show(at('/api/feed', feedWith(meta, over)));
    expect(await heading('No open problems so far')).toBeTruthy();
    const list = await screen.findByText('Nothing to fix so far.');
    expect(list.querySelector('svg')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
    expect(await screen.findByText('No open problems so far.')).toBeTruthy();
    expect(screen.getAllByText(/^The daily check runs tomorrow at \d\d:20\.$/)).toHaveLength(1);
    for (const text of ['No open problems', 'Nothing to fix right now.', 'Your ads look fine.', /The next check is at/])
      expect(screen.queryByText(text)).toBeNull();
  });

  it.each([
    ['that runs now', { dailyWaits: TOMORROW, running: ['daily' as const] }, /^The daily check is running\.$/],
    ['whose hour has begun', { dailyWaits: { nextAt: '2026-10-13T08:00:00.000Z' } }, /^The daily check runs soon\.$/],
    ['of today', { dailyWaits: { nextAt: '2026-10-13T08:20:00.000Z' } }, /^The daily check runs at \d\d:20\.$/],
    ['that judged its alerts, while the hourly ones wait', { dailyWaits: { nextAt: null } }, /^The next check is at \d\d:00\.$/],
  ] as const)(
    'says when the alerts that wait are judged, with a daily check %s',
    async (_, { running = [], ...meta }: { running?: readonly 'daily'[]; dailyWaits: { nextAt: string | null } }, text) => {
      show(at('/api/feed', feedWith({ ...meta, running: [...running] })));
      expect(await heading('No open problems so far')).toBeTruthy();
      expect(screen.getAllByText(text)).toHaveLength(1);
      expect(screen.queryByText(/Not every check/)).toBeNull();
    },
  );

  describe('on the first day, after an hourly check that did not read the alerts', () => {
    const UNREAD = { notJudged: true } as const;
    /** In the time of the feed: at 08:20 of the day after. */
    const DAILY = { ...UNREAD, dailyWaits: TOMORROW, judgedAt: TOMORROW.nextAt };
    const NO_REPORT = { kind: 'no-report', since: '2026-10-13T08:00:00.000Z', nextAt: '2026-10-13T12:20:00.000Z', tooMuch: false } as const;
    const ENDED = /did not finish/;

    it.each(['hourly', 'daily'] as const)(
      'says that a check runs while the %s one is on its way, and not that the last one did not finish',
      async (kind) => {
        show(at('/api/feed', feedWith({ ...UNREAD, running: [kind] }, { google: UNREAD })));
        expect(await heading('The check is running')).toBeTruthy();
        expect(screen.queryByText(ENDED)).toBeNull();
        expect(screen.queryByText(/tries again|next check/)).toBeNull();
      },
    );

    it('says it of one of two, next to the one that was checked', async () => {
      show(at('/api/feed', feedWith({ ...UNREAD, running: ['daily'] })));
      expect(await heading('No open problems on Google Ads')).toBeTruthy();
      expect(screen.getByText('The check of Meta Ads is running.')).toBeTruthy();
      expect(screen.queryByText(ENDED)).toBeNull();
    });

    it('says that the last one did not finish while only a weekly one runs, which looks at none of these alerts', async () => {
      show(at('/api/feed', feedWith({ ...UNREAD, running: ['weekly'] }, { google: UNREAD })));
      expect(await heading('The last check did not finish')).toBeTruthy();
      expect(screen.getByText(/^Madison tries again at \d\d:00\.$/)).toBeTruthy();
    });

    it('names the second try of the day after a daily check that failed, and says nothing else', async () => {
      const failed = { ...DAILY, message: NO_REPORT };
      show(at('/api/feed', { ...feedWith({}), accounts: [{ ...FINE.accounts[1]!, ...failed }] }), ['meta']);
      expect(await screen.findByRole('heading', { level: 1, name: /^No daily report of Meta Ads/ })).toBeTruthy();
      expect(screen.getByText(/^Madison could not read the numbers of Meta Ads\. Madison tries again /)).toBeTruthy();
      expect(screen.queryByText(ENDED)).toBeNull();
    });

    it('names the next daily check, and no hourly one, when the daily alerts alone were not judged', async () => {
      show(at('/api/feed', { ...feedWith({}), accounts: [{ ...FINE.accounts[1]!, ...DAILY }] }), ['meta']);
      expect(await heading('The last check did not finish')).toBeTruthy();
      expect(screen.getByText(/^Madison tries again tomorrow at \d\d:20\.$/)).toBeTruthy();
      cleanup();
      show(at('/api/feed', feedWith(DAILY)));
      expect(await screen.findByText(/^The check of Meta Ads did not finish\. Madison tries again tomorrow at \d\d:20\.$/)).toBeTruthy();
      cleanup();
      // An hourly check looks at the alerts of the other one.
      show(at('/api/feed', feedWith(DAILY, { google: UNREAD })));
      expect(await heading('The last check did not finish')).toBeTruthy();
      expect(screen.getByText(/^Madison tries again at \d\d:00\.$/)).toBeTruthy();
    });
  });

  describe('while the next check is late', () => {
    const LATE = { lastCheckAt: '2026-10-10T07:08:00.000Z' };
    const lateBoth = (over: Parameters<typeof feedWith>[1] = {}, meta: Of = {}) =>
      feedWith({ ...LATE, ...meta }, { ...over, google: { ...LATE, ...over.google } });
    const LAST = /^The last check was on Sat,? 10 Oct at \d\d:08\.$/;
    const nothingElse = () => {
      for (const text of ['Nothing to fix right now.', 'Your ads look fine.', /next check|The daily check|tries again/])
        expect(screen.queryByText(text)).toBeNull();
    };

    it.each([
      ['with no problem', lateBoth()],
      ['while the daily alerts wait', lateBoth({ google: { dailyWaits: TOMORROW } })],
    ])('says when the last one was, and not that all is fine: %s', async (_, feed) => {
      show(at('/api/feed', feed));
      expect(await heading('No open problems so far')).toBeTruthy();
      expect(screen.getAllByText(LAST)).toHaveLength(1);
      expect((await screen.findByText('Nothing to fix so far.')).querySelector('svg')).toBeNull();
      nothingElse();
    });

    it('says it in place of the next try, where the last one did not finish', async () => {
      show(at('/api/feed', lateBoth({ firstCheck: 'failed' })));
      expect(await heading('The last check did not finish')).toBeTruthy();
      expect(screen.getAllByText(LAST)).toHaveLength(1);
      nothingElse();
    });

    it.each(['google', 'meta'] as const)(
      'says it of the checked one of two, when a message tells of the other one: %s is late',
      async (late) => {
        const of = {
          [late]: LATE,
          [late === 'google' ? 'meta' : 'google']: { message: { kind: 'not-active' } as const, notJudged: true as const },
        };
        show(at('/api/feed', feedWith(of.meta!, { google: of.google })));
        const name = late === 'google' ? 'Google Ads' : 'Meta Ads';
        expect(await heading(`No open problems on ${name} so far`)).toBeTruthy();
        expect(screen.getAllByText(new RegExp(`^The last check of ${name} was on Sat,? 10 Oct at \\d\\d:08\\.$`))).toHaveLength(1);
        nothingElse();
      },
    );

    it.each(['critical', 'warn'] as const)('says it under the count of the open problems: %s', async (severity) => {
      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity, state: 'open', count: 1 }];
      const items = [critical({ severity })];
      show((url) => at('/api/feed', lateBoth())(url) ?? at('/api/problems', { items, total: 1, live: matching, matching })(url));
      expect(await heading('You have 1 open problem')).toBeTruthy();
      expect(screen.getAllByText(LAST)).toHaveLength(1);
      nothingElse();
    });
  });

  it('says "so far" of the one that was checked, and why the other one was not', async () => {
    show(at('/api/feed', feedWith({ firstCheck: 'none' }, { google: { dailyWaits: TOMORROW } })));
    expect(await heading('No open problems on Google Ads so far')).toBeTruthy();
    expect(screen.getByText(/^Madison has not checked Meta Ads yet\./)).toBeTruthy();
    expect(await screen.findByText('Nothing to fix on Google Ads so far.')).toBeTruthy();
    expect(screen.queryByText(/The daily check/)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
    expect(await screen.findByText('No open problems on Google Ads so far.')).toBeTruthy();
  });

  describe('with a message', () => {
    const NO_REPORT = { kind: 'no-report', since: new Date().toISOString(), nextAt: null, tooMuch: true } as const;
    const NOT_ACTIVE = { kind: 'not-active' } as const;
    const PART = { kind: 'missing-days', missing: { from: '2026-08-01', to: '2026-08-09' } } as const;
    const title = 'No daily report of Meta Ads today';
    const setupWith = (ads: object[], over: object = {}) => at('/api/setup', { attention: true, zernio: 'connected', ads, ...over });

    it.each([
      ['every check ran', {}, /^The next check is at \d\d:00\.$/],
      ['one waits for its first round', { dailyWaits: TOMORROW }, /^The daily check runs tomorrow at \d\d:20\.$/],
    ] as const)('has it once, over a headline that is not too sure without the daily report of one of two: %s', async (_, more, below) => {
      show(at('/api/feed', feedWith({ message: NO_REPORT, ...more })));
      expect(await heading('No open problems so far')).toBeTruthy();
      expect(screen.getByText(below)).toBeTruthy();
      expect((await screen.findByText('Nothing to fix so far.')).querySelector('svg')).toBeNull();
      expect(screen.getAllByText(title)).toHaveLength(1);
      expect(screen.getAllByText('Meta has too much data to send at once.')).toHaveLength(1);
      expect(screen.queryByText(/of Google Ads today/)).toBeNull();
      await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
      expect(await screen.findByText('No open problems so far.')).toBeTruthy();
    });

    it('changes nothing on the count of open problems', async () => {
      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
      const feed = at('/api/feed', feedWith({ message: NO_REPORT }));
      show((url) => feed(url) ?? at('/api/problems', { items: [critical({})], total: 1, live: matching, matching })(url));
      expect(await heading('You have 1 open problem')).toBeTruthy();
      expect(screen.getAllByText(title)).toHaveLength(1);
      expect(screen.queryByText(/so far/)).toBeNull();
    });

    it('does not say that there is no problem when no alert was checked', async () => {
      show(at('/api/feed', { ...feedWith({}), accounts: [{ ...FINE.accounts[1], message: NO_REPORT, notJudged: true }] }), ['meta']);
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy();
    });

    it('says of two that only the checked one has no problem', async () => {
      show(at('/api/feed', feedWith({}, { google: { message: NOT_ACTIVE, notJudged: true } })));
      expect(await heading('No open problems on Meta Ads')).toBeTruthy();
      expect(screen.getByText('Google says that this ad account is not active')).toBeTruthy();
      expect(screen.getByText('Madison gets no new numbers until it is active again in Google Ads.')).toBeTruthy();
      expect(screen.queryByText(/did not finish/)).toBeNull();
    });

    it('says that the last check did not finish where nothing else tells why', async () => {
      show(at('/api/feed', { ...feedWith({}), accounts: [{ ...FINE.accounts[0], notJudged: true }] }), ['google']);
      expect(await heading('The last check did not finish')).toBeTruthy();
      expect(screen.queryByText(/No open problems|Nothing to fix right now/)).toBeNull();
    });

    it('waits while the alerts of the ad account are not set up, which needs a person first', async () => {
      const feed = feedWith({ message: NO_REPORT, notJudged: true });
      const unwatched = { state: 'missing' as const, platforms: ['meta' as const], checked: ['google' as const], problem: null };
      show(at('/api/feed', { ...feed, status: { ...feed.status, unwatched } }));
      expect(await heading(/^Madison does not watch your Meta Ads/)).toBeTruthy();
      expect(screen.queryByText(title)).toBeNull();
    });

    it('has one title when both ad accounts have a message, with each one readable', async () => {
      const both = { notJudged: true } as const;
      show(at('/api/feed', feedWith({ ...both, message: NO_REPORT }, { google: { ...both, message: NOT_ACTIVE } })));
      expect(await heading('Google says that this ad account is not active')).toBeTruthy();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    });

    it('leaves the missing days of an older week to the card and the report', async () => {
      show(at('/api/feed', feedWith({ message: PART })));
      expect(await heading('No open problems')).toBeTruthy();
      expect(screen.queryByText(/are missing/)).toBeNull();
    });

    describe('that the daily review failed', () => {
      const failed = (over: object = {}) =>
        ({ kind: 'no-review', reason: 'credit', provider: 'claude', since: new Date().toISOString(), nextAt: null, ...over }) as const;
      const look = (feed: object, { you, setup = {} }: { you?: 'owner' | 'member'; setup?: object } = {}) => {
        const answers = [
          at('/api/feed', feed),
          at('/api/setup', { attention: false, zernio: 'connected', ads: [], cloud: you !== undefined, ...setup }),
          at('/api/workspace/members', { you, me: you, members: [], invites: [] }),
        ];
        show((url) => answers.map((answer) => answer(url)).find((answer) => answer !== undefined));
      };
      const both = (one: object, two: object) => feedWith({ message: one as never }, { google: { message: two as never } });
      const CREDIT = 'No daily report today: add credit at Anthropic.';

      it('has one message for both ad accounts, with no logo of one, over a headline that is not too sure', async () => {
        look(both(failed(), failed()));
        const [title] = await screen.findAllByText(CREDIT);
        expect(title.querySelector('svg, img')).toBeNull();
        expect(screen.getAllByText(/^No daily report/)).toHaveLength(1);
        expect(await heading('No open problems so far')).toBeTruthy();
      });

      it('names the one of two that has no report, and says first what a person can do', async () => {
        look(feedWith({ message: failed() as never }));
        expect((await screen.findAllByText('No daily report of Meta Ads today: add credit at Anthropic.')).length).toBeGreaterThan(0);
        cleanup();
        look(both(failed(), failed({ reason: 'down', provider: 'gemini' })));
        expect((await screen.findAllByText(CREDIT)).length).toBeGreaterThan(0);
        expect(screen.queryByText(/did not answer/)).toBeNull();
      });

      it.each([
        ['key', 'Change key', '/settings#key-anthropic'],
        ['no-key', 'Add key', '/settings#key-anthropic'],
        ['model', 'Change model', '/settings#keys'],
        ['day', 'Change model', '/settings#keys'],
      ])('gives an owner the button that ends it, and a member none: %s', async (reason, label, href) => {
        look(both(failed({ reason }), failed({ reason })), { you: 'owner' });
        const [button] = await screen.findAllByRole('link', { name: label });
        expect(button.getAttribute('href')).toBe(href);
        cleanup();
        look(both(failed({ reason }), failed({ reason })), { you: 'member' });
        expect((await screen.findAllByText(/^No daily report today: (the owner must|the )/)).length).toBeGreaterThan(0);
        expect(screen.queryByRole('link', { name: label })).toBeNull();
      });

      it.each(['credit', 'limit', 'request', 'down', 'too-long'])('has no button where Settings do not help: %s', async (reason) => {
        look(both(failed({ reason }), failed({ reason })), { you: 'owner' });
        await screen.findAllByText(/^No daily report today/);
        expect(screen.queryByRole('link', { name: /key|model|Settings/i })).toBeNull();
      });

      it('goes to the Settings of a self-hosted Madison, which has no members', async () => {
        look(both(failed({ reason: 'login' }), failed({ reason: 'login' })));
        const [button] = await screen.findAllByRole('link', { name: 'Open Settings' });
        expect(button.getAttribute('href')).toBe('/settings');
        expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/workspace/members'))).toBe(false);
      });

      it('is gone once the model has its login again, and another reason stays', async () => {
        const login = failed({ reason: 'login' });
        const title = 'No daily report today: log in to Anthropic again.';
        look(both(login, login), { setup: { claude: { state: 'unknown' } } });
        expect((await screen.findAllByText(title)).length).toBeGreaterThan(0);
        cleanup();
        for (const setup of [{ claude: { state: 'ok' } }, { model: { runtime: 'codex', signedIn: true, needed: false } }]) {
          look(both(login, failed()), { setup });
          expect((await screen.findAllByText(/^No daily report of Google Ads today: add credit at Anthropic\.$/)).length).toBeGreaterThan(
            0,
          );
          cleanup();
          look(both(login, login), { setup });
          expect(await heading('No open problems so far')).toBeTruthy();
          await waitFor(() => expect(screen.queryByText(/^No daily report/)).toBeNull());
          cleanup();
        }
      });

      it.each([
        ['there is no model', { modelNone: true }],
        ['the login of the model ended', { attention: true, claude: { state: 'needed' } }],
      ])('waits for the bar when %s', async (_, setup) => {
        look(both(failed(), failed()), { setup });
        expect(await heading('No open problems so far')).toBeTruthy();
        await waitFor(() => expect(screen.queryByText(CREDIT)).toBeNull());
      });

      it('leaves its line out of the card of the checks only while the top says it, and not while the bar is there', async () => {
        const line = /^Madison's daily review: Your Anthropic account/;
        const lines = async (setup: object) => {
          const feed = both(failed(), failed());
          const lastJob = { kind: 'daily-review', status: 'failed', error: 'Your Anthropic account has no credit left.', finishedAt: null };
          look(
            { ...feed, status: { ...feed.status, kinds: { ...feed.status.kinds, daily: { ...feed.status.kinds.daily, lastJob } } } },
            { setup },
          );
          await userEvent.click(await screen.findByRole('button', { name: 'Checks' }));
          await userEvent.click(await screen.findByRole('tab', { name: 'Status' }));
          return screen;
        };
        expect(await (await lines({ modelNone: true })).findByText(line)).toBeTruthy();
        expect(screen.queryByText(CREDIT)).toBeNull();
        cleanup();
        const said = await lines({});
        expect((await said.findAllByText(CREDIT)).length).toBeGreaterThan(0);
        expect(said.queryByText(line)).toBeNull();
      });

      it('is no reason for a check that judged nothing', async () => {
        const one = { message: failed() as never, notJudged: true as const };
        look(feedWith(one, { google: one }));
        expect(await heading('The last check did not finish')).toBeTruthy();
        expect((await screen.findAllByText(CREDIT)).length).toBeGreaterThan(0);
      });
    });

    describe('that the checks are stopped', () => {
      const STOPPED = { message: { kind: 'stopped', nextAt: null }, notJudged: true } as const;
      const removed = [
        { platform: 'google', state: 'connected', customerId: 'google', issues: [] },
        { platform: 'meta', state: 'not_found', customerId: 'meta', issues: [] },
      ];
      const stoppedTitle = 'Madison stopped the checks of Meta Ads, because it no longer finds this connection in Zernio.';
      const people = (you: string) =>
        at('/api/workspace/members', {
          you,
          me: you,
          members: [{ userId: 'owner', name: 'Ana', email: 'ana@example.org', role: 'owner' }],
          invites: [],
        });
      const look = (feed: object, ads: object[], { you, on }: { you?: string; on?: ('google' | 'meta')[] } = {}) => {
        const answers = [at('/api/feed', feed), setupWith(ads, { cloud: you !== undefined }), people(you ?? 'owner')];
        show((url) => answers.map((answer) => answer(url)).find((answer) => answer !== undefined), on);
      };

      it('says so over the one of two that it is of, with the button to the page that connects it', async () => {
        look(feedWith(STOPPED), removed);
        expect(await heading('No open problems on Google Ads')).toBeTruthy();
        const [button] = await screen.findAllByRole('link', { name: 'Connect Meta Ads' });
        expect(button.getAttribute('href')).toBe('/ad-accounts');
        expect(screen.getAllByText(stoppedTitle).length).toBeGreaterThan(0);
        expect(screen.getAllByText('Connect it again to start the checks.').length).toBeGreaterThan(0);
      });

      it.each(['done', 'failed', 'none'] as const)(
        'has no word of problems under it when it is the only one: first check %s',
        async (firstCheck) => {
          const feed = feedWith({});
          const accounts = [{ ...FINE.accounts[1], ...STOPPED, firstCheck }];
          look({ ...feed, accounts, status: { ...feed.status, firstCheck } }, [removed[1]], { on: ['meta'] });
          expect(await heading(stoppedTitle)).toBeTruthy();
          expect(screen.queryByText(/No open problems|Nothing to fix right now|did not finish|tries again|has not checked/)).toBeNull();
        },
      );

      it('tells a member whom to ask, with no button, and an owner has it', async () => {
        look(feedWith(STOPPED), removed, { you: 'member' });
        expect((await screen.findAllByText('Ask the owner to connect it again.')).length).toBeGreaterThan(0);
        expect(screen.queryByRole('link', { name: 'Connect Meta Ads' })).toBeNull();
        cleanup();
        look(feedWith(STOPPED), removed, { you: 'owner' });
        expect((await screen.findAllByRole('link', { name: 'Connect Meta Ads' })).length).toBeGreaterThan(0);
      });

      it('says once that it is connected again, until the next check', async () => {
        look(feedWith(STOPPED), removed);
        await screen.findByText(stoppedTitle);
        cleanup();
        look(feedWith(STOPPED), [removed[0], { ...removed[1], state: 'connected' }]);
        expect(await screen.findByText('Meta Ads is connected again')).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Connect Meta Ads' })).toBeNull();
      });

      const back = removed.map((one) => ({ ...one, state: 'connected' }));
      it.each([
        [
          'none, when all are stopped',
          feedWith(STOPPED, { google: STOPPED }),
          removed.map((one) => ({ ...one, state: 'not_found' })),
          true,
        ],
        [
          'them, when only the first one is stopped',
          feedWith({}, { google: STOPPED }),
          [{ ...removed[0], state: 'not_found' }, back[1]],
          false,
        ],
        ['them, when only the second one is stopped', feedWith(STOPPED), removed, false],
        ['none, when the other one is switched off', feedWith(STOPPED, { google: { firstCheck: 'off' } }), removed, true],
        ['them, when the connections are back', feedWith(STOPPED, { google: STOPPED }), back, false],
      ])('starts of the checks of both ad accounts %s', async (_, feed, ads, off) => {
        look(feed, ads);
        await screen.findAllByText(/^Madison stopped the checks of|is connected again$/);
        await userEvent.click(screen.getByRole('tab', { name: 'Runs' }));
        const buttons = await screen.findAllByRole('button', { name: /^Run the .+ checks now$/ });
        await waitFor(() => expect(buttons.map((button) => (button as HTMLButtonElement).disabled)).toEqual([off, off, off]));
      });
    });

    it.each([
      ['no daily report', NO_REPORT, /No daily report/],
      ['not active', NOT_ACTIVE, /is not active/],
    ])('waits while the login of the ad account has ended, which has its own bar: %s', async (_, message, text) => {
      const ended = [{ platform: 'meta', state: 'reconnect', customerId: 'meta' }];
      const feed = at('/api/feed', feedWith({ message }));
      show((url) => feed(url) ?? setupWith(ended)(url));
      expect(await heading(/^No open problems( so far)?$/)).toBeTruthy();
      await waitFor(() => expect(screen.queryByText(text)).toBeNull());
      cleanup();
      // The ended login of the other ad account says nothing of this one.
      show((url) => feed(url) ?? setupWith([{ platform: 'google', state: 'reconnect', customerId: 'google' }])(url));
      expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
    });
  });

  describe('with the login of an ad account ended, which the bar over the page says', () => {
    const setupWith = (...ended: string[]) =>
      at('/api/setup', {
        attention: true,
        zernio: 'connected',
        ads: ['google', 'meta'].map((platform) => ({
          platform,
          customerId: platform,
          state: ended.includes(platform) ? 'reconnect' : 'connected',
          issues: [],
        })),
      });
    const look = (feed: object, ended: string[], on?: ('google' | 'meta')[]) =>
      show((url) => at('/api/feed', feed)(url) ?? setupWith(...ended)(url), on);
    const unread = { firstCheck: 'failed' } as const;
    const second = /did not finish|tries again|has not checked/;
    const only = (firstCheck: 'failed' | 'done', more: object) => {
      const feed = feedWith({});
      return { ...feed, accounts: [{ ...FINE.accounts[1], firstCheck, ...more }], status: { ...feed.status, firstCheck } };
    };

    it.each([
      ['its first check', only('failed', {})],
      ['its last check', only('done', { notJudged: true })],
    ])('has no second message for the only one: %s', async (_, feed) => {
      look(feed, ['meta'], ['meta']);
      expect(await screen.findByText('No results yet.')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText(second)).toBeNull());
      // An empty card is no card.
      expect(screen.queryByRole('region', { name: 'Overview' })).toBeNull();
      cleanup();
      look(feed, [], ['meta']);
      expect(await heading(/did not finish$/)).toBeTruthy();
    });

    it('says what is known of the other one, and not that the check of this one did not finish', async () => {
      look(feedWith(unread), ['meta']);
      expect(await heading('No open problems on Google Ads')).toBeTruthy();
      await waitFor(() => expect(screen.queryByText(second)).toBeNull());
      cleanup();
      look(feedWith(unread), ['google']);
      expect(await screen.findByText(/^The check of Meta Ads did not finish\./)).toBeTruthy();
    });

    it('still says it when a check of an ad account with a good login did not finish either', async () => {
      const both = { notJudged: true } as const;
      look(feedWith(both, { google: both }), ['meta']);
      expect(await heading('The last check did not finish')).toBeTruthy();
    });

    it('keeps the open problems', async () => {
      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
      const problems = at('/api/problems', { items: [critical({ platform: 'meta' })], total: 1, live: matching, matching });
      const feed = at('/api/feed', only('done', { notJudged: true }));
      show((url) => feed(url) ?? problems(url) ?? setupWith('meta')(url), ['meta']);
      expect(await heading('You have 1 open problem')).toBeTruthy();
    });
  });

  it('keeps the count of the open problems as it is while the daily alerts wait', async () => {
    const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
    const feed = feedWith({ dailyWaits: TOMORROW });
    show((url) => at('/api/feed', feed)(url) ?? at('/api/problems', { items: [critical({})], total: 1, live: matching, matching })(url));
    expect(await heading('You have 1 open problem')).toBeTruthy();
    expect(screen.queryByText(/so far|The daily check/)).toBeNull();
  });

  it('says nothing of one whose checks are switched off', async () => {
    show(at('/api/feed', feedWith({ firstCheck: 'off' })));
    expect(await heading('No open problems')).toBeTruthy();
    expect(await screen.findByText('Nothing to fix right now.')).toBeTruthy();
  });

  it('has the ring in the first hour as soon as one was checked, while the other one is', async () => {
    show(at('/api/feed', feedWith({ firstCheck: 'running', running: ['hourly'] }, { firstCheck: 'running', hadResults: false })));
    expect(await heading('Your first check is running')).toBeTruthy();
    expect((await screen.findByTestId('ring-middle')).textContent).toBe('Open 0 problems');
    expect(screen.queryByText('Nothing to fix right now.')).toBeNull();
  });

  it('brings what the check of one found while the other one still runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let feed = feedWith({ running: ['hourly'] }, { google: { running: ['hourly'] } });
      let found: unknown = NOTHING;
      show((url) =>
        url.pathname === '/api/feed' ? Response.json(feed) : url.pathname === '/api/problems' ? Response.json(found) : undefined,
      );
      expect(await heading('No open problems')).toBeTruthy();
      const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 1 }];
      found = { items: [critical({})], total: 1, live: matching, matching };
      feed = feedWith({ running: ['hourly'] });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await heading('You have 1 open problem')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the checks that did not run', () => {
  /** The feed as the server narrows it: the card has the checks of the first ad account in view. */
  const feedOf =
    (
      missed: Partial<Record<'google' | 'meta', number>>,
      { watched = ['google', 'meta'], running = false }: { watched?: ('google' | 'meta')[]; running?: boolean } = {},
    ): Answer =>
    (url) => {
      if (url.pathname !== '/api/feed') return undefined;
      const only = url.searchParams.get('platform');
      const accounts = FINE.accounts
        .filter(({ platform }) => watched.includes(platform) && (!only || platform === only))
        .map((account) => ({ ...account, checksNotRun: missed[account.platform] }));
      const checks = Array.from({ length: missed[accounts[0].platform] ?? 0 }, (_, index) => ({
        ...FINE.status.checks[0],
        key: `check-${index}` as 'spend-pace',
        label: `Check ${index} of ${accounts[0].platform}`,
        state: 'skipped' as const,
      }));
      const hourly = { ...FINE.status.kinds.hourly, running };
      return Response.json({ ...FINE, accounts, status: { ...FINE.status, checks, kinds: { ...FINE.status.kinds, hourly } } });
    };
  const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
  const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));

  it.each([
    ['1 check did not run on Google Ads', { google: 1 }, 'Google Ads', 1],
    ['4 checks did not run on Meta Ads', { meta: 4 }, 'Meta Ads', 4],
    ['6 checks did not run on Google Ads and Meta Ads', { google: 2, meta: 4 }, 'Google Ads', 2],
  ] as const)('are counted on both ad accounts, and a press shows them: %s', async (name, missed, platform, shown) => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    show(feedOf(missed));
    await press(name);
    expect(await screen.findByRole('heading', { name: `Checks of ${platform}` })).toBeTruthy();
    expect(pressed(platform)).toBe('true');
    expect(screen.getByRole('tab', { name: 'Runs' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('img', { name: /^Check \d of/ })).toHaveLength(shown);
    // With one ad account in view, the button says its number with no name.
    expect(screen.getByRole('button', { name: shown === 1 ? '1 check did not run' : `${shown} checks did not run` })).toBeTruthy();
    // The lists were not on the page while the feed of that platform loaded.
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect((scrolled.mock.contexts[0] as Element).isConnected).toBe(true);
    // Another platform after it does not move the page.
    await press('All');
    expect(await screen.findByRole('button', { name })).toBeTruthy();
    expect(scrolled).toHaveBeenCalledTimes(1);
    scrolled.mockRestore();
  });

  it('are none: the button opens Runs, with all platforms still picked', async () => {
    show(feedOf({}));
    await press('Checks');
    expect(await screen.findByRole('heading', { name: 'Checks of Google Ads' })).toBeTruthy();
    expect(pressed('All')).toBe('true');
  });

  it('are not said while a check runs, and the press keeps the platforms', async () => {
    show(feedOf({ meta: 4 }, { running: true }));
    await press('Checks running');
    expect(await screen.findByRole('heading', { name: 'Checks of Google Ads' })).toBeTruthy();
    expect(pressed('All')).toBe('true');
  });

  it('have no platform where Madison watches one ad account', async () => {
    show(feedOf({ meta: 4 }, { watched: ['meta'] }), ['meta']);
    await press('4 checks did not run');
    expect(await screen.findByRole('heading', { name: 'Checks' })).toBeTruthy();
  });
});

describe('the platforms', () => {
  it('says the platform of each problem to a screen reader, in the actions at the top and in Signals', async () => {
    const matching: LiveCount[] = [{ checkKey: 'spend-pace', severity: 'critical', state: 'open', count: 2 }];
    const items = [critical({ id: 'g' }), critical({ id: 'm', platform: 'meta', headline: 'Meta spends too much' })];
    show(at('/api/problems', { items, total: 2, live: matching, matching }));
    await screen.findByRole('button', { name: 'Meta spends too much' });
    for (const name of ['Google', 'Meta']) expect(screen.getAllByRole('img', { name })).toHaveLength(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
    await waitFor(() => {
      for (const name of ['Google', 'Meta']) expect(screen.getAllByRole('img', { name })).toHaveLength(2);
    });
  });

  it('keeps the choice when one platform does not load', async () => {
    show((url) => (url.pathname === '/api/feed' && url.searchParams.get('platform') === 'meta' ? down() : undefined));
    await userEvent.click(await screen.findByRole('button', { name: 'Meta Ads' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await userEvent.click(within(screen.getByRole('group', { name: 'Ad platform' })).getByRole('button', { name: 'All' }));
    expect(await heading('No open problems')).toBeTruthy();
  });
});

describe('a report that a person cleared', () => {
  const report = (id: string, builtAt: string, dismissedAt: string | null) =>
    ({
      type: 'report',
      id,
      entry: {
        id,
        platform: 'google',
        builtAt,
        currency: 'EUR',
        report: { kind: 'daily', date: builtAt.slice(0, 10) },
        figures: null,
        kpis: null,
        writeUp: 'written',
        campaign: null,
        item: {
          id: `item-${id}`,
          kind: 'brief',
          platform: 'google',
          title: id,
          body: '',
          writeup: null,
          dismissedAt,
          publishedAt: builtAt,
          findingIds: [],
          actions: [{ label: 'Budget', action: `Do what ${id} says`, target: 'Helmets', rationale: 'It sells.' }],
        },
      },
    }) as unknown as StreamEntry;

  it('leaves no actions of the day before in its place', async () => {
    const today = report('today', '2026-10-13T06:20:00.000Z', '2026-10-13T07:00:00.000Z');
    const yesterday = report('yesterday', '2026-10-12T06:20:00.000Z', null);
    show((url) => {
      if (url.pathname !== '/api/stream') return undefined;
      const items = url.searchParams.get('showCleared') === 'true' ? [today] : [yesterday];
      return Response.json({ items, total: 1, usefulness: null });
    });
    expect(await screen.findByText('Nothing to fix right now.')).toBeTruthy();
    expect(screen.queryByText('Do what yesterday says')).toBeNull();
  });
});

describe('ad accounts that no check watches', () => {
  const ALLOW = 'Allow changes';
  const SENTENCE =
    'Madison can see your ads, but can’t create alerts or change anything. To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio. Madison changes your ads only when you approve it, or by a rule that you set to automatic.';
  type Unwatched = NonNullable<FeedResponse['status']['unwatched']>;
  const none = (over: Partial<Unwatched> = {}): Unwatched => ({
    state: 'missing',
    platforms: ['google', 'meta'],
    checked: [],
    problem: 'Madison may not change ad rules in Zernio.',
    ...over,
  });
  const keysOf = ({ mayWrite = false, canChange = true } = {}) => ({
    keys: {},
    canChange,
    zernioLogin: { state: 'connected', workspaceName: 'Acme', mayWrite, connectedBy: 'u1' },
  });
  const see = (
    unwatched: Unwatched,
    { keys = keysOf(), cloud = true, running = false, more }: { keys?: object; cloud?: boolean; running?: boolean; more?: Answer } = {},
  ) => {
    const hourly = { ...FINE.status.kinds.hourly, running, nextAt: '2026-10-13T09:00:00.000Z' };
    const status = { ...FINE.status, unwatched, kinds: { ...FINE.status.kinds, hourly } };
    show(
      (url) => more?.(url) ?? at('/api/feed', { ...FINE, status })(url) ?? at('/api/settings/keys', keys)(url),
      ['google', 'meta'],
      cloud,
    );
  };
  const saysAllIsFine = () =>
    [/^No open problems/, 'Nothing to fix right now.', 'Your ads look fine.'].flatMap((text) => screen.queryAllByText(text));

  it('is the title, with the way to Zernio for an owner whose login may only read, and nothing says that all is fine', async () => {
    see(none());
    expect(await heading('Madison does not watch your ads yet')).toBeTruthy();
    expect(await screen.findByRole('button', { name: ALLOW })).toBeTruthy();
    expect(screen.getByText(SENTENCE)).toBeTruthy();
    expect(await screen.findByText('No results yet.')).toBeTruthy();
    expect(saysAllIsFine()).toEqual([]);
    expect(screen.queryByTestId('ring-middle')).toBeNull();
    // The button says why, so the server's own sentence is not there too.
    expect(screen.queryByText('Madison may not change ad rules in Zernio.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Checks' }).querySelector('.bg-foreground, .bg-muted-foreground')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
    await waitFor(() => expect(screen.getAllByText('No results yet.')).toHaveLength(2));
    expect(saysAllIsFine()).toEqual([]);
  });

  it('starts at Monitoring, to come back to it', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    see(none(), { more: at('/api/settings/zernio-login', { url: 'https://zernio.example/oauth' }) });
    await userEvent.click(await screen.findByRole('button', { name: ALLOW }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://zernio.example/oauth'));
    const [, init] = (vi.mocked(fetch).mock.calls as unknown as [string, RequestInit?][]).find(([url]) => url.endsWith('/zernio-login'))!;
    expect(JSON.parse(String(init?.body))).toEqual({ from: 'monitoring', wish: 'allow' });
  });

  it('keeps its own title while daily alerts wait too', async () => {
    see(none(), { more: undefined });
    expect(await heading('Madison does not watch your ads yet')).toBeTruthy();
    expect(screen.queryByText(/so far|The daily check/)).toBeNull();
  });

  it('says to a member who acts, with no button', async () => {
    see(none(), { keys: keysOf({ canChange: false }) });
    expect(
      await screen.findByText(
        'Madison can see your ads, but can’t create alerts or change anything. Ask the owner of the workspace to allow it.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: ALLOW })).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('keeps an open problem first, and the button is still there', async () => {
    const matching: LiveCount[] = [{ checkKey: 'user-rule', severity: 'critical', state: 'open', count: 1 }];
    see(none(), { more: at('/api/problems', { items: [critical({})], total: 1, live: matching, matching }) });
    expect(await heading('You have 1 open problem')).toBeTruthy();
    expect(screen.getByText('Madison does not watch your ads yet')).toBeTruthy();
    expect((await screen.findByTestId('ring-middle')).textContent).toBe('Fix now 1 critical');
    expect(await screen.findByRole('button', { name: ALLOW })).toBeTruthy();
  });

  it('names the one platform of two, and what is empty is said of the other one only', async () => {
    see(none({ platforms: ['meta'], checked: ['google'] }));
    expect(await heading('Madison does not watch your Meta Ads yet')).toBeTruthy();
    // Google Ads was checked, so its 0 is an answer.
    expect((await screen.findByTestId('ring-middle')).textContent).toBe('Open 0 problems');
    const empty = await screen.findByText('Nothing to fix on Google Ads right now.');
    expect(empty.querySelector('svg')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Signals' }));
    expect(await screen.findByText('No open problems on Google Ads.')).toBeTruthy();
  });

  it.each([
    ['the login may change ads', { keys: keysOf({ mayWrite: true }) }],
    ['a self-hosted Madison, which has no such login', { cloud: false }],
  ])('says why it did not work, with no button: %s', async (_name, options) => {
    see(none({ problem: 'Zernio is busy.' }), options);
    expect(await heading('Madison does not watch your ads yet')).toBeTruthy();
    expect(await screen.findByText('Zernio is busy.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ALLOW })).toBeNull();
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(asked.includes('/api/settings/keys')).toBe('keys' in options);
  });

  it.each([
    [
      'the alerts are gone in Zernio',
      { problem: null, gone: true as const },
      keysOf({ mayWrite: true }),
      'Madison does not watch your ads',
      "Madison's alerts in Zernio are missing or turned off.",
    ],
    [
      'the server does not say what the login may do',
      { problem: 'Zernio is busy.' },
      null,
      'Madison does not watch your ads yet',
      'Zernio is busy.',
    ],
  ])('is never a title alone: %s', async (_name, over, keys, title, text) => {
    const broken: Answer = (url) => (url.pathname === '/api/settings/keys' ? down() : undefined);
    see(none(over), keys ? { keys } : { more: broken });
    expect(await heading(title)).toBeTruthy();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: ALLOW })).toBeNull();
  });

  it.each([
    ['making', false, 'Madison is setting up its checks', null],
    ['made', false, "Madison's checks are set up", /^The next check is at/],
    ['made', true, 'The check is running', null],
  ] as const)('after the person allowed it: %s, with a check that runs: %s', async (state, running, title, text) => {
    see(none({ state, problem: null }), { running });
    expect(await heading(title)).toBeTruthy();
    if (text) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByTestId('ring-middle')).toBeNull();
    expect(screen.queryByRole('button', { name: ALLOW })).toBeNull();
    expect(saysAllIsFine()).toEqual([]);
  });

  it('says that the check did not run when it does not come after the alerts were made, and not that all is set up', async () => {
    see(none({ state: 'made', problem: null, late: true }));
    expect(await heading('The last check did not run')).toBeTruthy();
    expect(screen.getByText('Start it in Runs.')).toBeTruthy();
    expect(screen.queryByText("Madison's checks are set up")).toBeNull();
    expect(saysAllIsFine()).toEqual([]);
    cleanup();
    see(none({ state: 'made', problem: null, late: true }), { running: true });
    expect(await heading('The check is running')).toBeTruthy();
    expect(screen.queryByText('Start it in Runs.')).toBeNull();
  });
});
