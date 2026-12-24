// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    firstCheck = 'done',
    dailyJob = null,
    failedSources = [],
    nextAt = NEXT,
    platform,
  }: {
    platform?: 'google' | 'meta';
    forcing?: SweepKind | null;
    dailyRunning?: boolean;
    firstCheck?: FeedResponse['status']['firstCheck'];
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
    firstCheck,
    hadResults: firstCheck === 'done',
    unwatched: null,
    kinds: { hourly: kind, daily: { ...kind, running: dailyRunning, lastJob: dailyJob }, weekly: kind },
    jobs,
  };
  render(<HealthCard platform={platform} status={status} generatedAt="2026-10-13T18:20:00.000Z" forcing={forcing} onForce={() => {}} />);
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

  it('says whose checks these are where there is more than one ad account', () => {
    show([check({})]);
    expect(screen.getByRole('heading', { name: 'Checks' }).textContent).toBe('Checks');
    cleanup();
    show([check({})], { platform: 'meta' });
    // The header has room for the name of the platform only.
    expect(screen.getByRole('heading', { name: 'Checks of Meta Ads' }).textContent).toBe('Meta Ads');
  });

  it('says a schedule that is off has no next run', () => {
    show([check({})], { nextAt: null });

    expect(screen.getAllByText('off')).toHaveLength(3);
    expect(screen.queryByText(/^next /)).toBeNull();
  });

  it('says that a check comes soon while it waits for its turn after its hour', () => {
    show([check({})], { nextAt: '2026-10-13T18:00:00.000Z' });

    expect(screen.getAllByText('next soon')).toHaveLength(3);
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

  it('asks for nothing and counts no failure while a new alert waits for its first check', async () => {
    const reason = 'This alert is new. The next check reads it.';
    show([check({ state: 'not-run', reason, lastRunAt: null })]);
    expect(screen.getByRole('img', { name: `Spend pace: ${reason}` })).toBeTruthy();
    expect(screen.queryByText(/not set up|did not run/i)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.queryByText(/not set up|did not run/i)).toBeNull();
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

  it('says apart what a person turned off or deleted in Zernio, with the way to the rules', () => {
    show([
      check({ state: 'not-set-up', reason: 'Turned off or deleted in Zernio.', gone: true }),
      check({ key: 'cpc-blowout', label: 'Click price', state: 'not-set-up', reason: 'Not set up.' }),
    ]);

    expect(
      screen.getByText(/^Turned off or deleted in Zernio: Spend pace\. Madison does not watch these\. After a change there,/),
    ).toBeTruthy();
    expect(screen.getByText(/^Checks not set up at their last run: Click price\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Rules' }).getAttribute('href')).toBe('/rules');
  });

  it('names the checks that Zernio cannot run on this ad account, and calls them no problem', async () => {
    show([
      check({ state: 'not-available', reason: 'Zernio does not keep hourly numbers for this ad account yet.' }),
      check({ key: 'status-flip', label: 'Campaign status' }),
    ]);

    expect(screen.getByText('Not available: Spend pace. Zernio does not keep hourly numbers for this ad account yet.')).toBeTruthy();
    expect(screen.queryByText(/not set up/)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText('1 of 1').className).toContain('font-medium');
    expect(screen.getByText('1 of 1').querySelector('svg')).toBeNull();
  });

  it('says that a check runs in the place of its button, from the click until the feed says it ended, and holds the other runs back meanwhile', () => {
    show([check({})], { forcing: 'hourly', dailyRunning: true });

    expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toEqual([
      'The check is running',
      'The check is running',
      '',
    ]);
    for (const kind of ['hourly', 'daily']) expect(screen.queryByRole('button', { name: `Run the ${kind} checks now` })).toBeNull();
    expect((screen.getByRole('button', { name: 'Run the weekly checks now' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Weekly').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false');
  });

  it('says that the first check is running, to a person who has seen none, and leaves the other kinds free', () => {
    show([check({ state: 'not-run', lastRunAt: null })], { dailyRunning: true, firstCheck: 'running' });

    expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toEqual(['', 'Your first check is running', '']);
    expect(
      screen.getAllByRole('button').map((button) => [button.getAttribute('aria-label'), (button as HTMLButtonElement).disabled]),
    ).toEqual([
      ['Run the hourly checks now', false],
      ['Run the weekly checks now', false],
    ]);
  });

  it("ends each schedule with Madison's review of its last run: grey done, black failed with why in words, light grey before her first", () => {
    show([check({})], {
      dailyJob: {
        kind: 'daily-review',
        status: 'invalid-result',
        error: 'The answer did not fit. (Error ID: ABCD2345)',
        finishedAt: '2026-10-13T05:30:00.000Z',
      },
    });

    const failed = screen.getByRole('img', { name: "Madison's review: Invalid result, 07:30" });
    expect(failed.className).toMatch(/ bg-foreground( |$)/);
    expect(screen.getByRole('img', { name: 'Madison has not reviewed the hourly checks yet' }).className).toContain(
      'bg-muted-foreground/30',
    );
  });

  it.each([
    ['failed', false, 'review failed', 'bg-foreground'],
    ['not-accepted', false, 'no review', 'bg-foreground'],
    ['requested', false, null, 'bg-transparent'],
    ['succeeded', false, null, 'bg-muted-foreground'],
    ['failed', true, null, 'bg-foreground'],
  ] as const)(
    'says on a phone what did not come of the last run: a review that is %s, a run now: %s',
    (status, dailyRunning, words, dot) => {
      show([check({ kind: 'daily' }), check({ key: 'zero-delivery', label: 'Ads showing', kind: 'daily', state: 'skipped' })], {
        dailyRunning,
        dailyJob: { kind: 'daily-review', status, error: null, finishedAt: null },
      });

      const said = screen.queryByText(/did not run|review/, { selector: 'span[aria-hidden]' });
      expect(said?.textContent ?? null).toBe(dailyRunning ? null : ['1 did not run', words].filter(Boolean).join(', '));
      expect(screen.getByRole('img', { name: /^Madison's review: / }).classList).toContain(dot);
    },
  );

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

  it('keeps the keyboard on the row while the check that it started runs, and gives the button back after', async () => {
    const kind = { last: null, nextAt: NEXT, running: false, lastJob: null };
    const status = {
      campaignsWatched: 1,
      checks: [check({})],
      failedSources: [],
      firstCheck: 'done',
      hadResults: true,
      unwatched: null,
      kinds: { hourly: kind, daily: kind, weekly: kind },
      jobs: { last24h: { count: 0, costUsd: 0 }, last30d: { count: 0, costUsd: 0 }, lastFailed: null },
    } as FeedResponse['status'];
    function Page() {
      const [forcing, setForcing] = useState<SweepKind | null>(null);
      return (
        <>
          <HealthCard status={status} generatedAt="2026-10-13T18:20:00.000Z" forcing={forcing} onForce={setForcing} />
          <button type="button" onClick={() => setForcing(null)} onMouseDown={(event) => event.preventDefault()}>
            End
          </button>
        </>
      );
    }
    render(<Page />);
    screen.getByRole('button', { name: 'Run the daily checks now' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByText('The check is running'));
    fireEvent.click(screen.getByRole('button', { name: 'End' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Run the daily checks now' }));
  });
});
