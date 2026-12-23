// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryItem } from '@madison/core/madison';
import { HistoryList } from './HistoryList';
import { AccountsProvider, PlatformProvider, type PlatformView } from './platform';

const entry: HistoryItem = {
  id: 'a',
  at: '2026-10-14T02:00:00.000Z',
  tone: 'warn',
  label: 'New problem',
  text: 'Bike bags paid €9 a click on Tue 13 Oct, 3x its usual',
};
const zones = [
  { customerId: 'g', platform: 'google' as const, timeZone: 'Europe/Madrid' },
  { customerId: 'm', platform: 'meta' as const, timeZone: 'America/Los_Angeles' },
];

function show(platform: PlatformView) {
  render(
    <PlatformProvider value={platform}>
      <AccountsProvider value={zones}>
        <HistoryList
          history={{ items: [entry], total: 1 }}
          pager={{ page: 1, limit: 25, loading: false, onPageChange: () => {} }}
          filtered={false}
        />
      </AccountsProvider>
    </PlatformProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('HistoryList', () => {
  it('names the zone of a time beside a day of the ad account, where an account in view has another clock', () => {
    vi.stubEnv('TZ', 'Europe/Madrid');
    show('all');
    expect(screen.getByText(/^Wed 14 Oct, 04:00 (CEST|GMT\+2)$/)).toBeTruthy();
    cleanup();
    show('google');
    expect(screen.getByText('Wed 14 Oct, 04:00')).toBeTruthy();
  });
});
