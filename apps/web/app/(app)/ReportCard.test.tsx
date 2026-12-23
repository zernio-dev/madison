// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { ReportEntry, ReportFigures, ReportItem } from '@madison/core/madison';
import { ReportCard } from './ReportCard';

vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div> }));

const writeup: NonNullable<ReportItem['writeup']> = {
  noticing: ['Bike bags carries the day'],
  fyi: ['Search term waste is 84'],
  changes: ['Bike bags daily budget raised from 20 to 40'],
  watchlist: [
    {
      campaignId: 'c1',
      concern: 'cpa',
      level: 'act',
      reason: 'Bike bags CPA 30% over target',
      value: 156,
      reference: 120,
      since: '2026-10-11',
    },
  ],
  campaigns: [{ campaignId: 'c1', read: 'Efficient and capped by budget.' }],
};
const item = (overrides: Partial<ReportItem> = {}): ReportItem => ({
  platform: 'google',
  currency: 'EUR',
  id: 'i1',
  kind: 'brief',
  importance: 'normal',
  campaignId: null,
  campaignName: null,
  title: 'Tuesday brief',
  body: 'Spend is **steady**.',
  actions: [{ label: 'Raise the budget', action: 'Set the daily budget to 60', target: 'Bike bags', rationale: 'Budget-limited.' }],
  findingIds: [],
  period: '2026-10-14',
  publishedAt: '2026-10-14T05:40:00.000Z',
  sourceJobId: 'j1',
  feedback: null,
  feedbackNote: null,
  feedbackBy: null,
  feedbackAt: null,
  dismissedAt: null,
  dismissedBy: null,
  writeup,
  ...overrides,
});
const figures = (overrides: Partial<ReportFigures> = {}): ReportFigures => ({
  from: '2026-10-06',
  to: '2026-10-12',
  spend: 4720,
  impressions: 61800,
  clicks: 3410,
  conversions: 96,
  cpc: 1.38,
  cpa: 49.17,
  ...overrides,
});
const daily: ReportEntry['report'] = { kind: 'daily', date: '2026-10-12' };
const weekly: ReportEntry['report'] = { kind: 'weekly', weekEnding: '2026-10-10' };
const campaignRows = {
  date: '2026-10-10',
  rows: [
    {
      campaignId: 'c1',
      campaignName: 'Bike bags',
      channelType: 'SEARCH',
      spend: 700,
      clicks: 500,
      conversions: 7,
      cpc: 1.4,
      cpa: 100,
      impressionShare: null,
    },
  ],
};
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));

const show = (entry: Partial<ReportEntry> & Pick<ReportEntry, 'report'>, footer?: ReactNode, rows = campaignRows.rows) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ ...campaignRows, rows })),
  );
  const full: ReportEntry = {
    id: 's1',
    platform: 'google',
    currency: 'EUR',
    builtAt: '2026-10-14T05:30:00.000Z',
    figures: figures(),
    kpis: null,
    item: null,
    writeUp: entry.item ? 'written' : 'waiting',
    campaign: null,
    ...entry,
  };
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ReportCard entry={full} currency="EUR" timeZone="Europe/Madrid" footer={footer} />
    </QueryClientProvider>,
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReportCard', () => {
  it('folds to its header line with the spend, conversions and CPA, and opens on a click', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(campaignRows)),
    );
    const entry: ReportEntry = {
      id: 's1',
      platform: 'google',
      currency: 'EUR',
      builtAt: '2026-10-14T05:30:00.000Z',
      figures: figures(),
      kpis: null,
      item: item(),
      writeUp: 'written',
      campaign: null,
      report: daily,
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReportCard entry={entry} currency="EUR" timeZone="Europe/Madrid" defaultOpen={false} />
      </QueryClientProvider>,
    );

    const toggle = screen.getByRole('button', { expanded: false });
    expect(toggle.textContent).toContain('€4,720 spend · 96 conversions · €49.17 CPA');
    expect(screen.queryByText('Bike bags carries the day')).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByText('Bike bags carries the day')).toBeTruthy();
    expect(screen.getByRole('button', { expanded: true }).textContent).not.toContain('spend ·');
  });

  it('says so, and offers to ask her, while the write-up is being written', async () => {
    show({ report: daily, writeUp: 'waiting' });

    expect(screen.getByText('Madison is still writing about this report.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison' }));
    const [href] = nav.push.mock.calls[0] as [string];
    const token = new URL(href, 'https://madison.example.com').searchParams.get('ask') ?? '';
    const ask = JSON.parse(sessionStorage.getItem(`madison-ask:${token}`) ?? '{}') as { title: string; text: string };
    expect(ask).toEqual({ title: 'Daily report, Wed 14 Oct', text: '@report/s1 ' });
  });

  it('is named after the day it was built, the day the date filters go by, with the week its figures cover beside it', () => {
    show({ report: daily });

    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Daily report');
    expect(screen.getByText('Wed 14 Oct · figures 6 to 12 Oct')).toBeTruthy();
  });

  it('shows the same six figures as the Monitoring row, with no changes against earlier periods and no notes', () => {
    show({ report: daily });

    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Spend',
      'Conversions',
      'CPA',
      'CPC',
      'Clicks',
      'Impressions',
    ]);
    for (const value of ['€4,720', '61,800', '3,410', '€1.38', '96', '€49.17']) expect(screen.getByText(value)).toBeTruthy();
    expect(screen.queryByText(/ROAS|1-year|Leads|Cost per lead|Below|Over target|Usual|Built|typical/)).toBeNull();
  });

  it('names the figures the same on a weekly report and on Meta, and judges none of them', () => {
    for (const entry of [{ report: weekly }, { report: daily, platform: 'meta' as const }]) {
      show(entry);
      expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual([
        'Spend',
        'Conversions',
        'CPA',
        'CPC',
        'Clicks',
        'Impressions',
      ]);
      cleanup();
    }
  });

  it('skips the tiles when no scorecards were built', () => {
    show({ report: daily, figures: null });

    expect(screen.queryByRole('term')).toBeNull();
  });

  it('writes up the report under its headline: noticing and actions, then information, watchlist and changes one click away', async () => {
    show({ report: daily, item: item() });

    expect(screen.queryByRole('heading', { name: 'Watchlist' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Notes, watchlist and changes/ }));

    expect(screen.getByRole('heading', { name: 'Tuesday brief' })).toBeTruthy();
    for (const heading of ['Worth noticing', 'Actions', 'For your information', 'Watchlist', 'What changed'])
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    expect(screen.getByText('Bike bags carries the day')).toBeTruthy();
    expect(screen.getByText('Raise the budget')).toBeTruthy();
    expect(screen.getByText('Search term waste is 84')).toBeTruthy();
    expect(screen.getByText('Bike bags CPA 30% over target')).toBeTruthy();
    expect(screen.getByText('since Sun 11 Oct')).toBeTruthy();
    expect(screen.getByText('Bike bags daily budget raised from 20 to 40')).toBeTruthy();
    expect(screen.queryByTestId('markdown')).toBeNull();
    expect(screen.queryByText(/Madison has not written/)).toBeNull();
  });

  it('starts with the actions, and keeps to four points worth noticing before the fold', async () => {
    const noticing = ['One', 'Two', 'Three', 'Four', 'Five'];
    show({ report: daily, item: item({ writeup: { ...writeup, noticing } }) });

    const actions = screen.getByRole('heading', { name: 'Actions' });
    expect(actions.compareDocumentPosition(screen.getByRole('heading', { name: 'Worth noticing' }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText('Four')).toBeTruthy();
    expect(screen.queryByText('Five')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Notes, watchlist and changes/ }));
    expect(screen.getByText('Five')).toBeTruthy();
  });

  it('leaves out the sections that are empty', () => {
    show({ report: weekly, item: item({ actions: [], writeup: { ...writeup, noticing: [], fyi: [], watchlist: [], changes: [] } }) });

    expect(screen.getByRole('heading', { name: 'Tuesday brief' })).toBeTruthy();
    for (const heading of ['Worth noticing', 'Actions', 'For your information', 'Watchlist', 'What changed'])
      expect(screen.queryByRole('heading', { name: heading })).toBeNull();
  });

  it('renders an item written before write-ups as its headline and body', () => {
    show({ report: daily, item: item({ writeup: null }) });

    expect(screen.getByRole('heading', { name: 'Tuesday brief' })).toBeTruthy();
    expect(screen.getByTestId('markdown').textContent).toBe('Spend is **steady**.');
    expect(screen.queryByRole('heading', { name: 'Worth noticing' })).toBeNull();
  });

  it('opens the campaigns from their dropdown, with what Madison says and no return figure', async () => {
    show({ report: daily, item: item() });

    expect(screen.queryByText('Bike bags', { selector: 'td' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Campaigns' }));
    const campaign = (await screen.findByText('Bike bags', { selector: 'td' })).closest('tr');
    expect(campaign?.textContent).toContain('Act');
    expect(campaign?.textContent).toContain('Efficient and capped by budget.');
    expect(campaign?.textContent).not.toMatch(/x$|ROAS|1,750/);
  });

  it('closes the card with its footer, after the campaigns', () => {
    show({ report: daily, item: item() }, <span>footer</span>);

    const campaigns = screen.getByRole('button', { name: 'Campaigns' });
    expect(campaigns.compareDocumentPosition(screen.getByText('footer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws where the money went, the biggest campaign first, and nothing for one campaign alone', async () => {
    show({ report: daily, item: item() });
    await userEvent.click(screen.getByRole('button', { name: 'Campaigns' }));
    await screen.findByText('Bike bags', { selector: 'td' });
    expect(screen.queryByRole('region', { name: 'Spend by campaign' })).toBeNull();
    cleanup();

    const [row] = campaignRows.rows;
    show({ report: daily, item: item() }, undefined, [row, { ...row, campaignId: 'c2', campaignName: 'Helmets', spend: 1400 }]);
    const chart = await screen.findByRole('region', { name: 'Spend by campaign' });
    expect(
      within(chart)
        .getAllByRole('listitem')
        .map((bar) => bar.textContent),
    ).toEqual(['Helmets€1,4007 conversions at €100', 'Bike bags€7007 conversions at €100']);
  });

  it("narrowed to a campaign, names it, gives Madison's read of it and its watchlist line, and leaves the campaigns table out", () => {
    const narrowed = item({
      actions: [],
      writeup: { noticing: [], fyi: [], changes: [], watchlist: writeup.watchlist, campaigns: writeup.campaigns },
    });
    show({ report: daily, item: narrowed, campaign: { id: 'c1', name: 'Bike bags' } });

    expect(screen.getByText('Bike bags only')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'On Bike bags' })).toBeTruthy();
    expect(screen.getByText('Efficient and capped by budget.')).toBeTruthy();
    expect(screen.getByText('Bike bags CPA 30% over target')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Campaigns' })).toBeNull();
  });
});
