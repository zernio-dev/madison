// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { JobSummary } from '@madison/core/madison';
import { JobsTable } from './JobsTable';
import { PlatformProvider } from './platform';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => vi.unstubAllEnvs());

const pager = { page: 1, limit: 25, loading: false, onPageChange: () => {} };
const job = (overrides: Partial<JobSummary> = {}): JobSummary => ({
  platform: 'google',
  id: 'j1',
  kind: 'hourly-triage',
  reason: 'opened',
  candidates: 3,
  status: 'succeeded',
  costUsd: 0.042,
  requestedAt: '2026-10-14T09:00:00.000Z',
  finishedAt: '2026-10-14T09:01:15.000Z',
  sweepId: 's1',
  error: null,
  ...overrides,
});

afterEach(cleanup);

describe('JobsTable', () => {
  it('lists each job with why it ran, how many findings it carried, how it ended, how long it took and what it cost', () => {
    render(
      <JobsTable
        page={{
          items: [
            job(),
            job({
              id: 'j2',
              platform: 'meta',
              kind: 'daily-review',
              reason: 'scheduled',
              candidates: 0,
              status: 'not-accepted',
              costUsd: null,
              finishedAt: null,
            }),
          ],
          total: 2,
        }}
        pager={pager}
        days="7"
      />,
    );
    const rows = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) =>
        Array.from(row.querySelectorAll('td')).map(
          (cell) => (cell.querySelector('[data-testid="job-detail"]')?.previousSibling ?? cell).textContent,
        ),
      );

    expect(rows).toEqual([
      ['Wed 14 Oct, 11:00', 'Hourly triage', 'New problem', '3', 'Done', '1m 15s', '$0.04'],
      ['Wed 14 Oct, 11:00', 'Daily review', 'Scheduled', '0', 'Not accepted', '', ''],
    ]);
    expect(screen.getAllByRole('img').map((logo) => logo.getAttribute('aria-label'))).toEqual(['Google', 'Meta']);
    // On a phone, the other columns are one line under the job.
    expect(screen.getAllByTestId('job-detail')[0].textContent).toBe('Wed 14 Oct, 11:00 · New problem · 3 findings · 1m 15s · $0.04');
  });

  it('drops the platform from each job once the page is narrowed to one platform', () => {
    render(
      <PlatformProvider value="meta">
        <JobsTable page={{ items: [job({ platform: 'meta' })], total: 1 }} pager={pager} days="7" />
      </PlatformProvider>,
    );

    expect(screen.queryByRole('img', { name: 'Meta' })).toBeNull();
    expect(screen.getByText('Hourly triage')).toBeTruthy();
  });

  it('says so when there were no jobs, naming the window it read', () => {
    render(<JobsTable page={{ items: [], total: 0 }} pager={pager} days="7" />);
    expect(screen.getByText('No jobs in the last 7 days.')).toBeTruthy();
    cleanup();
    render(<JobsTable page={{ items: [], total: 0 }} pager={pager} days="1" />);
    expect(screen.getByText('No jobs today.')).toBeTruthy();
    cleanup();
    render(<JobsTable page={{ items: [], total: 0 }} pager={pager} days="all" />);
    expect(screen.getByText('No jobs yet.')).toBeTruthy();
  });

  it('keeps why a job failed off the table, on its status only', () => {
    render(
      <JobsTable
        page={{
          items: [job({ status: 'invalid-result', error: 'The answer did not fit. (Error ID: ABCD2345)' }), job({ id: 'j2' })],
          total: 2,
        }}
        pager={pager}
        days="7"
      />,
    );

    expect(screen.queryByText(/ABCD2345/)).toBeNull();
    expect(screen.queryByText(/Why:/)).toBeNull();
  });

  it('explains a status when it is hovered: the reason in words with its error id, or a note that none was kept', async () => {
    const error = "Madison's answer named something that was not in the run's data. (Error ID: ABCD2345)";
    render(
      <JobsTable
        page={{ items: [job({ status: 'invalid-result', error }), job({ id: 'j2', status: 'failed', error: null })], total: 2 }}
        pager={pager}
        days="7"
      />,
    );
    const invalid = screen.getByText('Invalid result');
    const failed = screen.getByText('Failed');
    await userEvent.hover(invalid);
    const first = await screen.findByRole('tooltip');

    expect(first.textContent).toContain(error);
    expect(first.textContent).toContain('its result did not match what the app expects');
    await userEvent.unhover(invalid);
    await userEvent.hover(failed);
    expect((await screen.findAllByText(/No reason was recorded for this run/)).length).toBeGreaterThan(0);
  });

  it('pages through the jobs', () => {
    render(<JobsTable page={{ items: [job()], total: 60 }} pager={pager} days="7" />);

    expect(screen.getByText(/1.25 of 60/)).toBeTruthy();
  });
});
