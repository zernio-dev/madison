// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MadisonDemo } from './MadisonDemo';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('./Markdown', () => ({ Markdown: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('./chat/MadisonChart', () => ({ MadisonChart: () => null }));

const fetchMock = vi.fn<typeof fetch>();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('MadisonDemo', () => {
  it('has no Proposals section: the app has none', () => {
    vi.stubGlobal('fetch', fetchMock);
    render(<MadisonDemo />);
    expect(screen.queryByRole('region', { name: 'Proposals' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Reports' })).not.toBeNull();
  });

  it('shows one made-up alert, a daily and a weekly report (the second folded until opened) with their write-up and campaign metrics, and reads nothing from the server', async () => {
    vi.stubGlobal('fetch', fetchMock);
    render(<MadisonDemo />);

    expect(screen.getByRole('heading', { name: 'Bike bags is spending 1.8x faster than usual' })).toBeTruthy();
    expect(screen.getByText('Escalated')).toBeTruthy();
    const reports = within(screen.getByRole('region', { name: 'Reports' }));
    await userEvent.click(reports.getByRole('button', { name: /Weekly report/, expanded: false }));
    expect(screen.getByText('A steady week with one campaign to fix')).toBeTruthy();
    expect(screen.getByText('Bike bags is carrying the account, Generic needs a fix')).toBeTruthy();
    for (const more of screen.getAllByRole('button', { name: /Notes, watchlist and changes/ })) await userEvent.click(more);
    expect(screen.getAllByText('Bike bags daily budget raised from 230 to 460')).toHaveLength(2);
    expect(screen.getAllByText('Raise the Bike bags budget')).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: 'Campaigns' })[0]);
    expect(await screen.findByText('Generic', { selector: 'td' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets the rating and the clearing be tried without saving anything', async () => {
    vi.stubGlobal('fetch', fetchMock);
    render(<MadisonDemo />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Useful' })[0]);
    expect(screen.getByText('you found it useful')).toBeTruthy();
    const feed = within(screen.getByRole('region', { name: 'Feed' }));
    await userEvent.click(feed.getAllByRole('button', { name: 'Clear' })[0]);
    expect(feed.getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lets a review be tried: the card turns to Reviewing... and nothing is sent', async () => {
    vi.stubGlobal('fetch', fetchMock);
    render(<MadisonDemo />);
    const feed = within(screen.getByRole('region', { name: 'Feed' }));
    await userEvent.click(feed.getByRole('button', { name: 'Review' }));
    expect((feed.getByRole('button', { name: 'Reviewing...' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
