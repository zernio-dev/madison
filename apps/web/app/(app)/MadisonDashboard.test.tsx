// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeedResponse, LiveCount, Problem, StreamEntry } from '@madison/core/madison';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
  });
  const openRuns = async () => userEvent.click(await screen.findByRole('tab', { name: 'Runs' }));
  const runHourly = { name: 'Run the hourly checks now' };

  it('shows the check that ended just before the press, with its time and what it found, and no error', async () => {
    const pressed: string[] = [];
    show((url) => {
      if (url.pathname === '/api/feed') return Response.json(feedOf(ENDED, false));
      if (url.pathname !== '/api/sweep') return undefined;
      pressed.push(url.pathname);
      return Response.json({ since: { google: ENDED.startedAt } });
    });
    await openRuns();
    await userEvent.click(await screen.findByRole('button', runHourly));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.success).mock.calls[0]).toEqual([
      expect.stringMatching(/^The hourly check ended .*\d\d:01.*\.$/),
      { description: '2 new problems' },
    ]);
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
    expect(screen.getByText(/^The next check is at \d\d:00\.$/)).toBeTruthy();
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
    expect(await screen.findByText('The hourly check could not read any data. The next one runs by itself.')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', runHourly));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.success).mock.calls[0]![1]).toEqual({ description: undefined });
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
  const SENTENCE = 'Madison makes its alerts in Zernio. It changes your ads only when you approve, or by a rule that you set to automatic.';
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
    expect(screen.getByRole('button', { name: 'Checks' }).querySelector('.bg-success')).toBeNull();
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
    expect(JSON.parse(String(init?.body))).toEqual({ from: 'monitoring' });
  });

  it('says to a member who acts, with no button', async () => {
    see(none(), { keys: keysOf({ canChange: false }) });
    expect(await screen.findByText('An owner allows it in Settings.')).toBeTruthy();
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
});
