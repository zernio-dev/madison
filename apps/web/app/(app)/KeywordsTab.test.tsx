// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FeedResponse, KeywordAuditItem, KeywordAuditSummary } from '@madison/core/madison';
import { DEFAULT_KEYWORDS, KeywordsTab } from './KeywordsTab';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => vi.unstubAllEnvs());

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <p>{children}</p> }));

const audit = (overrides: Partial<KeywordAuditSummary> = {}): KeywordAuditSummary => ({
  id: '65f0000000000000000000a1',
  weekEnding: '2026-10-06',
  fromDate: '2026-09-09',
  toDate: '2026-10-06',
  sweepId: 's1',
  totals: {
    keywords: { enabled: 800, withTraffic: 200, flagged: 12, spend: 6000, conversions: 120 },
    searchTerms: {
      audited: 400,
      truncated: 20,
      bySource: {
        ADVERTISER_PROVIDED_KEYWORD: { items: 5000, impressions: 40000, clicks: 1500, spend: 6000, conversions: 120 },
        AI_MAX_BROAD_MATCH: { items: 6000, impressions: 20000, clicks: 800, spend: 4000, conversions: 50 },
        AI_MAX_KEYWORDLESS: { items: 4000, impressions: 10000, clicks: 500, spend: 2000, conversions: 40 },
      },
    },
    flagged: { 'off-brand': 40 },
  },
  campaigns: [
    {
      campaignId: 'c1',
      campaignName: 'Search - Generic (US)',
      aiMaxEnabled: false,
      textCustomization: true,
      finalUrlExpansion: false,
      stmDisabledAdGroups: [],
      keywords: { count: 120, flagged: 4 },
      keyword: { items: 100, impressions: 3000, clicks: 100, spend: 1000, conversions: 5, cpa: 200, cpc: 10, zeroConversionSpend: 900 },
      aiMax: { items: 800, impressions: 1400, clicks: 200, spend: 3000, conversions: 20, cpa: 150, cpc: 15, zeroConversionSpend: 1800 },
      aiShare: 0.75,
      landingPages: ['go.example.com/city-bikes/'],
    },
  ],
  campaignReviews: [],
  summary: 'We lost about €1,200 on consumer searches.',
  lostAmount: 1200,
  reviewedAt: '2026-10-13T07:10:00.000Z',
  state: 'reviewed',
  job: { id: 'j1', status: 'succeeded', requestedAt: '2026-10-13T06:41:00.000Z', error: null },
  mistakes: 23,
  createdAt: '2026-10-13T06:40:00.000Z',
  ...overrides,
});

const item = (overrides: Partial<KeywordAuditItem> = {}): KeywordAuditItem => ({
  id: 'i1',
  kind: 'search-term',
  campaignId: 'c1',
  campaignName: 'Search - Generic (US)',
  adGroupId: 'g1',
  adGroupName: 'Cargo Bikes',
  text: 'cat stickers',
  matchType: 'BROAD',
  matchSource: 'AI_MAX_KEYWORDLESS',
  criterionId: null,
  qualityScore: null,
  keywordStatus: null,
  termStatus: 'NONE',
  impressions: 100,
  clicks: 43,
  spend: 130.97,
  cpc: 3.05,
  conversions: 4,
  signals: ['off-brand'],
  negated: false,
  headlines: ['Cargo Bikes, Free Delivery'],
  landingPage: 'go.example.com/cargo-bikes/',
  verdict: 'mistake',
  verdictSource: 'classifier',
  reason: 'People looking for stickers, not bikes.',
  lostAmount: 118,
  action: { type: 'negative-exact', level: 'campaign', target: 'cat stickers' },
  intent: { intent: 'off-intent', label: 'Off intent', offIntent: true, confidence: 0.97 },
  ...overrides,
});

const data = {
  currency: 'EUR',
  scopes: { campaigns: [{ id: 'c1', name: 'Search - Generic (US)' }], adGroups: [] },
  status: { checks: [{ key: 'off-brand', label: 'Off-brand keywords', kind: 'weekly', state: 'ok', reason: null, lastRunAt: null }] },
} as unknown as FeedResponse;

const answers: Record<string, unknown> = {};
const fetchMock = vi.fn(async (url: string) => {
  const path = new URL(url, 'http://localhost').pathname;
  return Response.json(answers[path] ?? { items: [], total: 0 });
});

function show(state = DEFAULT_KEYWORDS) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <KeywordsTab data={data} state={state} onChange={vi.fn()} onOpenCampaign={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  for (const key of Object.keys(answers)) delete answers[key];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('KeywordsTab', () => {
  it("shows the window, Madison's write-up, one figure per campaign cell and one line per search term, the detail in tooltips", async () => {
    answers['/api/keyword-audits'] = { items: [audit()] };
    answers['/api/keyword-items'] = { items: [item()], total: 1 };
    show();
    expect(await screen.findByText('We lost about €1,200 on consumer searches.')).toBeTruthy();
    expect(screen.getByText('23 mistakes, €1,200 lost')).toBeTruthy();
    expect(screen.getByText(/^Reviewed /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review again' })).toBeTruthy();
    expect(screen.getByText(/9 Sep.* to .*6 Oct/)).toBeTruthy();
    expect(screen.queryByText('Keyword spend')).toBeTruthy();
    expect(screen.queryByText(/% of search/)).toBeNull();
    expect(screen.getByText('€200')).toBeTruthy();
    expect(screen.queryByText('AI Max spend')).toBeNull();
    expect(await screen.findByText('cat stickers')).toBeTruthy();
    expect(screen.queryByText(/^Shown:/)).toBeNull();
    expect(
      screen.getByLabelText(
        'Mistake: By the classifier · People looking for stickers, not bikes. · Exact negative (campaign): cat stickers · Lost €118',
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText('Off intent, 97% sure')).toBeTruthy();
    expect(screen.getByText('Off-brand keywords')).toBeTruthy();
    const itemsUrl = fetchMock.mock.calls.map(([url]) => String(url)).find((url) => url.includes('keyword-items'));
    expect(itemsUrl).toContain('auditId=65f0000000000000000000a1');
    expect(itemsUrl).toContain('kind=search-term');
    expect(itemsUrl).not.toContain('days=');
  });
  it('says Madison is on it, and shows the keywords we bid on with their match type and quality score in their own columns', async () => {
    answers['/api/keyword-audits'] = {
      items: [
        audit({
          summary: null,
          lostAmount: null,
          reviewedAt: null,
          state: 'waiting',
          job: { id: 'j1', status: 'requested', requestedAt: '2026-10-13T06:41:00.000Z', error: null },
          mistakes: 0,
        }),
      ],
    };
    answers['/api/keyword-items'] = {
      items: [
        item({
          id: 'k1',
          kind: 'keyword',
          text: 'cargo trike',
          matchType: 'PHRASE',
          matchSource: null,
          criterionId: '333',
          qualityScore: 3,
          keywordStatus: 'ENABLED',
          termStatus: null,
          headlines: [],
          verdict: null,
          reason: null,
          lostAmount: null,
          action: null,
          signals: ['keyword-waste'],
        }),
      ],
      total: 1,
    };
    show({ ...DEFAULT_KEYWORDS, kind: 'keyword', campaignId: 'c1' });
    expect(await screen.findByText('Madison is reviewing this audit')).toBeTruthy();
    expect(screen.queryByRole('region', { name: "Madison's review" })).toBeNull();
    expect(await screen.findByText('cargo trike')).toBeTruthy();
    expect(screen.getByText('phrase')).toBeTruthy();
    expect(screen.getByText('QS')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Campaign' })).toBeTruthy();
    expect(screen.getAllByRole('columnheader').filter((cell) => cell.textContent === 'Campaign')).toHaveLength(1);
  });
  it('offers a retry with the reason in words when her review failed, and only the button when she was not asked', async () => {
    answers['/api/keyword-audits'] = {
      items: [
        audit({
          summary: null,
          reviewedAt: null,
          state: 'failed',
          job: {
            id: 'j1',
            status: 'failed',
            requestedAt: '2026-10-13T06:41:00.000Z',
            error: 'Madison ran out of time. (Error ID: ABCD2345)',
          },
        }),
      ],
    };
    show();
    // As text on the page: a phone has no mouse to hold over it.
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Madison's review failed: Madison ran out of time. (Error ID: ABCD2345)",
    );
    expect(screen.getAllByText(/review failed/)).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    cleanup();
    answers['/api/keyword-audits'] = { items: [audit({ summary: null, reviewedAt: null, state: 'not-asked', job: null })] };
    show();
    expect(await screen.findByRole('button', { name: 'Ask Madison to review' })).toBeTruthy();
    expect(screen.queryByText('Madison was not asked')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('says so before the first weekly run', async () => {
    answers['/api/keyword-audits'] = { items: [] };
    show();
    await waitFor(() => expect(screen.getByText(/No keyword audit yet/)).toBeTruthy());
  });
});

describe('KeywordsTab intent badge against classifier confidence', () => {
  it('shows the intent badge at exactly 0.7 confidence', async () => {
    answers['/api/keyword-audits'] = { items: [audit()] };
    answers['/api/keyword-items'] = {
      items: [item({ intent: { intent: 'off-intent', label: 'Off intent', offIntent: true, confidence: 0.7 } })],
      total: 1,
    };
    show();
    expect(await screen.findByLabelText('Off intent, 70% sure')).toBeTruthy();
    expect(screen.queryByText('Unsure')).toBeNull();
  });
  it('shows Unsure instead of the badge below 0.7 confidence', async () => {
    answers['/api/keyword-audits'] = { items: [audit()] };
    answers['/api/keyword-items'] = {
      items: [item({ intent: { intent: 'off-intent', label: 'Off intent', offIntent: true, confidence: 0.69 } })],
      total: 1,
    };
    show();
    expect(await screen.findByText('Unsure')).toBeTruthy();
    expect(screen.queryByLabelText('Off intent, 69% sure')).toBeNull();
  });
});
