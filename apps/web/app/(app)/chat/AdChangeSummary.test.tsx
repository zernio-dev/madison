// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdChangeDiffEntry } from '@/components/ads/changes/types';
import type { BudgetTotal } from './ad-change-summary';
import type { StagedAdChange } from './ad-change-tree';
import { AdChangesPanel } from './AdChangesPanel';
import { formatMoney } from '@/components/ads/changes/change-fields';
import { AdChangeSummary, budgetHeading, budgetLines, nounFor } from './AdChangeSummary';

afterEach(cleanup);

const entry = (field: string, after: unknown, before: unknown = null): AdChangeDiffEntry => ({
  field,
  after,
  before,
  beforeAvailable: before !== null,
});

const brand = { id: '100', name: 'Search - Brand', status: 'active' };
const kidsBikes = { id: null, name: 'Kids bikes', status: null };
const balanceBikes = { id: null, name: 'Balance bikes', status: null };
const bikeBags = { id: '300', name: 'Bike bags', status: 'active' };

let next = 0;
const change = (overrides: Partial<StagedAdChange>): StagedAdChange => ({
  id: `c${next++}`,
  type: 'campaign_update',
  platform: 'google',
  adAccountId: '1234567890',
  adAccountName: 'Acme',
  adAccountCurrency: 'EUR',
  targetBudgetType: null,
  targetId: null,
  targetName: null,
  creates: false,
  createdAt: '2026-12-10T20:00:00.000Z',
  diff: [],
  level: 'campaign',
  campaign: null,
  adGroup: null,
  ad: null,
  ...overrides,
});

const BATCH: StagedAdChange[] = [
  change({
    type: 'campaign_create',
    creates: true,
    campaign: kidsBikes,
    targetName: kidsBikes.name,
    diff: [entry('name', kidsBikes.name), entry('budgetAmount', 40), entry('budgetType', 'daily')],
  }),
  change({
    type: 'ad_set_create',
    creates: true,
    level: 'ad_group',
    campaign: kidsBikes,
    adGroup: balanceBikes,
    diff: [entry('name', balanceBikes.name)],
  }),
  change({
    type: 'ad_create',
    creates: true,
    level: 'ad',
    campaign: kidsBikes,
    adGroup: balanceBikes,
    ad: { id: null, name: 'RSA 1', status: null },
    diff: [entry('name', 'RSA 1'), entry('adSetId', '301')],
  }),
  change({
    type: 'ad_create',
    creates: true,
    level: 'ad',
    campaign: kidsBikes,
    adGroup: balanceBikes,
    ad: { id: null, name: 'RSA 2', status: null },
    diff: [entry('name', 'RSA 2'), entry('adSetId', '301')],
  }),
  // As Zernio sends it: a raise that keeps the budget daily has no `budget.type` entry; the synced campaign says daily.
  change({ targetId: brand.id, campaign: brand, targetBudgetType: 'daily', diff: [entry('budget.amount', 80, 50)] }),
  change({
    type: 'ad_status',
    level: 'ad',
    campaign: brand,
    adGroup: bikeBags,
    ad: { id: '410', name: 'Old RSA', status: 'active' },
    diff: [entry('status', 'paused', 'active')],
  }),
  change({
    platform: 'facebook',
    adAccountId: 'act_1',
    adAccountName: 'Acme Meta',
    adAccountCurrency: 'USD',
    type: 'ad_set_create',
    creates: true,
    level: 'ad_group',
    campaign: { id: '900', name: 'Leads FR', status: 'active' },
    adGroup: { id: null, name: 'Lookalike FR', status: null },
    diff: [entry('budgetAmount', 25), entry('budgetType', 'daily')],
  }),
];

const rowOf = (table: HTMLElement, name: string) => within(table).getByRole('row', { name: new RegExp(`^${name}`) });
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

/** The summary with its counts per type and ad account unfolded. */
function renderCounts(changes: StagedAdChange[]) {
  const view = render(<AdChangeSummary changes={changes} />);
  fireEvent.click(screen.getByRole('button', { name: 'Count by type and account' }));
  return view;
}

describe('AdChangeSummary', () => {
  it('counts the batch per object type and action in a table', () => {
    renderCounts(BATCH);
    const table = screen.getByRole('table', { name: 'Objects by kind and action' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Objects', 'Create', 'Edit', 'Pause', 'Total']);
    expect(cells(rowOf(table, 'Campaigns'))).toEqual(['1', '1', '–', '2']);
    expect(cells(rowOf(table, 'Ad groups / ad sets'))).toEqual(['2', '–', '–', '2']);
    expect(cells(rowOf(table, 'Ads'))).toEqual(['2', '–', '1', '3']);
    expect(cells(rowOf(table, 'Total'))).toEqual(['5', '1', '1', '7']);
  });

  it('says what the batch does, then the same per network and ad account', () => {
    renderCounts(BATCH);
    const summary = screen.getByRole('region', { name: 'Summary of the staged changes' });
    expect(within(summary).getByRole('heading', { name: '7 changes in 2 ad accounts' })).toBeTruthy();
    expect(within(summary).getByText('Creates 1 campaign, 2 ad groups / ad sets and 2 ads. Edits 1 campaign. Pauses 1 ad.')).toBeTruthy();
    const where = within(summary).getByRole('list', { name: 'Changes by network and ad account' });
    expect(within(where).getByText('Google Ads')).toBeTruthy();
    // A connection platform draws its ad network: google is Google Ads, facebook is Meta.
    expect([...where.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
      '/platform-logos/googleads-icon.webp',
      '/platform-logos/meta-icon.webp',
    ]);
    expect(within(where).getByText('6 changes')).toBeTruthy();
    expect(within(where).getByText('Creates 1 campaign, 1 ad group and 2 ads. Edits 1 campaign. Pauses 1 ad.')).toBeTruthy();
    expect(within(where).getByText('Acme Meta')).toBeTruthy();
    expect(within(where).getByText('Creates 1 ad set.')).toBeTruthy();
  });

  it('lists the ad accounts of a network that has more than one', () => {
    renderCounts([change({}), change({ adAccountId: '555', adAccountName: 'Acme US', type: 'campaign_create', creates: true })]);
    const accounts = screen.getByRole('list', { name: 'Google Ads ad accounts' });
    expect(
      within(accounts)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Acme1 changeEdits 1 campaign.', 'Acme US1 changeCreates 1 campaign.']);
  });

  it('totals the budget per currency, never across two', () => {
    render(<AdChangeSummary changes={BATCH} />);
    const budget = screen.getByRole('list', { name: 'Budget changes' });
    const units = within(budget)
      .getAllByRole('listitem')
      .filter((item) => item.parentElement === budget);
    expect(
      units.map((unit) => [
        unit.firstChild?.textContent,
        within(unit)
          .getAllByRole('listitem')
          .map((line) => line.textContent),
      ]),
    ).toEqual([
      ['Budgets in EUR', ['New daily budgets: €40.00 on 1 new object', 'Raised daily budgets: +€30.00 on 1 budget']],
      ['Budgets in USD', ['New daily budgets: $25.00 on 1 new object']],
    ]);
  });

  it('counts objects, not changes, and keywords in their own rows', () => {
    const keywords = (operation: string, list: string[]) =>
      change({
        type: 'operation',
        level: 'other',
        request: { operation, method: 'POST', path: '/v1/ads/keywords' },
        diff: [entry('keywords', list)],
      });
    renderCounts([
      change({ targetId: brand.id, campaign: brand, diff: [entry('budget.amount', 80, 50)] }),
      change({ targetId: brand.id, campaign: brand, diff: [entry('bidStrategy', 'MAXIMIZE_CONVERSIONS', 'MANUAL_CPC')] }),
      keywords('addAdKeywords', ['bike bell', 'bike lock', 'bike rack']),
    ]);
    const table = screen.getByRole('table', { name: 'Objects by kind and action' });
    // Columns: Create, Edit, Total. Two edits to one campaign are one edited campaign.
    expect(cells(rowOf(table, 'Campaigns'))).toEqual(['–', '1', '1']);
    expect(cells(rowOf(table, 'Keywords'))).toEqual(['3', '–', '3']);
    expect(screen.getByRole('heading', { name: '3 changes' })).toBeTruthy();
    expect(screen.getAllByText('Edits 1 campaign. Adds 3 keywords.')).toHaveLength(2);
  });

  it('counts a staged delete as a delete at its level', () => {
    const deleteCampaign = change({
      type: 'operation',
      targetId: brand.id,
      campaign: brand,
      request: { operation: 'deleteAdCampaign', method: 'DELETE', path: '/v1/ads/campaigns/{campaignId}' },
    });
    renderCounts([deleteCampaign]);
    const table = screen.getByRole('table', { name: 'Objects by kind and action' });
    expect(cells(rowOf(table, 'Campaigns'))).toEqual(['1']);
    expect(screen.getAllByText('Deletes 1 campaign.')).toHaveLength(2);
  });

  it('shows no budget part when nothing touches a budget, and nothing for no change', () => {
    const { container, rerender } = render(<AdChangeSummary changes={[BATCH[5]]} />);
    expect(screen.queryByRole('list', { name: 'Budget changes' })).toBeNull();
    rerender(<AdChangeSummary changes={[]} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('budget wording', () => {
  const total = (overrides: Partial<BudgetTotal>): BudgetTotal => ({
    key: 'k',
    unit: 'currency:EUR',
    currency: 'EUR',
    account: null,
    type: 'daily',
    added: 0,
    creates: 0,
    raised: 0,
    raises: 0,
    cut: 0,
    cuts: 0,
    editsWithoutBefore: 0,
    newValueWithoutBefore: 0,
    ...overrides,
  });

  it('names an unknown currency and the ad account it stays in', () => {
    expect(budgetHeading(total({ currency: null, account: { platform: 'google', adAccountId: '1234567890', name: null } }))).toBe(
      'Budgets in Google Ads 1234567890, currency unknown',
    );
  });

  it('says raises and cuts apart, a cut with a minus sign, and edits with no value before apart', () => {
    expect(budgetLines(total({ raised: 10, raises: 1, cut: 12.5, cuts: 2, editsWithoutBefore: 1, newValueWithoutBefore: 60 }))).toEqual([
      'Raised daily budgets: +€10.00 on 1 budget',
      'Cut daily budgets: −€12.50 on 2 budgets',
      'Edited daily budgets, value before unknown: 1 budget set to €60.00 in all',
    ]);
  });

  it('gives no sum for budgets of unknown type, which may mix daily and lifetime', () => {
    expect(
      budgetLines(total({ type: null, raised: 1010, raises: 2, cut: 5, cuts: 1, creates: 1, added: 10, editsWithoutBefore: 1 })),
    ).toEqual(['Budgets of unknown type (no sum): 1 new budget, 2 raised, 1 cut, 1 edited budget with no value before']);
    expect(budgetLines(total({ type: null }))).toEqual([]);
  });

  it('formats money in its currency, a bare number without one, and an unknown code before the amount', () => {
    expect([formatMoney(1250.5, 'USD'), formatMoney(1250.5, null)]).toEqual(['$1,250.50', '1,250.5']);
    // Intl puts a no-break space between an unknown code and the amount.
    expect(formatMoney(3, 'XXQ')).toMatch(/^XXQ\s3\.00$/);
  });

  it("uses each network's word for an ad group", () => {
    expect([nounFor(['google'])('ad_group', 2), nounFor(['facebook'])('ad_group', 1), nounFor([])('campaign', 3)]).toEqual([
      'ad groups',
      'ad set',
      'campaigns',
    ]);
  });
});

describe('AdChangesPanel', () => {
  const renderPanel = (changes: StagedAdChange[]) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdChangesPanel changes={changes} loading={false} error={null} busy={false} />
      </QueryClientProvider>,
    );

  it('shows the summary above the list, and counts on the level tabs', () => {
    renderPanel(BATCH);
    expect(screen.getByRole('region', { name: 'Summary of the staged changes' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All7', 'Campaigns2', 'Ad groups2', 'Ads3']);
  });

  it('heads each network once with its icon, and each ad account under it by name', () => {
    renderPanel(BATCH);
    const iconOf = (name: string) => screen.getByRole('region', { name }).querySelector('h3 img')?.getAttribute('src');
    expect(iconOf('Google Ads')).toBe('/platform-logos/googleads-icon.webp');
    expect(iconOf('Meta Ads')).toBe('/platform-logos/meta-icon.webp');
    expect(within(screen.getByRole('region', { name: 'Google Ads' })).getByRole('region', { name: 'Google Ads Acme' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Meta Ads' })).getByRole('region', { name: 'Meta Ads Acme Meta' })).toBeTruthy();
  });

  it('shows a Google ad edit as the ad and its copy with lengths, and folds it to one line per kind of copy', () => {
    const rsa = change({
      type: 'ad_update',
      level: 'ad',
      campaign: brand,
      adGroup: bikeBags,
      ad: { id: '412', name: 'RSA copy', status: 'active' },
      diff: [
        entry(
          'headlines',
          [{ text: 'Kids bikes', pinnedField: 'HEADLINE_1' }, { text: 'Free to start' }],
          [{ text: 'Kids bikes', pinnedField: 'HEADLINE_1' }, { text: 'Old one' }],
        ),
        entry('path1', 'kids', 'sale'),
      ],
    });
    renderPanel([rsa]);
    expect(within(screen.getByRole('figure', { name: 'Search ad preview' })).getByText('Kids bikes | Free to start')).toBeTruthy();
    expect(screen.getByText('Only what this change sends. The ad keeps its other values.')).toBeTruthy();
    const headlines = within(screen.getByRole('group', { name: 'Headlines' }));
    expect(headlines.getByText('Pin 1')).toBeTruthy();
    expect(headlines.getByText('13/30')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Display path' })).getByText('sale').className).toContain('line-through');
    expect(screen.queryByLabelText('Changed values')).toBeNull();
    const row = screen.getByRole('button', { name: 'Update ad' });
    fireEvent.click(row);
    expect(row.textContent).toContain('Headlines: 1 added, 1 removed');
    expect(row.textContent).not.toContain('pinnedField');
    expect(screen.queryByRole('group', { name: 'Headlines' })).toBeNull();
  });

  it('shows an audience change as values, not as ad copy', () => {
    const audience = change({
      type: 'operation',
      level: 'other',
      platform: 'facebook',
      creates: true,
      request: { operation: 'createAdAudience', method: 'POST', path: '/v1/ads/audiences' },
      diff: [entry('name', 'Site visitors'), entry('description', 'Site visitors, last 30 days')],
    });
    renderPanel([audience]);
    expect(screen.getByLabelText('Values').textContent).toBe('NameSite visitorsDescriptionSite visitors, last 30 days');
    expect(screen.queryByRole('group', { name: 'Description' })).toBeNull();
    expect(screen.queryByText('30/30')).toBeNull();
    expect(screen.queryByRole('button', { name: /Preview/ })).toBeNull();
  });

  it('tags each object New, Changed or Removed from its own changes, and a parent with none not at all', () => {
    renderPanel([
      ...BATCH,
      change({
        type: 'ad_update',
        level: 'ad',
        campaign: brand,
        adGroup: bikeBags,
        ad: { id: '411', name: 'Gone RSA', status: 'active' },
        diff: [entry('status', 'removed', 'active')],
      }),
    ]);
    const tagOf = (name: string) => {
      const row = screen.getAllByTitle(name)[0].parentElement as HTMLElement;
      return within(row)
        .queryAllByText(/^(New|Changed|Removed)$/)
        .map((tag) => tag.textContent);
    };
    expect(tagOf('Kids bikes')).toEqual(['New']);
    expect(tagOf('Search - Brand')).toEqual(['Changed']);
    expect(tagOf('Gone RSA')).toEqual(['Removed']);
    expect(tagOf('Bike bags')).toEqual([]);
  });

  it('folds a campaign away and says how many changes it holds, its own included', () => {
    renderPanel(BATCH);
    expect(screen.getByRole('list', { name: 'In Balance bikes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fold Kids bikes' }));
    expect(screen.queryByRole('list', { name: 'In Balance bikes' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Changes to Kids bikes' })).toBeNull();
    expect(screen.getByText('4 changes inside')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unfold Kids bikes' }));
    expect(screen.getByRole('list', { name: 'In Balance bikes' })).toBeTruthy();
  });

  it('folds an ad group inside an open campaign on its own, with its own chevron state', () => {
    renderPanel(BATCH);
    fireEvent.click(screen.getByRole('button', { name: 'Fold Balance bikes' }));
    expect(screen.getByRole('button', { name: 'Unfold Balance bikes' }).getAttribute('data-state')).toBe('closed');
    expect(screen.getByRole('button', { name: 'Fold Kids bikes' }).getAttribute('data-state')).toBe('open');
    // The chevron turns from its own trigger's state, never from an open campaign around it.
    expect(screen.getByRole('button', { name: 'Unfold Balance bikes' }).querySelector('svg')?.getAttribute('class')).toContain(
      'group-data-[state=open]/fold:rotate-0',
    );
    expect(screen.getByRole('button', { name: 'Unfold Balance bikes' }).className).toContain('group/fold');
  });

  it('shows a staged delete under its campaign, tagged Removed, with a Delete pill', () => {
    renderPanel([
      change({
        type: 'operation',
        targetId: brand.id,
        campaign: brand,
        request: { operation: 'deleteAdCampaign', method: 'DELETE', path: '/v1/ads/campaigns/{campaignId}' },
      }),
    ]);
    const row = screen.getAllByTitle('Search - Brand')[0].parentElement as HTMLElement;
    expect(within(row).getByText('Removed')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Changes to Search - Brand' }).textContent).toContain('Delete');
  });

  it('names a delete at no level by its own operation', () => {
    renderPanel([
      change({
        type: 'operation',
        level: 'other',
        request: { operation: 'removeAdKeyword', method: 'DELETE', path: '/v1/ads/keywords/{keywordId}' },
      }),
    ]);
    expect(screen.getByRole('list', { name: 'Other staged changes' }).textContent).toContain('Remove keyword');
  });

  it('names a Meta batch of other changes in Meta words', () => {
    // Madison stores Meta as `facebook`.
    render(
      <AdChangeSummary
        changes={[
          change({
            platform: 'facebook',
            adAccountId: 'act_1',
            type: 'operation',
            level: 'other',
            campaign: null,
            request: { operation: 'createAdLabel', method: 'POST', path: '/v1/ads/labels' },
            diff: [entry('name', 'Q1')],
          }),
        ]}
      />,
    );
    expect(screen.getAllByText('Makes 1 change, none to a whole campaign, ad set or ad.').length).toBeGreaterThan(0);
  });

  it('names a pause at no level by its own operation too', () => {
    renderPanel([
      change({
        type: 'operation',
        level: 'other',
        request: {
          operation: 'updateGoogleAssetGroup',
          method: 'PATCH',
          path: '/v1/ads/campaigns/{campaignId}/asset-groups/{assetGroupId}',
        },
        diff: [entry('status', 'PAUSED', null), entry('campaignId', '1'), entry('assetGroupId', '2')],
      }),
    ]);
    expect(screen.getByRole('list', { name: 'Other staged changes' }).textContent).toContain('Pause · Update Google asset group');
  });

  it('says Delete first on an update that removes by its status', () => {
    renderPanel([
      change({
        type: 'operation',
        level: 'other',
        request: { operation: 'updateAdKeyword', method: 'PATCH', path: '/v1/ads/keywords/{keywordId}' },
        diff: [entry('status', 'removed', 'active'), entry('keywordId', '9')],
      }),
    ]);
    expect(screen.getByRole('list', { name: 'Other staged changes' }).textContent).toContain('Delete keyword');
  });

  it('puts changes at no level under their own heading', () => {
    renderPanel([
      BATCH[0],
      change({ type: 'operation', level: 'other', request: { operation: 'addAdKeywords', method: 'POST', path: '/v1/ads/keywords' } }),
    ]);
    // Keyword writes alone are headed by what they are; anything else with them makes it "Other changes".
    expect(within(screen.getByRole('list', { name: 'Staged ad changes' })).getByText('Keywords')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Other staged changes' }).textContent).toContain('Add keywords');
  });

  it('selects every change to start with, for one confirm and one discard of the batch', () => {
    renderPanel(BATCH);
    expect(screen.getByText('7 of 7 changes selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm 7 changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Discard 7' })).toBeTruthy();
  });
});
