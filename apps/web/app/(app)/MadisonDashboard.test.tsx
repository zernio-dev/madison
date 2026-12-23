// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeedResponse, LiveCount, Problem, StreamEntry } from '@madison/core/madison';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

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

function show(answer: Answer, platforms: ('google' | 'meta')[] = ['google', 'meta']) {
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
        <MadisonDashboard />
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
