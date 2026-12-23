// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ACTIVE_FILTER, clearAllAction, FilterButton, ListActions, PlatformTabs } from './filters';
import { AccountsProvider, type PlatformView, type WatchedAccount } from './platform';

afterEach(cleanup);

const tabs = (accounts: WatchedAccount[], onChange: (value: PlatformView) => void = vi.fn()) => (
  <AccountsProvider value={accounts}>
    <PlatformTabs value="all" onChange={onChange} />
  </AccountsProvider>
);
const GOOGLE: WatchedAccount = { customerId: '111', platform: 'google' };
const META: WatchedAccount = { customerId: 'act_222', platform: 'meta' };

describe('PlatformTabs', () => {
  it('narrows the page to one platform in one click', async () => {
    const onChange = vi.fn();
    render(tabs([GOOGLE, META], onChange));
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Meta Ads' }));
    expect(onChange).toHaveBeenCalledWith('meta');
  });

  it('is not there with one platform, where there is nothing to choose', () => {
    const { container } = render(tabs([GOOGLE]));
    expect(container.textContent).toBe('');
  });
});

describe('FilterButton', () => {
  it('counts the filters that are set and resets them; with none set it offers no reset', async () => {
    const onReset = vi.fn();
    const { rerender } = render(
      <FilterButton count={2} onReset={onReset}>
        fields
      </FilterButton>,
    );
    expect(screen.queryByText('fields')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Filters · 2' }));
    expect(screen.getByText('fields')).toBeTruthy();

    rerender(
      <FilterButton count={0} onReset={onReset}>
        fields
      </FilterButton>,
    );
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
  });
});

describe('ListActions', () => {
  it('counts what Clear all puts away, and turns it off with nothing to clear', async () => {
    const onClear = vi.fn();
    render(<ListActions actions={[clearAllAction({ count: 12, onClear })]} />);
    await userEvent.click(screen.getByRole('button', { name: 'More on this list' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Clear all (12)' }));
    expect(onClear).toHaveBeenCalledOnce();
    expect(clearAllAction({ count: 0, onClear }).disabled).toBe(true);
  });
});

describe('ACTIVE_FILTER', () => {
  it('is made of theme tokens, which follow light and dark, and not of a fixed brand colour', () => {
    expect(ACTIVE_FILTER).not.toMatch(/cream|charcoal|white|black/);
    expect(ACTIVE_FILTER.split(' ')).toEqual(
      expect.arrayContaining(['bg-muted', 'text-foreground', 'look-v2:bg-muted', 'look-v2:text-foreground']),
    );
  });
});
