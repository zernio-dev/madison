// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeedResponse } from '@madison/core/madison';
import { DEFAULT_FEED, FeedTab } from './FeedTab';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => vi.unstubAllEnvs());

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('./chat/MadisonChart', () => ({ MadisonChart: () => null }));

const fetchMock = vi.fn<typeof fetch>();
const data = {
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  scopes: { campaigns: [], adGroups: [] },
  status: { checks: [] },
} as unknown as FeedResponse;
const alert = {
  id: 'i1',
  platform: 'google',
  kind: 'alert',
  importance: 'high',
  campaignId: null,
  campaignName: null,
  title: 'Bike bags is overspending',
  body: 'Spend doubled.',
  actions: [],
  findingIds: [],
  period: '2026-10-14',
  publishedAt: '2026-10-14T09:00:00.000Z',
  sourceJobId: 'j1',
  feedback: null,
  feedbackNote: null,
  feedbackBy: null,
  feedbackAt: null,
  dismissedAt: null,
  dismissedBy: null,
  assessment: {
    escalated: true,
    verdict: 'real',
    reason: 'Budget doubled',
    recommendation: { action: 'Lower it', target: 'Bike bags', rationale: 'Not planned.' },
    explanation: null,
    details: '',
  },
};
const urls = () => fetchMock.mock.calls.map(([url]) => String(url));
const wrap = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('stream tabs', () => {
  it("the Feed lists alerts and the daily and weekly reports together, an alert with Madison's reason and the rating", async () => {
    vi.stubGlobal('fetch', fetchMock);
    // A new answer per call: the Feed reads the open problems too.
    fetchMock.mockImplementation(async () =>
      Response.json({
        items: [{ type: 'item', id: 'i1', at: alert.publishedAt, kind: 'alert', item: alert }],
        total: 1,
        usefulness: { useful: 0, notUseful: 0, unrated: 1 },
      }),
    );
    wrap(<FeedTab data={data} state={DEFAULT_FEED} onChange={vi.fn()} onOpenCampaign={vi.fn()} onCheck={vi.fn()} />);

    expect(await screen.findByRole('heading', { name: 'Bike bags is overspending' })).toBeTruthy();
    expect(urls()[0]).toContain('/api/stream?');
    expect(new URL(urls()[0], 'https://madison.example.com').searchParams.get('kind')).toBe('alert,brief,weekly');
    expect(screen.getByText('Budget doubled')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not useful' })).toBeTruthy();
  });

  it('the Feed asks for the one kind picked: alerts, daily reports or weekly reports', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async () => Response.json({ items: [], total: 0 }));
    wrap(<FeedTab data={data} state={{ ...DEFAULT_FEED, kind: 'weekly' }} onChange={vi.fn()} onOpenCampaign={vi.fn()} onCheck={vi.fn()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    expect(urls().some((url) => new URL(url, 'https://madison.example.com').searchParams.get('kind') === 'weekly')).toBe(true);
    expect(await screen.findByText('Nothing matches these filters.')).toBeTruthy();
  });
});
