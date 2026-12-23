// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsProvider, usePlatformOptions, useWatchedAccounts, type WatchedAccount } from '../platform';
import { scopeOf, scopeValues } from './RoutineFields';

const watched: WatchedAccount[] = [
  { customerId: '111', platform: 'google' },
  { customerId: 'act_222', platform: 'meta' },
];
const campaign = { customerId: 'act_222', campaignId: 'c1', name: 'Prospecting' };

afterEach(cleanup);

describe('the scope fields', () => {
  it('read and save the accounts this install watches', () => {
    const values = scopeValues({ scope: { accounts: ['act_222'], campaigns: [campaign] }, watched });
    expect(values).toEqual({ platform: 'meta', campaigns: [campaign], dates: null });
    expect(scopeOf({ values, watched })).toEqual({ accounts: ['act_222'], campaigns: [campaign] });
    expect(scopeOf({ values: { ...values, platform: 'google' }, watched })).toEqual({ accounts: ['111'] });
    expect(scopeValues({ scope: { accounts: ['111', 'act_222'] }, watched }).platform).toBe('all');
  });
});

function Accounts() {
  return (
    <p>
      {useWatchedAccounts()
        .map(({ customerId }) => customerId)
        .join(' ')}
    </p>
  );
}

function Options() {
  return (
    <p>
      {usePlatformOptions()
        .map(({ label }) => label)
        .join(', ')}
    </p>
  );
}

describe('useWatchedAccounts', () => {
  it('gives what the layout passed, and refuses to guess without it', () => {
    render(
      <AccountsProvider value={watched}>
        <Accounts />
      </AccountsProvider>,
    );
    expect(screen.getByText('111 act_222')).toBeTruthy();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Accounts />)).toThrow(/AccountsProvider/);
  });
});

describe('usePlatformOptions', () => {
  it('offers only the platforms this install watches', () => {
    const { rerender } = render(
      <AccountsProvider value={watched}>
        <Options />
      </AccountsProvider>,
    );
    expect(screen.getByText('All platforms, Google Ads, Meta Ads')).toBeTruthy();
    rerender(
      <AccountsProvider value={watched.slice(0, 1)}>
        <Options />
      </AccountsProvider>,
    );
    expect(screen.getByText('All platforms, Google Ads')).toBeTruthy();
  });
});
