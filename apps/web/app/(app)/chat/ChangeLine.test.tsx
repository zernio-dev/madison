// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { ErrorCircle } from '@/components/ui/icons';
import type { StagedAdChange } from './ad-change-tree';
import { AdChangesPanel } from './AdChangesPanel';
import { DEMO_AD_CHANGES, DEMO_AD_CHANGE_LIST, demoDecide } from './demo-ad-changes';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (changes: StagedAdChange[], props: Partial<Parameters<typeof AdChangesPanel>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider>
        <AdChangesPanel changes={changes} loading={false} error={null} busy={false} {...props} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );

/** The rows of a new object's card, as [name, text]. */
const card = (name: string) =>
  [...screen.getByRole('region', { name }).querySelectorAll('dl:first-of-type > div')].map((row) => [
    row.querySelector('dt')?.textContent,
    row.querySelector('dd')?.textContent,
  ]);

/** Each named value of the change on screen, as [name, text]. */
const values = (label = 'Changed values') =>
  [...screen.getByLabelText(label).children].map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]);

/** The text of a list, one string per entry. */
const entries = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);

describe('each change type shows every value it sets', () => {
  it('a budget: old value struck, new one bold, with currency, period and how far it moves', () => {
    show([DEMO_AD_CHANGES.budget]);
    expect(screen.getByText('€40.00 a day').closest('s')).toBeTruthy();
    expect(screen.getByText('€60.00 a day').closest('strong')).toBeTruthy();
    expect(screen.getByText('+50%')).toBeTruthy();
  });

  it('a bid strategy, with a value that was empty and one whose old value is not known', () => {
    show([DEMO_AD_CHANGES.bidding]);
    expect(values()).toEqual([
      ['Bid strategy', 'Before: Maximize conversionsAfter: Maximize conversion value'],
      ['Target ROAS', 'Not setAfter: 120%'],
      ['Search partners', 'Before: unknownAfter: Off'],
    ]);
    expect(screen.getByText('Not set').closest('s')).toBeNull();
  });

  it('targeting: what it adds, removes and leaves', () => {
    show([DEMO_AD_CHANGES.targeting]);
    expect(entries('Countries')).toEqual(['+Added: Germany', '+Added: Italy', '−Removed: Portugal', 'Spain no change', 'France no change']);
  });

  it('negative keywords: added and removed, under their campaign, which stays Changed', () => {
    show([DEMO_AD_CHANGES.negatives]);
    expect(entries('Negative keywords added')).toEqual(['Added: −"free template", phrase match', 'Added: −jobs, broad match']);
    expect(entries('Negative keywords removed')).toEqual(['Removed: −[online], exact match']);
    expect(within(screen.getByRole('list', { name: 'Changes to Search - Generic' })).getByText('Edit negative keywords')).toBeTruthy();
    expect(screen.getByText('Changed')).toBeTruthy();
  });

  it('assets: sitelinks and snippets in words, under their campaign', () => {
    show([DEMO_AD_CHANGES.sitelinks]);
    expect(entries('Sitelinks')).toEqual([
      'Pricingexample.com/pricing · Plans from €9 · Cancel any time',
      'Invoice templatesexample.com/templates',
    ]);
    expect(entries('Structured snippets')).toEqual(['Types: Invoices, Quotes, Receipts']);
    expect(screen.getByRole('list', { name: 'Changes to Search - Brand' })).toBeTruthy();
    // Adding assets makes no campaign.
    expect(screen.queryByText('New')).toBeNull();
  });

  it('new keywords: with their match type, under their ad group', () => {
    show([DEMO_AD_CHANGES.keywords]);
    expect(entries('Keywords')).toEqual([
      'Added: [invoice software], exact match',
      'Added: "send invoices online", phrase match',
      'Added: billing app, broad match',
    ]);
    expect(screen.getByRole('list', { name: 'Changes to Invoicing software' })).toBeTruthy();
  });

  it('an ad edit that sends keywords: says it replaces the list in use', () => {
    show([
      { ...DEMO_AD_CHANGES.adEdit, diff: [{ field: 'targeting.keywords', before: null, after: ['invoice app'], beforeAvailable: false }] },
    ]);
    expect(screen.getByText('Keywords, the whole new list')).toBeTruthy();
    const warning = 'Replaces the keywords of the whole ad group, not known here. Keywords not in this list are removed.';
    expect(screen.getByText(warning)).toBeTruthy();
    // Folded, the change still says it.
    fireEvent.click(screen.getByRole('button', { name: 'Update ad' }));
    expect(screen.queryByLabelText('Changed values')).toBeNull();
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it('an edit that empties a list: says so, and that the old list is not known', () => {
    show([{ ...DEMO_AD_CHANGES.adEdit, diff: [{ field: 'targeting.audienceExclude', before: null, after: [], beforeAvailable: false }] }]);
    expect(values()).toEqual([['Audiences excluded', 'NoneBefore: unknown']]);
    fireEvent.click(screen.getByRole('button', { name: 'Update ad' }));
    expect(screen.getByText('Audiences excluded: None, before: unknown')).toBeTruthy();
  });

  it('an ad edit that changes its whole campaign: says so, open and folded, outside the button that would hide it from a screen reader', () => {
    show([{ ...DEMO_AD_CHANGES.adEdit, diff: [{ field: 'budget.amount', before: null, after: 30, beforeAvailable: false }] }]);
    const warning = 'Changes the budget of the whole campaign, not only of this ad.';
    expect(screen.getAllByText(warning)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Update ad' }));
    expect(entries('Warnings')).toEqual([warning]);
    expect(screen.getByText(warning).closest('button')).toBeNull();
  });

  it('keeps a warning in view when the values are more than the list shows', () => {
    const many = Array.from({ length: 14 }, (_, index) => ({
      field: `targeting.custom${index}`,
      before: null,
      after: 'x',
      beforeAvailable: false,
    }));
    show([
      {
        ...DEMO_AD_CHANGES.adEdit,
        diff: [...many, { field: 'targeting.keywords', before: null, after: ['invoice app'], beforeAvailable: false }],
      },
    ]);
    expect(screen.getByText(/^Replaces the keywords of the whole ad group/)).toBeTruthy();
  });

  it('new keywords for an ad group whose campaign is not known: apart, with the ad group id in view', () => {
    show([{ ...DEMO_AD_CHANGES.keywords, campaign: null }]);
    expect(screen.getByRole('list', { name: 'Other staged changes' })).toBeTruthy();
    expect(screen.getByText('Ad group ID 12001')).toBeTruthy();
  });

  it('a keyword paused or removed: its text, and what Zernio does not give', () => {
    show([DEMO_AD_CHANGES.keywordPause]);
    expect(screen.getByText('Pause keyword')).toBeTruthy();
    expect(values()).toEqual([
      ['Keyword', 'cheap invoice makerZernio does not give its match type or ad group'],
      ['Status', 'Before: unknownAfter: Paused'],
    ]);
    expect(screen.getByText('Keyword ID 65f000000000000000000c01')).toBeTruthy();
    cleanup();
    show([DEMO_AD_CHANGES.keywordDelete]);
    expect(screen.getByText('Remove keyword')).toBeTruthy();
    expect(screen.getByText('invoice word doc')).toBeTruthy();
  });

  it('a new search ad in a campaign that exists: the ad as Google shows it, its copy with lengths, and the rest', () => {
    show([DEMO_AD_CHANGES.searchAd]);
    const ad = within(screen.getByRole('figure', { name: 'Search ad preview' }));
    expect(ad.getByText('Acme Receipts | Receipts in One Place | Free for 14 Days')).toBeTruthy();
    expect(ad.getByText('example.com')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Headlines' })).getByText('21/30')).toBeTruthy();
    expect(card('New ad RSA Receipts')).toEqual([
      ['Status', 'Active'],
      ['Keywords', '[receipt scanner], "scan receipts"'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: '3 other values' }));
    expect(values('Other values')).toEqual([
      ['Landing page', 'https://www.example.com/receipts'],
      ['Ad group name', 'Receipts'],
      ['Max CPC', '€1.80'],
    ]);
    expect(screen.getByRole('link', { name: 'https://www.example.com/receipts' }).getAttribute('rel')).toContain('noopener');
    expect(screen.getByText('New, made with the ad')).toBeTruthy();
  });

  it('an ad edit: the new headlines as the ad, then what each line adds and removes', () => {
    show([DEMO_AD_CHANGES.adEdit]);
    expect(
      within(screen.getByRole('figure', { name: 'Search ad preview' })).getByText('Invoices in Minutes | Acme Invoicing | Get Paid Faster'),
    ).toBeTruthy();
    expect(screen.getByText('Best Invoice App').className).toContain('line-through');
    expect(entries('Landing page')).toEqual(['+Added: https://www.example.com/invoices', '−Removed: https://www.example.com/']);
  });

  it('a pause, and a delete that says nothing more than that', () => {
    show([DEMO_AD_CHANGES.adPause]);
    expect(values()).toEqual([['Status', 'Before: ActiveAfter: Paused']]);
    cleanup();
    const { adPause } = DEMO_AD_CHANGES;
    show([{ ...adPause, diff: [{ field: 'status', before: 'paused', after: 'active', beforeAvailable: true }] }]);
    expect(screen.getByText('Resume')).toBeTruthy();
    expect(values()).toEqual([['Status', 'Before: PausedAfter: Active']]);
    cleanup();
    show([DEMO_AD_CHANGES.groupDelete]);
    // A bin, not the mark of an error: nothing went wrong.
    const mark = screen.getByText('Delete').querySelector('svg')!.innerHTML;
    render(<ErrorCircle data-testid="error" />);
    expect(mark).not.toBe(screen.getByTestId('error').innerHTML);
    expect(screen.queryByText(/already holds/)).toBeNull();
    expect(screen.getByTitle('Ad Group ID 12002')).toBeTruthy();
  });

  it('a new campaign: a card with its type, budget, status, bidding and places, the rest folded', () => {
    show([DEMO_AD_CHANGES.campaignCreate]);
    expect(card('New campaign Search - Quotes')).toEqual([
      ['Type', 'Search'],
      ['Budget', '€25.00 a day'],
      ['Status', 'Paused'],
      ['Bidding', 'Maximize conversions with a target CPA'],
      ['Locations', 'Spain, France'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: '2 other values' }));
    expect(Object.fromEntries(values('Other values'))).toMatchObject({ 'Target CPA': '€38.50' });
  });

  it('a new Meta ad set: its card, in dollars, with its audience by name and the campaign it goes in', () => {
    show([DEMO_AD_CHANGES.adSetCreate]);
    expect(within(screen.getByRole('region', { name: 'New ad set Lookalike 1%' })).getByText('New ad set · In Prospecting')).toBeTruthy();
    expect(Object.fromEntries(card('New ad set Lookalike 1%'))).toEqual({
      Goal: 'Offsite conversions',
      Budget: '$30.00 a day',
      Status: 'Paused',
      Locations: 'United States, United Kingdom',
      Ages: '25 to any',
      Interests: 'Small business (ID 6003000000001), Accounting (ID 6003000000002)',
    });
    fireEvent.click(screen.getByRole('button', { name: '1 other value' }));
    expect(Object.fromEntries(values('Other values'))).toEqual({ 'Start date': '20 Oct 2026' });
  });

  it('a new ad set with many places: every one opens on the card, with its key and its radius', () => {
    const cities = ['Madrid', 'Paris', 'Rome', 'Berlin', 'Lisbon', 'Vienna', 'Oslo', 'Dublin', 'Bern', 'Prague', 'Riga'];
    show([
      {
        ...DEMO_AD_CHANGES.adSetCreate,
        diff: [
          {
            field: 'targeting.locations',
            before: null,
            after: cities.map((name, at) => ({ key: `${at + 1}`, name, ...(name === 'Riga' ? { radius: 25 } : {}) })),
            beforeAvailable: false,
          },
          {
            field: 'targeting.interests',
            before: null,
            after: ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'].map((name, at) => ({ id: `${at + 60}`, name })),
            beforeAvailable: false,
          },
        ],
      },
    ]);
    const region = within(screen.getByRole('region', { name: 'New ad set Lookalike 1%' }));
    expect(region.getByText('Seven (ID 66)')).toBeTruthy();
    expect(region.queryByText('Riga (key 11)')).toBeNull();
    fireEvent.click(region.getByRole('button', { name: 'Show 3 more entries' }));
    expect(region.getByText('Riga (key 11)')).toBeTruthy();
    expect(region.getByText('Radius: 25')).toBeTruthy();
  });

  it('several Meta ads in one change: each as its own feed ad, with its picture', () => {
    show([DEMO_AD_CHANGES.metaAds]);
    const [image, video] = screen.getAllByRole('figure', { name: 'Feed ad preview' }).map((figure) => within(figure));
    expect(image.getByText('Receipts, sorted')).toBeTruthy();
    expect(image.getByText('Sign up')).toBeTruthy();
    const picture = image.getByRole('img', { name: 'Picture of the ad' });
    expect([picture.getAttribute('src'), picture.getAttribute('referrerpolicy')]).toEqual([
      'https://images.example.com/receipts-phone.png',
      'no-referrer',
    ]);
    fireEvent.error(picture);
    expect(image.getByText('The picture did not load')).toBeTruthy();
    expect(video.getByText('Video')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Founder video' })).toBeTruthy();
  });

  it('a Meta ad edit: the part of the ad it sends', () => {
    show([DEMO_AD_CHANGES.metaEdit]);
    const ad = within(screen.getByRole('figure', { name: 'Feed ad preview' }));
    expect(ad.getByText('Invoices in two minutes')).toBeTruthy();
    expect(ad.getByText(/Only what this change sends/)).toBeTruthy();
    expect(ad.queryByText('Image or video')).toBeNull();
  });

  it('a change Zernio did not give the values of: a warning, not a value', () => {
    show([DEMO_AD_CHANGES.unread]);
    expect(screen.getByText('Zernio did not give the values of this change')).toBeTruthy();
    expect(screen.queryByLabelText('Changed values')).toBeNull();
  });

  it('such a change names the other chat too', () => {
    show([{ ...DEMO_AD_CHANGES.unread, alsoIn: ['Budgets of May'] }]);
    expect(screen.getByText(/“Budgets of May”/)).toBeTruthy();
  });
});

it('a bid strategy that is not certain is a warning, not a value', () => {
  const said = 'The bid strategy in use is not certain: Zernio has two different values for it.';
  const { diff } = DEMO_AD_CHANGES.budget;
  show([{ ...DEMO_AD_CHANGES.budget, diff: [...diff, { field: 'strategy in use', before: null, after: said, beforeAvailable: false }] }]);
  expect(screen.getAllByText(said)).toHaveLength(1);
  expect(screen.queryByText(/strategy in use/i, { selector: 'dt' })).toBeNull();
});

describe('the whole batch', () => {
  it('shows no JSON and no code for any change', () => {
    const { container } = show(DEMO_AD_CHANGE_LIST);
    expect(container.textContent).not.toMatch(/[{}]|matchType|LOWEST_COST|undefined|\[object/);
  });

  it('has a tab for the writes at no level, named for keywords when they all are', () => {
    show(DEMO_AD_CHANGE_LIST);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All21', 'Campaigns6', 'Ad groups5', 'Ads5', 'Other5']);
    cleanup();
    show([DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.keywords, DEMO_AD_CHANGES.negatives]);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All3', 'Campaigns1', 'Keywords2']);
    fireEvent.click(screen.getByRole('tab', { name: /Keywords/ }));
    expect(screen.queryByText('€60.00 a day')).toBeNull();
    expect(screen.getByRole('list', { name: 'Keywords' })).toBeTruthy();
  });

  it('starts a long batch folded, with the first values of each change in view', () => {
    const many = Array.from({ length: 21 }, (_, index) => ({ ...DEMO_AD_CHANGES.campaignCreate, id: `many-${index}` }));
    show(many);
    const [row] = screen.getAllByRole('button', { name: 'Create campaign' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toContain('Budget: €25.00 a day');
    expect(row.textContent).toContain('and 4 other values');
    fireEvent.click(row);
    expect(screen.getAllByRole('region', { name: 'New campaign Search - Quotes' })).toHaveLength(1);
  });

  it('a folded pause says that the old status is not known', () => {
    show([DEMO_AD_CHANGES.keywordPause]);
    const row = screen.getByRole('button', { name: 'Pause keyword' });
    fireEvent.click(row);
    expect(row.textContent).toContain('Status: before unknown → Paused');
  });

  it('folds a long keyword list and says how many it hides', () => {
    const keywords = Array.from({ length: 40 }, (_, index) => ({ text: `keyword ${index}`, matchType: 'EXACT' }));
    show([{ ...DEMO_AD_CHANGES.keywords, diff: [{ field: 'keywords', before: null, after: keywords, beforeAvailable: false }] }]);
    expect(entries('Keywords')).toHaveLength(16);
    fireEvent.click(screen.getByRole('button', { name: 'Show 24 more keywords' }));
    expect(entries('Keywords')).toHaveLength(40);
  });

  it('says nothing that explains a button, and no reason', () => {
    const { container } = show(DEMO_AD_CHANGE_LIST);
    expect(container.textContent).not.toMatch(/Confirm (writes|creates|deletes|removes|adds|pauses|turns)|Why|reason|goes live/);
    expect(screen.getByRole('button', { name: /^Confirm \d+ changes$/ }).getAttribute('title')).toBeNull();
  });

  it('decides demo data with its fake: each row shows its result, and the refused one says why in plain words', async () => {
    vi.stubGlobal('fetch', vi.fn());
    show([DEMO_AD_CHANGES.budget, DEMO_AD_CHANGES.metaBudget], { decide: demoDecide });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 changes' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Google Ads · Acme Search · Search - BrandUpdate campaign: Budget: €40.00 a day → €60.00 a day',
      'Meta Ads · Acme Social · FoundersUpdate ad set: Budget: before unknown → $45.00 a day',
    ]);
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm 2 changes' }));
    await vi.waitFor(() => expect(screen.getByText('Confirmed')).toBeTruthy(), { timeout: 3000 });
    await vi.waitFor(() => expect(screen.getByText('Problem')).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText('The object changed since Madison staged this. Ask Madison to stage it again.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });
});
