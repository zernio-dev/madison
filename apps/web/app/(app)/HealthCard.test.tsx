// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CheckStatus, FeedResponse, SweepKind, SweepReviewJob } from '@madison/core/madison';
import { HealthCard } from './HealthCard';

const NEXT = '2026-10-13T19:00:00.000Z';
const check = (overrides: Partial<CheckStatus>): CheckStatus => ({
  key: 'spend-pace',
  label: 'Spend pace',
  kind: 'hourly',
  state: 'ok',
  reason: null,
  lastRunAt: '2026-10-13T18:00:00.000Z',
  ...overrides,
});

function show(
  checks: CheckStatus[],
  {
    forcing = null,
    dailyRunning = false,
    dailyJob = null,
    failedSources = [],
    nextAt = NEXT,
  }: {
    forcing?: SweepKind | null;
    dailyRunning?: boolean;
    dailyJob?: SweepReviewJob | null;
    failedSources?: FeedResponse['status']['failedSources'];
    nextAt?: string | null;
  } = {},
) {
  const kind = { last: null, nextAt, running: false, lastJob: null };
  const jobs = { last24h: { count: 0, costUsd: 0 }, last30d: { count: 0, costUsd: 0 }, lastFailed: null };
  const status: FeedResponse['status'] = {
    campaignsWatched: 10,
    checks,
    failedSources,
    kinds: { hourly: kind, daily: { ...kind, running: dailyRunning, lastJob: dailyJob }, weekly: kind },
    jobs,
  };
  render(<HealthCard status={status} generatedAt="2026-10-13T18:20:00.000Z" forcing={forcing} onForce={() => {}} />);
}

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('HealthCard', () => {
  it('opens on the schedule, ahead of the status', () => {
    show([check({})]);

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Schedule', 'Status']);
    expect(screen.getByRole('tab', { name: 'Schedule' }).getAttribute('aria-selected')).toBe('true');
  });

  it('says a schedule that is off has no next run', () => {
    show([check({})], { nextAt: null });

    expect(screen.getAllByText('off')).toHaveLength(3);
    expect(screen.queryByText(/^next /)).toBeNull();
  });

  it("says every time in the clock of the person who looks, not in the ad account's", () => {
    vi.stubEnv('TZ', 'America/New_York');
    show([check({})]);

    // 19:00 UTC is 21:00 in Madrid.
    expect(screen.getAllByText('next 15:00')).toHaveLength(3);
    expect(screen.getByRole('img', { name: 'Spend pace: 14:00' })).toBeTruthy();
  });

  it('says only the hour for a check that ran today and only the date for an older run', () => {
    show([
      check({}),
      check({ key: 'search-term-waste', label: 'Wasted search terms', kind: 'weekly', lastRunAt: '2026-10-12T06:00:00.000Z' }),
    ]);

    expect(screen.getByRole('img', { name: 'Spend pace: 20:00' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Wasted search terms: Mon 12 Oct' })).toBeTruthy();
  });

  it('adds why a check did not run', () => {
    show([
      check({ state: 'skipped', reason: 'Google Ads returned no rows.' }),
      check({ key: 'zero-delivery', label: 'Delivery', state: 'not-run', lastRunAt: null }),
    ]);

    expect(screen.getByRole('img', { name: 'Spend pace: 20:00: Google Ads returned no rows.' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Delivery: Not run yet' })).toBeTruthy();
  });

  it('shows a check that the account does not use in grey, and does not count it or call it a problem', async () => {
    show([
      check({}),
      check({
        key: 'budget-limited',
        label: 'Budget limits',
        kind: 'daily',
        state: 'not-used',
        reason: 'Not used on this ad account.',
        lastRunAt: null,
      }),
    ]);

    expect(screen.getByRole('img', { name: 'Budget limits: Not used on this ad account.' }).className).toContain('bg-muted-foreground/30');
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText('1 of 1')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('names the checks that are not set up, in both views, and none when every check is', async () => {
    const missing = check({ state: 'not-set-up', reason: 'Not set up: what it needs in Zernio is missing or turned off.' });
    show([missing, check({ key: 'zero-delivery', label: 'Ads showing' })]);

    const notice =
      'Checks not set up at their last run: Spend pace. Madison does not watch these. After you set them up, their next run updates this.';
    expect(screen.getByText(notice)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    cleanup();
    show([check({}), check({ key: 'zero-delivery', label: 'Ads showing', state: 'skipped', reason: 'Could not read its ad rules.' })]);
    expect(screen.queryByText(/not set up/)).toBeNull();
  });

  it('names the checks that Zernio cannot run on this ad account, and calls them no problem', async () => {
    show([
      check({ state: 'not-available', reason: 'Not available on this ad account: Zernio does not keep its hourly numbers.' }),
      check({ key: 'status-flip', label: 'Campaign status' }),
    ]);

    expect(screen.getByText('Not available on this ad account: Spend pace. Zernio does not keep its hourly numbers.')).toBeTruthy();
    expect(screen.queryByText(/not set up/)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText('1 of 1').className).toContain('font-medium');
    expect(screen.getByText('1 of 1').querySelector('svg')).toBeNull();
  });

  it('marks a sweep running from the click that started it until the feed says it ended, and holds the other runs back meanwhile', () => {
    show([check({})], { forcing: 'hourly', dailyRunning: true });

    const running = screen.getAllByRole('status').map((label) => label.closest('[aria-busy]')?.textContent);
    expect(running).toHaveLength(2);
    expect(running.every((row) => row?.includes('Running'))).toBe(true);
    for (const kind of ['hourly', 'daily', 'weekly']) {
      expect((screen.getByRole('button', { name: `Run the ${kind} checks now` }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText('Weekly').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false');
  });

  it("ends each schedule with Madison's review of its last run: green done, red failed with why in words, grey before her first", () => {
    show([check({})], {
      dailyJob: {
        kind: 'daily-review',
        status: 'invalid-result',
        error: 'The answer did not fit. (Error ID: ABCD2345)',
        finishedAt: '2026-10-13T05:30:00.000Z',
      },
    });

    const failed = screen.getByRole('img', { name: "Madison's review: Invalid result, 07:30" });
    expect(failed.className).toContain('bg-danger');
    expect(screen.getByRole('img', { name: 'Madison has not reviewed the hourly checks yet' }).className).toContain(
      'bg-muted-foreground/30',
    );
  });

  it('keeps the status to its three figures and puts a warning sign at the checks figure when a review failed', async () => {
    show([check({})], {
      dailyJob: {
        kind: 'daily-review',
        status: 'failed',
        error: 'Madison ran out of time before she finished. (Error ID: ABCD2345)',
        finishedAt: '2026-10-13T05:30:00.000Z',
      },
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));

    const figure = screen.getByText('1 of 1');
    expect(figure.className).toContain('font-bold');
    expect(figure.className).toContain('text-foreground');
    expect(figure.className).not.toContain('danger');
    expect(figure.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByRole('group', { name: /^1 of 1 checks ran: Madison's daily review: Madison ran out of time/ })).toBeTruthy();
  });

  it('puts a warning sign at the checks figure for a source the last run could not read, even when every check ran', async () => {
    show([check({})], {
      failedSources: [{ kind: 'daily', source: 'impression-share-week', reason: 'Could not read the weekly impression share.' }],
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));

    const figure = screen.getByText('1 of 1');
    expect(figure.className).toContain('font-bold');
    expect(figure.className).toContain('text-foreground');
    expect(figure.className).not.toContain('danger');
    expect(figure.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('group', { name: '1 of 1 checks ran: Daily run: Could not read the weekly impression share.' })).toBeTruthy();
  });
});
