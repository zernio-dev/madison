// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdAccountChoice, MissingAdAccounts } from '@madison/core/madison/setup/connect-contract';

const h = vi.hoisted(() => ({ chat: null as (() => void) | null }));
vi.mock('@/components/shell/SupportChat', () => ({ useSupportChat: () => h.chat }));

import { AdAccountPicker } from './AdAccountPicker';

const LONG = 'Example managed ad account with a name that goes on and on and on for a very long time, then more';
const account = (customerId: string, name: string | null, over: Partial<AdAccountChoice> = {}): AdAccountChoice => ({
  connectionId: 'a'.repeat(24),
  customerId,
  name,
  businessName: null,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  ...over,
});
const ACCOUNTS = [
  account('111', 'Acme Shoes'),
  account('222', LONG, { currency: 'USD', timeZone: 'America/New_York' }),
  account('333', 'Beta Boots', { businessName: 'Beta Inc' }),
  account('444', 'No currency', { currency: null }),
];

const onPick = vi.fn();
const onCancel = vi.fn();
const onConnect = vi.fn();
const onReload = vi.fn();
const open = (
  accounts: AdAccountChoice[] | null = ACCOUNTS,
  currentId: string | null = null,
  problem?: string,
  missing: MissingAdAccounts = null,
) =>
  render(
    <AdAccountPicker
      accounts={accounts}
      problem={problem}
      missing={missing}
      platformLabel="Google Ads"
      currentId={currentId}
      onPick={onPick}
      onCancel={onCancel}
      onConnect={onConnect}
      onReload={onReload}
    />,
  );
const search = () => screen.getByRole('combobox');
const active = () => search().getAttribute('aria-activedescendant');
const key = (name: string) => fireEvent.keyDown(search(), { key: name });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.chat = null;
});

describe('the ad account picker', () => {
  it('shows one row for each account, with the whole name and the id, currency and time zone below it', () => {
    open();
    expect(screen.getAllByRole('option')).toHaveLength(4);
    const long = screen.getByRole('option', { name: new RegExp(LONG) });
    // The name is the whole text, on its own line that wraps: nothing cuts it with an ellipsis.
    expect(long.textContent).toContain(LONG);
    expect(long.innerHTML).not.toMatch(/truncate|text-ellipsis|whitespace-nowrap/);
    expect(long.textContent).toContain('222 · USD · America/New_York');
    expect(screen.getByRole('option', { name: /Beta Boots/ }).textContent).toContain('333 · Beta Inc · EUR · Europe/Madrid');
  });
  it('marks an ad account whose login ended', () => {
    open([account('111', 'Acme Shoes', { loginEnded: true }), account('333', 'Beta Boots')]);
    expect(screen.getByRole('option', { name: /Acme Shoes/ }).textContent).toContain('Connection ended · 111');
    expect(screen.getByRole('option', { name: /Beta Boots/ }).textContent).not.toContain('Connection ended');
  });
  it('says when Zernio did not give all of them, and reads the list again', () => {
    open();
    expect(screen.queryByText(/did not give all/)).toBeNull();
    cleanup();
    open(ACCOUNTS, null, undefined, 'some');
    expect(screen.getByText('Zernio did not give all your ad accounts.')).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    cleanup();
    open(ACCOUNTS, null, undefined, 'ended');
    expect(screen.getByText('The ad accounts of a login that ended are not in this list.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
  it('has one scroll area, the list, and none sideways', () => {
    open();
    const dialog = screen.getByRole('dialog');
    const scrolls = [dialog, ...dialog.querySelectorAll('*')].filter((element) =>
      /(^|\s)overflow-y-auto(\s|$)/.test(element.getAttribute('class') ?? ''),
    );
    // The list is the only part that scrolls: the panel and its body clip.
    expect(scrolls).toEqual([screen.getByRole('listbox')]);
    expect(screen.getByRole('listbox').className).toContain('overflow-x-hidden');
    expect(dialog.querySelector('[data-slot="drawer-body"]')?.className).toContain('overflow-y-hidden');
  });
  it('filters by name, by id and by business, and says so when nothing matches', () => {
    open();
    fireEvent.change(search(), { target: { value: 'boots' } });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('Beta Boots')]);
    fireEvent.change(search(), { target: { value: '222' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option').textContent).toContain(LONG);
    fireEvent.change(search(), { target: { value: 'beta inc' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.change(search(), { target: { value: 'nothing like this' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No ad account matches your search.')).toBeTruthy();
  });
  it('moves with the arrow keys, skips an account that cannot be chosen, and chooses with Enter', () => {
    open();
    const ids = () => screen.getAllByRole('option').map((option) => option.id);
    expect(active()).toBe(ids()[0]);
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true');
    key('ArrowDown');
    expect(active()).toBe(ids()[1]);
    key('ArrowDown');
    expect(active()).toBe(ids()[2]);
    // The 4th has no currency: the next step goes round to the first.
    key('ArrowDown');
    expect(active()).toBe(ids()[0]);
    key('ArrowUp');
    expect(active()).toBe(ids()[2]);
    key('Enter');
    expect(onPick).toHaveBeenCalledWith(ACCOUNTS[2]);
  });
  it('does not take the keys that finish a word in an input method, or a held Enter', () => {
    open();
    fireEvent.keyDown(search(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(search(), { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(search(), { key: 'ArrowDown', isComposing: true });
    fireEvent.keyDown(search(), { key: 'Enter', repeat: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(active()).toBe(screen.getAllByRole('option')[0].id);
  });
  it('chooses the first match with Enter after a search, and nothing when there is none', () => {
    open();
    fireEvent.change(search(), { target: { value: 'zzz' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    key('Enter');
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.change(search(), { target: { value: 'acme' } });
    key('Enter');
    expect(onPick).toHaveBeenCalledWith(ACCOUNTS[0]);
  });
  it('chooses with a click, never an account that cannot be chosen, and closes with Esc', () => {
    open();
    fireEvent.click(screen.getByRole('option', { name: /No currency/ }));
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('option', { name: /Acme Shoes/ }));
    expect(onPick).toHaveBeenCalledWith(ACCOUNTS[0]);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });
  it('draws the account that Enter chooses, with the search box as the one that has the keys', () => {
    open();
    // The dialog puts the focus on the first text field when it opens (jsdom has no layout, so this test only checks the field).
    expect(search().getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(screen.getAllByRole('option')[0].className).toContain('ring-2');
    expect(screen.getAllByRole('option')[1].className).not.toContain('ring-2');
  });
  it('has the focus in the search box when it opens, and also when the list comes later', () => {
    open();
    expect(document.activeElement).toBe(search());
    cleanup();
    const picker = (accounts: AdAccountChoice[] | null) => (
      <AdAccountPicker {...{ accounts, onPick, onCancel, onConnect, onReload }} platformLabel="Google Ads" />
    );
    const view = render(picker(null));
    expect(document.activeElement).not.toBe(search());
    view.rerender(picker(ACCOUNTS));
    expect(document.activeElement).toBe(search());
  });
  it('shows a loading list with the box off, and an empty list with the way to connect and to look again', () => {
    const loading = open(null);
    expect(screen.getByText('Loading your ad accounts…')).toBeTruthy();
    expect((search() as HTMLInputElement).disabled).toBe(true);
    loading.unmount();
    open([]);
    expect(screen.getByText('Your Google Ads login has no ad account. A new one can take a few minutes to show.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Connect another account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    expect(onConnect).toHaveBeenCalledOnce();
    expect(onReload).toHaveBeenCalledOnce();
  });
  it('a list that cannot be read is no list: the search box is closed, and Try again reads it again', () => {
    open(null, null, 'Zernio did not answer.');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(search().getAttribute('aria-expanded')).toBe('false');
    expect(search().getAttribute('aria-controls')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Zernio did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onReload).toHaveBeenCalledOnce();
  });
  it('closes before the support chat opens: the dialog would keep the clicks from it', () => {
    const chat = vi.fn(() => expect(onCancel).toHaveBeenCalledOnce());
    h.chat = chat;
    open(null, null, 'Zernio did not answer.');
    fireEvent.click(screen.getByRole('button', { name: 'Contact support' }));
    expect(chat).toHaveBeenCalledOnce();
  });
  it('marks the ad account that is chosen now', () => {
    open(ACCOUNTS, '111');
    expect(screen.getAllByRole('img', { name: 'Chosen now' })).toHaveLength(1);
    expect(screen.getByRole('option', { name: /Acme Shoes/ }).querySelector('[aria-label="Chosen now"]')).toBeTruthy();
  });
});
