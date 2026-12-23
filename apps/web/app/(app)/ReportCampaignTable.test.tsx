// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReportCampaigns, ReportItem } from '@madison/core/madison';
import { CampaignMetrics } from './ReportCampaignTable';

const fetchMock = vi.fn<typeof fetch>();
const campaigns: ReportCampaigns = {
  date: '2026-10-06',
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
      impressionShare: { share: 0.62, lostToBudget: 0.18, lostToRank: 0.2 },
    },
  ],
};
const writeup: ReportItem['writeup'] = {
  noticing: [],
  fyi: [],
  changes: [],
  campaigns: [{ campaignId: 'c1', read: 'Efficient and capped by budget.' }],
  watchlist: [
    { campaignId: 'c1', concern: 'cpa', level: 'act', reason: 'CPA over target', value: 156, reference: 120, since: '2026-10-11' },
  ],
};
const show = (props: { writeup?: ReportItem['writeup'] } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CampaignMetrics reportId="s1" currency="EUR" writeup={props.writeup ?? null} />
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('CampaignMetrics', () => {
  it('reads nothing until the Campaigns dropdown is opened, then shows each one with the same figures on every platform, and no prediction, return or impression share', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async () => Response.json(campaigns));
    show();

    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Campaigns' }));
    const row = (await screen.findByText('Bike bags')).closest('tr');

    expect(fetchMock).toHaveBeenCalledWith('/api/reports/s1/campaigns', expect.anything());
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Campaign',
      'Spend',
      'Clicks',
      'CPC',
      'Conversions',
      'CPA',
    ]);
    for (const value of ['€700', '500', '€1.40', '7', '€100']) expect(row?.textContent).toContain(value);
    expect(row?.textContent).not.toMatch(/1,750|2\.5x|18%|20%|mo|n\/a/);
    expect(screen.queryByText('Madison says')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adds what Madison says about a campaign, and its watchlist level, when the report has a write-up', async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async () => Response.json(campaigns));
    show({ writeup });
    await userEvent.click(screen.getByRole('button', { name: 'Campaigns' }));
    const row = (await screen.findByText('Bike bags')).closest('tr');

    expect(screen.getByText('Madison says')).toBeTruthy();
    expect(row?.textContent).toContain('Act');
    expect(row?.textContent).toContain('Efficient and capped by budget.');
  });

  it("says so when no campaign was scored on the report's day", async () => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue(Response.json({ date: '2026-10-06', rows: [] }));
    show();
    await userEvent.click(screen.getByRole('button', { name: 'Campaigns' }));

    await waitFor(() => expect(screen.getByText(/No campaign scorecards for/)).toBeTruthy());
  });
});
